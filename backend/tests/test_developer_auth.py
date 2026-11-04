import json
import logging
import socket
import threading
import time
from pathlib import Path
from unittest.mock import Mock

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

import auth
import developer_auth as dev
import main
from scripts import local_dev

PASSPHRASE = "synthetic test passphrase only"


@pytest.fixture(autouse=True)
def explicit_local_developer_mode(monkeypatch):
    monkeypatch.setenv("JARVIS_LOCAL_DEVELOPER_LOGIN", "true")


@pytest.fixture(scope="module")
def configuration():
    salt = bytes(range(16))
    return {
        "version": 1, "kdf": "scrypt-131072-8-1", "salt": salt.hex(),
        "digest": dev.derive(PASSPHRASE, salt).hex(),
        "principal": "local-developer-" + "a" * 32,
        "signing_key": "test-only-signing-key-" + "a" * 48,
    }


@pytest.fixture
def local_client(monkeypatch, configuration):
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen()
        access = dev.DeveloperAccess(configuration, listener)
        monkeypatch.setattr(main.app.state, "developer_access", access, raising=False)
        with TestClient(main.app, base_url=f"http://127.0.0.1:{listener.getsockname()[1]}", client=("127.0.0.1", 12000)) as client:
            yield client, access


def test_explicit_local_login_uses_normal_jwt_and_middleware(local_client, monkeypatch):
    client, access = local_client
    assert client.get("/auth/capabilities").json() == {"developer_login": True}
    response = client.post("/auth/developer", json={"passcode": PASSPHRASE})
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    result = response.json()
    claims = auth.verify(result["access_token"])
    assert claims["sub"] == result["principal"] == access.configuration["principal"]
    assert claims["exp"] - claims["iat"] == result["expires_in_seconds"] == 1800
    paid = Mock(return_value="Synthetic GPT response")
    monkeypatch.setattr(main, "generate_reply", paid)
    assert client.post("/chat", json={"message": "hello"}).status_code == 401
    paid.assert_not_called()
    assert client.post("/chat", json={"message": "hello"}, headers={"Authorization": "Bearer " + result["access_token"]}).json() == {"response": "Synthetic GPT response"}
    paid.assert_called_once()
    assert claims["sub"] in auth._requests
    paid.reset_mock()
    # Advance verification past this actual login credential's expiry.
    import jwt.api_jwt
    from datetime import datetime, timezone
    clock = Mock()
    clock.now.return_value = datetime.fromtimestamp(claims["exp"] + 1, timezone.utc)
    monkeypatch.setattr(jwt.api_jwt, "datetime", clock)
    assert client.post("/chat", json={"message": "hello"}, headers={"Authorization": "Bearer " + result["access_token"]}).status_code == 401
    paid.assert_not_called()


def test_incorrect_passcode_and_shared_bounded_attempt_limit(local_client, monkeypatch):
    client, access = local_client
    now = [1000.0]
    monkeypatch.setattr(dev.time, "monotonic", lambda: now[0])
    for _ in range(dev.ATTEMPTS):
        assert client.post("/auth/developer", json={"passcode": "incorrect fixture"}).status_code == 401
    # Even a valid credential is throttled after repeated failures.
    assert client.post("/auth/developer", json={"passcode": PASSPHRASE}).status_code == 429
    assert len(access.attempts) == dev.ATTEMPTS
    now[0] += dev.WINDOW_SECONDS + 1
    assert client.post("/auth/developer", json={"passcode": PASSPHRASE}).status_code == 200


def test_normal_deployment_ignores_private_file_and_opt_in_environment_variables(monkeypatch, private_dir, configuration):
    private_dir.mkdir(mode=0o700)
    private_file = private_dir / dev.CONFIG_NAME
    private_file.write_text(json.dumps(configuration))
    private_file.chmod(0o600)
    assert dev.load_config() == configuration
    monkeypatch.setattr(main.app.state, "developer_access", None, raising=False)
    monkeypatch.setenv("JARVIS_DEV_AUTH_ENABLED", "true")
    monkeypatch.setenv("JARVIS_DEV_PASSCODE", PASSPHRASE)
    client = TestClient(main.app, base_url="http://127.0.0.1:8000", client=("127.0.0.1", 123))
    assert client.get("/auth/capabilities").json() == {"developer_login": False}
    assert client.post("/auth/developer", json={"passcode": PASSPHRASE}).status_code == 404
    monkeypatch.delenv("JARVIS_AUTH_SIGNING_KEY")
    assert client.post("/auth/developer", json={"passcode": PASSPHRASE}).status_code == 404
    assert client.get("/auth/capabilities").json() == {"developer_login": False}


