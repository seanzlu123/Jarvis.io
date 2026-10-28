"""Offline Render startup checks; never deploys or uses provider credentials."""

import argparse
import json
import os
import re
import secrets
import shlex
import subprocess
import sys
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
STARTUP = (
    'exec /app/.venv/bin/uvicorn main:app --host 0.0.0.0 '
    '--port "${PORT:-8000}" --workers 1 --no-access-log'
)
PRIVATE_PATTERNS = (
    "**/.env", "**/.env.*", "**/*.private.*", "**/*.env", "**/*.env.*",
    "**/*.pem", "**/*.key", "**/*.p8", "**/*.p12", "**/*.pfx", "**/*.jks",
    "**/*.keystore", "**/*.mobileprovision", "**/id_rsa", "**/id_ed25519",
    "**/.ssh/", "**/.aws/",
)
PROVIDER_KEYS = (
    "OPENAI_API_KEY", "ELEVENLABS_API_KEY", "GEMINI_API_KEY", "GOOGLE_MAPS_API_KEY",
)
PROTECTED_PATHS = ("/chat", "/tts", "/stt", "/voice/v2/scribe-token")
FILE_CHECK = """
import os
import sys
from pathlib import Path
root, mode = Path(sys.argv[1]), sys.argv[2]
required = ("main.py", "auth.py", "voice_v3.py", "tools_v0/registry.py",
            "pyproject.toml", "uv.lock")
base = root / "backend" if mode == "context" else root
assert all((base / name).is_file() for name in required), "backend source missing"
shared = root / "shared/voice-personas.json" if mode == "context" else Path("/shared/voice-personas.json")
assert shared.is_file(), "shared personas missing"
suffixes = (".pem", ".key", ".p8", ".p12", ".pfx", ".jks", ".keystore", ".mobileprovision")
for path in root.rglob("*"):
    parts, name = path.relative_to(root).parts, path.name
    # Installed libraries can legitimately contain public CA bundles.
    if mode == "image" and parts[0] == ".venv":
        continue
    assert not any(part in (".git", ".ssh", ".aws", "node_modules", ".expo", ".venv") for part in parts), "local directory included"
    assert not (name == ".env" or name.startswith(".env.") or
                name.endswith(".env") or ".env." in name or ".private." in name or
                name.endswith(suffixes) or name in ("id_rsa", "id_ed25519")), "private file included"
if mode == "image":
    assert all(not os.getenv(name) for name in
               ("OPENAI_API_KEY", "ELEVENLABS_API_KEY", "GEMINI_API_KEY", "GOOGLE_MAPS_API_KEY")), "provider credential present"
print("private_file_check_passed")
"""


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def static_checks():
    dockerfile = (ROOT / "backend/Dockerfile").read_text(encoding="utf-8")
    commands = [
        json.loads(line[4:].strip())
        for line in dockerfile.splitlines() if line.startswith("CMD ")
    ]
    require(commands == [["/bin/sh", "-c", STARTUP]], "Unexpected Docker startup.")
    patterns = {
        line.strip() for line in (ROOT / ".dockerignore").read_text().splitlines()
        if line.strip() and not line.startswith("#")
    }
    require(set(PRIVATE_PATTERNS) <= patterns, "Private Docker exclusions missing.")
    require(not any(p.startswith("!") for p in patterns), "Review Docker exclusion overrides.")
    require(not {"backend", "backend/", "shared", "shared/", "*", "**"} & patterns,
            "Required backend context is excluded.")
    require(not (ROOT / "backend/Dockerfile.dockerignore").exists(),
            "Dockerfile-specific ignore rules need a separate review.")
    for name in ("backend/main.py", "backend/pyproject.toml", "backend/uv.lock",
                 "shared/voice-personas.json"):
        require((ROOT / name).is_file(), "Repository-root build context required.")
    return {"root_context": True, "dynamic_port_exec_workers_1": True,
            "private_exclusion_patterns": True}


