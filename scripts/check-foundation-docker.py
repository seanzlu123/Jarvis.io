"""Local image only: isolated health/auth checks, no provider credentials or pushes."""

import json
import os
import secrets
import subprocess
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def docker(*arguments, env=None):
    result = subprocess.run(
        ["docker", *arguments], cwd=ROOT, env=env, capture_output=True, text=True
    )
    if result.returncode:
        raise RuntimeError("Local Docker validation command failed.")
    return result.stdout.strip()


def request(base, path, body=None, token=None):
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = "Bearer " + token
    req = urllib.request.Request(
        base + path,
        data=json.dumps(body).encode() if body is not None else None,
        headers=headers,
    )
    try:
        with urllib.request.urlopen(req, timeout=2) as response:
            return response.status
    except urllib.error.HTTPError as error:
        return error.code


def main():
    name = "jarvis-foundation-check-" + uuid.uuid4().hex[:8]
    env = {**os.environ, "JARVIS_AUTH_SIGNING_KEY": secrets.token_urlsafe(48)}
    docker(
        "run",
        "--detach",
        "--rm",
        "--name",
        name,
        "--publish",
        "127.0.0.1::8000",
        "--env",
        "JARVIS_AUTH_SIGNING_KEY",
        "jarvis-foundation:local",
        env=env,
    )
    try:
        port = json.loads(docker("inspect", name))[0]["NetworkSettings"]["Ports"][
            "8000/tcp"
        ][0]["HostPort"]
        base = "http://127.0.0.1:" + port
        for _ in range(30):
            try:
                if request(base, "/health") == 200:
                    break
            except (OSError, urllib.error.URLError):
                pass
            time.sleep(0.2)
        else:
            raise RuntimeError("Container health deadline exceeded.")
        checks = {"health": 200}
        for path in ["/chat", "/tts", "/stt", "/voice/v2/scribe-token"]:
            checks["unauthorized_" + path] = request(base, path, {})
            assert checks["unauthorized_" + path] == 401
        token = docker(
            "exec",
            name,
            "/app/.venv/bin/python",
            "-c",
            "from auth import issue_token;print(issue_token('isolated-fixture'))",
        )
        checks["authenticated_without_provider"] = request(
            base, "/chat", {"message": "non-sensitive fixture"}, token
        )
        assert checks["authenticated_without_provider"] == 503
        checks["no_baked_env"] = (
            docker(
                "exec",
                name,
                "/app/.venv/bin/python",
                "-c",
                "from pathlib import Path;print(not Path('/app/.env').exists())",
            )
            == "True"
        )
        assert checks["no_baked_env"]
        (ROOT / "docs" / "foundation-docker-check.json").write_text(
            json.dumps(
                {
                    "image": "jarvis-foundation:local",
                    "checks": checks,
                    "provider_calls": 0,
                    "deployed": False,
                },
                indent=2,
            )
            + "\n"
        )
        print(
            "PASS isolated local Docker health, authentication and secret-exclusion checks; no paid provider calls."
        )
    finally:
        docker("rm", "--force", name)


if __name__ == "__main__":
    main()
