"""Explicit local-only launcher and hidden-prompt setup. Never used by Docker."""

import argparse
import getpass
import hmac
import os
import socket
import sys
import warnings
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from developer_auth import (
    DeveloperAccess, LOCAL_ORIGINS, PrivateConfigurationError, initialize,
    DEPLOYED_ENVIRONMENT_VARIABLES, fixed_code_configuration, load_config,
    local_developer_login_enabled, loopback, private_directory, safe_path,
    check_private, windows_acl,
)


def require_local_environment():
    # Unsupported/container/cloud environments fail closed, even with a private
    # file and opt-in. A normal uvicorn main:app invocation never enables login.
    if sys.platform not in {"darwin", "win32"} or any(Path(p).exists() for p in ("/.dockerenv", "/run/.containerenv")):
        raise PrivateConfigurationError("Developer login requires a native macOS or Windows host.")
    if any(os.getenv(name) for name in DEPLOYED_ENVIRONMENT_VARIABLES):
        raise PrivateConfigurationError("Developer login cannot run in a deployed environment.")


def hidden_passcode() -> str:
    if not sys.stdin.isatty():
        raise PrivateConfigurationError("Run setup in an interactive terminal for a hidden passcode prompt.")
    with warnings.catch_warnings():
        warnings.simplefilter("error", getpass.GetPassWarning)
        first = getpass.getpass("Developer passphrase (at least 12 characters): ")
        second = getpass.getpass("Confirm passphrase: ")
    if not hmac.compare_digest(first.encode(), second.encode()):
        raise PrivateConfigurationError("Passphrases did not match; no configuration was written.")
    return first


def serve(port: int):
    require_local_environment()
    if not local_developer_login_enabled():
        raise PrivateConfigurationError("Enable JARVIS_LOCAL_DEVELOPER_LOGIN=true for local sign in.")
    # Import loads backend/.env; do not replace a conflicting existing key.
    import main
    import uvicorn

    existing = os.getenv("JARVIS_AUTH_SIGNING_KEY", "")
    try:
        configuration = load_config()
    except FileNotFoundError:
        # A normally configured backend can start without passphrase setup.
        # An unsafe/corrupt existing private file still fails closed.
        configuration = fixed_code_configuration(existing)
    if existing and not hmac.compare_digest(existing.encode(), configuration["signing_key"].encode()):
        raise PrivateConfigurationError("Backend signing key conflicts with private setup; existing keys were not changed.")
    os.environ["JARVIS_AUTH_SIGNING_KEY"] = configuration["signing_key"]
    os.environ["JARVIS_BROWSER_ORIGINS"] = ",".join(LOCAL_ORIGINS)
    if not os.getenv("JARVIS_DATABASE_URL"):
        directory = safe_path(private_directory())
        if not directory.exists():
            directory.mkdir(mode=0o700, parents=True)
            if sys.platform == "win32":
                windows_acl(directory, create=True)
        check_private(directory, directory=True)
        safe_path(directory / "jarvis-dev.db")
        os.environ["JARVIS_DATABASE_URL"] = "sqlite:///" + (directory / "jarvis-dev.db").as_posix()
    # CORS was constructed during import; narrow it before middleware starts.
    for middleware in main.app.user_middleware:
        if middleware.cls.__name__ == "CORSMiddleware":
            middleware.kwargs["allow_origins"] = list(LOCAL_ORIGINS)
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
        # No host, reload, workers, TLS, or proxy options are accepted.
        listener.bind(("127.0.0.1", port))
        listener.listen(128)
        if not loopback(listener.getsockname()[0]):
            raise PrivateConfigurationError("Could not verify a loopback-only listener.")
        main.app.state.developer_access = DeveloperAccess(configuration, listener)
        try:
            uvicorn.Server(uvicorn.Config(
                main.app, host="127.0.0.1", port=port, proxy_headers=False,
                forwarded_allow_ips="", access_log=False, workers=1,
            )).run(sockets=[listener])
        finally:
            main.app.state.developer_access = None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    setup = commands.add_parser("setup", help="Choose a reusable passphrase with a hidden prompt.")
    setup.add_argument("--key-file", type=Path, help="Reuse an existing private operator signing key without modifying it.")
    start = commands.add_parser("serve", help="Start the verified loopback-only backend.")
    start.add_argument("--port", type=int, default=8000)
    args = parser.parse_args()
    try:
        require_local_environment()
        if args.command == "setup":
            from dotenv import load_dotenv
            load_dotenv(Path(__file__).resolve().parents[1] / ".env")
            destination = private_directory() / "developer.private.json"
            print(f"Private credentials will be stored at: {destination}")
            print("Setup stores a salted passphrase hash and reuses an existing signing key, or creates a local key if none is supplied.")
            initialize(hidden_passcode(), args.key_file)
            print("Private developer setup saved. Reuse it with: uv run python scripts/local_dev.py serve")
        else:
            if not 1 <= args.port <= 65535:
                raise PrivateConfigurationError("Choose a valid local port.")
            serve(args.port)
    except PrivateConfigurationError as error:
        print(str(error), file=sys.stderr)
        return 1
    except (OSError, UnicodeError, getpass.GetPassWarning):
        # Do not include OS/provider exceptions which may contain private values.
        print("Local developer setup/start failed. Check private file permissions, configuration, environment, and port; see docs/local-developer-login.md.", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