def security_checks(request, reject_socket):
    status, body = request("GET", "/health")
    require(status == 200 and body == {"status": "ok"}, "Anonymous health failed.")
    checks = {"anonymous_health": status}
    for path in PROTECTED_PATHS:
        status, _ = request("POST", path, {})
        require(status == 401, "Protected HTTP route accepted anonymous access.")
        checks[path] = status
    status, body = request("GET", "/auth/capabilities")
    require(status == 200 and body == {"developer_login": False},
            "Production exposes developer-login capability.")
    checks["developer_login"] = body["developer_login"]
    status, _ = request("POST", "/auth/developer", {"passcode": "offline-fixture-only"})
    require(status == 404, "Production developer login is enabled.")
    checks["developer_login_http"] = status
    checks["voice_v3_close"] = reject_socket()
    require(checks["voice_v3_close"] == 1008, "Unauthenticated Voice V3 did not fail closed.")
    return checks


def host_checks():
    # This process alone is isolated; do not read local .env/private configuration.
    os.environ["PYTHON_DOTENV_DISABLED"] = "1"
    os.environ["JARVIS_AUTH_SIGNING_KEY"] = secrets.token_urlsafe(48)
    os.environ["JARVIS_TOOLS_ENABLED"] = "false"
    os.environ["JARVIS_MAPS_ENABLED"] = "false"
    os.environ["JARVIS_DEV_AUTH_ENABLED"] = "true"
    os.environ["JARVIS_DEV_PASSCODE"] = "offline-fixture-only"
    for name in PROVIDER_KEYS:
        os.environ.pop(name, None)
    sys.path.insert(0, str(ROOT / "backend"))
    from starlette.testclient import TestClient
    from starlette.websockets import WebSocketDisconnect
    from main import app

    with TestClient(app) as client:
        def request(method, path, body=None):
            response = client.request(method, path, json=body)
            return response.status_code, response.json()

        def reject_socket():
            with client.websocket_connect("/voice/v3") as socket:
                socket.send_json({})
                try:
                    socket.receive_json()
                except WebSocketDisconnect as error:
                    return error.code
            raise RuntimeError("Unauthenticated Voice V3 remained open.")

        return security_checks(request, reject_socket)


def docker(*arguments, env=None, input_text=None, timeout=45, allow_failure=False):
    result = subprocess.run(
        ["docker", *arguments], cwd=ROOT, env=env, input=input_text,
        capture_output=True, encoding="utf-8", errors="replace", timeout=timeout,
    )
    if result.returncode and not allow_failure:
        # Never echo Docker inspect/environment output or credential-bearing logs.
        raise RuntimeError("Docker " + arguments[0] + " failed (output withheld).")
    output = result.stdout + result.stderr if arguments[0] == "logs" else result.stdout
    return output.strip()


def context_check(image):
    tag = "jarvis-render-context-smoke:" + uuid.uuid4().hex[:12]
    command = shlex.join([
        "/app/.venv/bin/python", "-c", "exec(" + repr(FILE_CHECK) + ")",
        "/context", "context",
    ])
    probe = (
        "# syntax=docker/dockerfile:1\nFROM " + image + "\n"
        "RUN --network=none --mount=type=bind,target=/context " + command + "\n"
    )
    try:
        # BuildKit applies the real root .dockerignore; the context is read-only
        # and never copied into a layer. No synthetic secrets enter the repo.
        docker("build", "--platform", "linux/amd64", "--file", "-", "--tag", tag,
               ".", input_text=probe, timeout=180)
    finally:
        docker("image", "rm", tag, allow_failure=True)