@pytest.mark.parametrize("peer", ["203.0.113.5", "192.168.1.10", "::ffff:203.0.113.5", "testclient"])
def test_remote_peer_cannot_forge_local_headers(local_client, peer):
    client, _ = local_client
    with TestClient(main.app, base_url=str(client.base_url), client=(peer, 123)) as remote:
        response = remote.post("/auth/developer", json={"passcode": PASSPHRASE}, headers={"Origin": "http://localhost:8081", "X-Forwarded-For": "127.0.0.1", "Forwarded": "for=127.0.0.1"})
        assert response.status_code == 403
        assert remote.get("/auth/capabilities").json() == {"developer_login": False}


@pytest.mark.parametrize("header", ["Forwarded", "Via", "X-Forwarded-For", "X-Forwarded-Host", "X-Forwarded-Proto", "X-Real-IP"])
def test_proxy_headers_rejected_even_from_loopback(local_client, header):
    client, _ = local_client
    headers = {header: "127.0.0.1"}
    assert client.post("/auth/developer", json={"passcode": PASSPHRASE}, headers=headers).status_code == 403
    assert client.get("/auth/capabilities", headers=headers).json() == {"developer_login": False}


@pytest.mark.parametrize("headers", [{"Host": "public.example"}, {"Origin": "https://untrusted.example"}])
def test_rebinding_and_public_browser_are_rejected(local_client, headers):
    client, _ = local_client
    assert client.post("/auth/developer", json={"passcode": PASSPHRASE}, headers=headers).status_code == 403


def test_wildcard_listener_and_closed_listener_fail_closed(local_client):
    client, access = local_client
    with socket.socket() as public:
        public.bind(("0.0.0.0", 0))
        access.listener = public
        assert client.post("/auth/developer", json={"passcode": PASSPHRASE}).status_code == 403
    assert client.post("/auth/developer", json={"passcode": PASSPHRASE}).status_code == 404


@pytest.mark.parametrize("server,peer", [(None, ("127.0.0.1", 1)), (("127.0.0.1", 1), None), (("127.0.0.1", 1), ("127.0.0.1", 1))])
def test_missing_or_mismatched_socket_identity_fails_closed(local_client, server, peer):
    _, access = local_client
    with pytest.raises(HTTPException):
        access.require_local({"client": peer, "server": server, "headers": []})


@pytest.mark.parametrize("payload", [{"passcode": [PASSPHRASE]}, {"passcode": PASSPHRASE, "unexpected": "private"}, {"passcode": "x" * 1025}, {}, []])
def test_validation_errors_never_echo_credentials(local_client, payload, caplog):
    client, access = local_client
    with caplog.at_level(logging.DEBUG):
        result = client.post("/auth/developer", json=payload)
    assert result.status_code == 400
    for secret in [PASSPHRASE, access.configuration["digest"], access.configuration["signing_key"]]:
        assert secret not in result.text + caplog.text


def test_malformed_body_and_body_bound(local_client):
    client, _ = local_client
    assert client.post("/auth/developer", content=b"not-json").status_code == 400
    assert client.post("/auth/developer", content=b"x" * 4097).status_code == 413


def test_login_and_failures_do_not_log_secrets(local_client, caplog, capsys):
    client, access = local_client
    with caplog.at_level(logging.DEBUG):
        result = client.post("/auth/developer", json={"passcode": PASSPHRASE}).json()
        client.post("/auth/developer", json={"passcode": "incorrect fixture"})
    output = caplog.text + capsys.readouterr().out
    for secret in [PASSPHRASE, access.configuration["digest"], access.configuration["signing_key"], result["access_token"]]:
        assert secret not in output


def test_enrollment_and_principal_isolation_still_apply(local_client):
    import voice_v2
    client, access = local_client
    token = client.post("/auth/developer", json={"passcode": PASSPHRASE}).json()["access_token"]
    proof = auth.issue_token("another-principal", "jarvis-enrollment", 600)
    other = client.post("/auth/enroll", json={"code": proof})
    assert other.status_code == 200
    assert client.post("/auth/enroll", json={"code": proof}).status_code == 401
    assert auth.verify(other.json()["access_token"])["sub"] == "another-principal"
    session = voice_v2.VoiceSession("developer-fixture", "nova", principal=access.configuration["principal"])
    session.segments[(1, 1)] = b"private fixture audio"
    voice_v2._sessions[session.session_id] = session
    try:
        path = "/voice/v2/audio/developer-fixture/1/1"
        assert client.get(path, headers={"Authorization": "Bearer " + token}).content == b"private fixture audio"
        assert client.get(path, headers={"Authorization": "Bearer " + other.json()["access_token"]}).status_code == 404
    finally:
        voice_v2._sessions.pop(session.session_id, None)


@pytest.fixture
def private_dir(tmp_path, monkeypatch):
    directory = tmp_path.resolve() / "private"
    monkeypatch.setattr(dev, "private_directory", lambda: directory)
    return directory


def test_setup_hashes_passphrase_salts_uniquely_and_refuses_overwrite(private_dir):
    destination = dev.initialize(PASSPHRASE)
    original = destination.read_bytes()
    assert PASSPHRASE.encode() not in original
    value = dev.load_config()
    assert value["digest"] == dev.derive(PASSPHRASE, bytes.fromhex(value["salt"])).hex()
    assert destination.stat().st_mode & 0o777 == 0o600
    assert private_dir.stat().st_mode & 0o777 == 0o700
    with pytest.raises(dev.PrivateConfigurationError, match="refusing to overwrite"):
        dev.initialize(PASSPHRASE)
    assert destination.read_bytes() == original
    # Another private location receives a fresh salt and principal.
    destination.unlink()
    dev.initialize(PASSPHRASE)
    second = dev.load_config()
    assert value["salt"] != second["salt"]
    assert value["principal"] != second["principal"]


def test_importing_existing_operator_key_preserves_original(private_dir, tmp_path, monkeypatch):
    key_file = tmp_path.resolve() / "operator.private.json"
    original = json.dumps({"JARVIS_AUTH_SIGNING_KEY": "existing-fixture-key-" + "b" * 48}).encode()
    key_file.write_bytes(original)
    key_file.chmod(0o600)
    monkeypatch.delenv("JARVIS_AUTH_SIGNING_KEY")
    dev.initialize(PASSPHRASE, key_file)
    assert dev.load_config()["signing_key"] == json.loads(original)["JARVIS_AUTH_SIGNING_KEY"]
    assert key_file.read_bytes() == original


def test_conflicting_or_invalid_existing_key_is_not_replaced(private_dir, tmp_path, monkeypatch):
    key_file = tmp_path.resolve() / "operator.private.json"
    key_file.write_text(json.dumps({"JARVIS_AUTH_SIGNING_KEY": "conflict-" + "b" * 48}))
    key_file.chmod(0o600)
    with pytest.raises(dev.PrivateConfigurationError):
        dev.initialize(PASSPHRASE, key_file)
    monkeypatch.setenv("JARVIS_AUTH_SIGNING_KEY", "short")
    with pytest.raises(dev.PrivateConfigurationError):
        dev.initialize(PASSPHRASE)
    assert not private_dir.exists()


@pytest.mark.parametrize("passphrase", ["short", "x" * 1025, "é" * 600])
def test_invalid_setup_passphrase_writes_nothing(private_dir, passphrase):
    with pytest.raises(dev.PrivateConfigurationError):
        dev.initialize(passphrase)
    assert not private_dir.exists()


@pytest.mark.parametrize("field,value", [("version", True), ("version", 2), ("kdf", "fast-hash"), ("salt", "zz" * 16), ("salt", "00"), ("digest", "zz" * 32), ("principal", "other"), ("signing_key", "short"), ("signing_key", []), ("extra", "private-value")])
def test_invalid_private_config_has_safe_errors(configuration, field, value):
    malformed = {**configuration, field: value}
    with pytest.raises(dev.PrivateConfigurationError) as error:
        dev.parse_config(json.dumps(malformed))
    assert "private-value" not in str(error.value)