def container_check(image, port_value):
    port = port_value or 8000
    name = "jarvis-render-smoke-" + uuid.uuid4().hex[:12]
    env = {**os.environ, "JARVIS_AUTH_SIGNING_KEY": secrets.token_urlsafe(48)}
    arguments = [
        "run", "--detach", "--name", name, "--publish", f"127.0.0.1::{port}",
        "--env", "JARVIS_AUTH_SIGNING_KEY",
        "--env", "PYTHON_DOTENV_DISABLED=1",
        "--env", "JARVIS_TOOLS_ENABLED=false", "--env", "JARVIS_MAPS_ENABLED=false",
        # These variables alone must never activate the local-only launcher.
        "--env", "JARVIS_DEV_AUTH_ENABLED=true",
        "--env", "JARVIS_DEV_PASSCODE=offline-fixture-only",
    ]
    if port_value is not None:
        arguments += ["--env", "PORT=" + str(port_value)]
    created = False
    try:
        docker(*arguments, image, env=env)
        created = True
        binding = docker("port", name, str(port) + "/tcp")
        require(binding.startswith("127.0.0.1:"), "Unexpected smoke-test binding.")
        base = "http://127.0.0.1:" + binding.rsplit(":", 1)[1]
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

        def request(method, path, body=None):
            req = urllib.request.Request(
                base + path, method=method,
                data=json.dumps(body).encode() if body is not None else None,
                headers={"Content-Type": "application/json"},
            )
            try:
                response = opener.open(req, timeout=2)
            except urllib.error.HTTPError as error:
                response = error
            with response:
                return response.code, json.loads(response.read())

        deadline = time.monotonic() + 30
        while time.monotonic() < deadline:
            try:
                if request("GET", "/health")[0] == 200:
                    break
            except (OSError, ValueError):
                pass
            time.sleep(0.2)
        else:
            raise RuntimeError("Container health deadline exceeded.")

        docker("exec", name, "/app/.venv/bin/python", "-c", FILE_CHECK, "/app", "image")
        pid_check = (
            "import os;from pathlib import Path;"
            "args=Path('/proc/1/cmdline').read_bytes().decode().split('\\0');"
            "assert '/bin/sh' not in args and any(a.endswith('/uvicorn') for a in args);"
            f"assert args[args.index('--port')+1]=={str(port)!r};"
            "assert args[args.index('--host')+1]=='0.0.0.0';"
            "assert args[args.index('--workers')+1]=='1';"
            f"assert os.getenv('PORT')=={str(port_value) if port_value is not None else None!r};"
            "print('pid_1_and_port_passed')"
        )
        docker("exec", name, "/app/.venv/bin/python", "-c", pid_check)

        def reject_socket():
            from websockets.exceptions import ConnectionClosed
            from websockets.sync.client import connect

            with connect(base.replace("http:", "ws:") + "/voice/v3",
                         proxy=None, open_timeout=3, close_timeout=3) as socket:
                socket.send("{}")
                try:
                    socket.recv(timeout=3)
                except ConnectionClosed as error:
                    return error.rcvd.code if error.rcvd else None
            raise RuntimeError("Unauthenticated Voice V3 remained open.")

        checks = security_checks(request, reject_socket)
        docker("stop", "--time", "15", name, timeout=25)
        state = json.loads(docker("inspect", "--format", "{{json .State}}", name))
        logs = docker("logs", name)
        # Uvicorn versions can re-raise SIGTERM after completing cleanup.
        require(state["ExitCode"] in (0, 143) and not state["OOMKilled"]
                and "Application shutdown complete." in logs,
                "Container did not shut down gracefully.")
        return {**checks, "port": port, "port_env": port_value,
                "pid_1_exec": True, "private_image_files_excluded": True,
                "graceful_shutdown": True, "exit_code": state["ExitCode"]}
    finally:
        if created:
            docker("rm", "--force", name)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image", default="jarvis-foundation:local")
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--static-only", action="store_true")
    modes.add_argument("--host-only", action="store_true")
    args = parser.parse_args()
    require(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._/@:-]*", args.image) is not None,
            "Invalid local image reference.")
    report = {"static": static_checks(), "provider_calls": 0, "deployed": False}
    if args.static_only:
        report.update(mode="static_only", linux_docker_validated=False)
    elif args.host_only:
        report.update(mode="host_only", security=host_checks(), linux_docker_validated=False)
    else:
        docker("info", timeout=15)
        context_check(args.image)
        report.update(
            mode="docker", image=args.image, linux_docker_validated=True,
            private_context_files_excluded=True,
            render_port=container_check(args.image, 10000),
            fallback_port=container_check(args.image, None),
        )
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    try:
        main()
    except (OSError, RuntimeError, subprocess.SubprocessError) as error:
        print("FAIL " + str(error), file=sys.stderr)
        raise SystemExit(1) from None