@pytest.mark.parametrize("raw", ["not-json", "[]", "null", "{}"])
def test_unparseable_private_config_is_rejected(raw):
    with pytest.raises(dev.PrivateConfigurationError):
        dev.parse_config(raw)


def test_missing_oversized_linked_or_public_private_files_fail_closed(private_dir, tmp_path):
    with pytest.raises(OSError):
        dev.load_config()
    private_dir.mkdir(mode=0o700)
    destination = private_dir / dev.CONFIG_NAME
    destination.write_text("x" * 8193)
    destination.chmod(0o600)
    with pytest.raises(dev.PrivateConfigurationError, match="too large"):
        dev.load_config()
    destination.chmod(0o644)
    with pytest.raises(dev.PrivateConfigurationError, match="permissions"):
        dev.load_config()
    destination.unlink()
    destination.symlink_to(tmp_path.resolve() / "somewhere-else")
    with pytest.raises(dev.PrivateConfigurationError, match="links"):
        dev.load_config()


@pytest.mark.parametrize("path", [dev.REPOSITORY / "private", Path.home() / "OneDrive" / "private"])
def test_repo_and_synchronized_paths_are_rejected(path):
    with pytest.raises(dev.PrivateConfigurationError):
        dev.safe_path(path)


def test_windows_default_is_local_appdata(monkeypatch, tmp_path):
    monkeypatch.setattr(dev.sys, "platform", "win32")
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path))
    assert dev.private_directory() == tmp_path / "JarvisPrivate"
    monkeypatch.delenv("LOCALAPPDATA")
    with pytest.raises(dev.PrivateConfigurationError):
        dev.private_directory()


def test_windows_acl_uses_sid_and_argument_safe_path(monkeypatch, tmp_path):
    run = Mock()
    monkeypatch.setattr(dev.subprocess, "run", run)
    path = tmp_path / "path with ' quotes"
    dev.windows_acl(path, create=True)
    arguments, options = run.call_args
    script = arguments[0][-1]
    assert str(path) not in script
    assert "SetAccessRuleProtection($true, $false)" in script
    assert "WindowsIdentity" in script
    assert options["env"]["JARVIS_PRIVATE_ACL_PATH"] == str(path)
    run.side_effect = OSError("private subprocess detail")
    with pytest.raises(dev.PrivateConfigurationError) as error:
        dev.windows_acl(path)
    assert "private subprocess detail" not in str(error.value)


@pytest.mark.parametrize("variable", ["AWS_EXECUTION_ENV", "ECS_CONTAINER_METADATA_URI", "ECS_CONTAINER_METADATA_URI_V4", "KUBERNETES_SERVICE_HOST"])
def test_cloud_environment_is_refused(monkeypatch, variable):
    monkeypatch.setenv(variable, "configured")
    with pytest.raises(dev.PrivateConfigurationError):
        local_dev.require_local_environment()


def test_container_and_unknown_host_are_refused(monkeypatch):
    monkeypatch.setattr(Path, "exists", lambda path: str(path) == "/.dockerenv")
    with pytest.raises(dev.PrivateConfigurationError):
        local_dev.require_local_environment()
    monkeypatch.setattr(local_dev.sys, "platform", "linux")
    with pytest.raises(dev.PrivateConfigurationError):
        local_dev.require_local_environment()


def test_setup_requires_hidden_interactive_matching_input(monkeypatch):
    monkeypatch.setattr(local_dev.sys.stdin, "isatty", lambda: False)
    with pytest.raises(dev.PrivateConfigurationError, match="interactive"):
        local_dev.hidden_passcode()
    monkeypatch.setattr(local_dev.sys.stdin, "isatty", lambda: True)
    monkeypatch.setattr(local_dev.getpass, "getpass", Mock(side_effect=[PASSPHRASE, "different fixture"]))
    with pytest.raises(dev.PrivateConfigurationError, match="did not match"):
        local_dev.hidden_passcode()


def test_launcher_owns_loopback_listener_and_disables_proxy_trust(monkeypatch, configuration):
    monkeypatch.setattr(local_dev, "load_config", lambda: configuration)
    captured = {}
    import uvicorn
    class Server:
        def __init__(self, config):
            captured["config"] = config
        def run(self, sockets):
            captured["bound"] = sockets[0].getsockname()
            assert main.app.state.developer_access.listener is sockets[0]
    monkeypatch.setattr(uvicorn, "Server", Server)
    local_dev.serve(0)
    assert captured["bound"][0] == "127.0.0.1"
    config = captured["config"]
    assert config.proxy_headers is False
    assert config.forwarded_allow_ips == ""
    assert config.workers == 1 and config.reload is False and config.access_log is False
    assert main.app.state.developer_access is None


def test_launcher_refuses_conflicting_key_before_start(monkeypatch, configuration):
    monkeypatch.setattr(local_dev, "load_config", lambda: configuration)
    monkeypatch.setenv("JARVIS_AUTH_SIGNING_KEY", "conflicting-fixture-key-" + "b" * 48)
    with pytest.raises(dev.PrivateConfigurationError, match="conflicts"):
        local_dev.serve(0)


def test_real_launcher_socket_login_and_proxy_rejection(monkeypatch, configuration):
    """Exercise the real Uvicorn ASGI peer/server tuples, not just TestClient."""
    import httpx
    import uvicorn
    monkeypatch.setattr(local_dev, "load_config", lambda: configuration)
    original_server = uvicorn.Server
    state = {}
    ready = threading.Event()
    class ObservedServer(original_server):
        def run(self, sockets):
            state["server"] = self
            state["base"] = f"http://127.0.0.1:{sockets[0].getsockname()[1]}"
            ready.set()
            return super().run(sockets=sockets)
    monkeypatch.setattr(uvicorn, "Server", ObservedServer)
    thread = threading.Thread(target=local_dev.serve, args=(0,), daemon=True)
    thread.start()
    try:
        assert ready.wait(5)
        deadline = time.monotonic() + 5
        while not state["server"].started and time.monotonic() < deadline:
            time.sleep(0.01)
        assert state["server"].started
        with httpx.Client(base_url=state["base"], trust_env=False) as client:
            assert client.get("/auth/capabilities").json() == {"developer_login": True}
            login = client.post("/auth/developer", json={"passcode": PASSPHRASE})
            assert login.status_code == 200
            assert auth.verify(login.json()["access_token"])["sub"] == configuration["principal"]
            fixed = client.post("/auth/developer", json={"passcode": dev.LOCAL_DEVELOPMENT_PASSCODE})
            assert fixed.status_code == 200
            assert auth.verify(fixed.json()["access_token"])["sub"] == configuration["principal"]
            assert client.post("/auth/developer", json={"passcode": PASSPHRASE}, headers={"Forwarded": "for=127.0.0.1"}).status_code == 403
            assert client.post("/chat", json={"message": "hello"}).status_code == 401
    finally:
        if "server" in state:
            state["server"].should_exit = True
        thread.join(5)
        assert not thread.is_alive()
    assert main.app.state.developer_access is None


def test_kdf_failure_is_safe_and_does_not_grant_access(local_client, monkeypatch):
    client, _ = local_client
    monkeypatch.setattr(dev.hashlib, "scrypt", Mock(side_effect=ValueError("private implementation detail")))
    response = client.post("/auth/developer", json={"passcode": PASSPHRASE})
    assert response.status_code == 503
    assert "private implementation detail" not in response.text


def test_private_directory_permissions_and_key_file_errors(private_dir, tmp_path):
    private_dir.mkdir(mode=0o755)
    with pytest.raises(dev.PrivateConfigurationError, match="permissions"):
        dev.initialize(PASSPHRASE)
    private_dir.chmod(0o700)
    malformed = tmp_path.resolve() / "operator.private.json"
    malformed.write_text("not-json")
    malformed.chmod(0o600)
    with pytest.raises(dev.PrivateConfigurationError):
        dev.initialize(PASSPHRASE, malformed)
    assert not (private_dir / dev.CONFIG_NAME).exists()
