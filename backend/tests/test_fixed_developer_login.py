"""Fixed local convenience login; provider calls and real credentials are forbidden."""
import logging
import os
import socket
from unittest.mock import Mock

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

import auth
import developer_auth as dev
import main
import private_login
from scripts import local_dev


@pytest.fixture
def local_backend(monkeypatch):
    monkeypatch.setenv("JARVIS_LOCAL_DEVELOPER_LOGIN", "true")
    configuration = dev.fixed_code_configuration(auth.signing_key())
    paid = Mock(side_effect=AssertionError("Developer authentication must not call providers"))
    for name in ("generate_reply", "synthesize_speech", "transcribe_speech"):
        monkeypatch.setattr(main, name, paid)
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen()
        access = dev.DeveloperAccess(configuration, listener)
        monkeypatch.setattr(main.app.state, "developer_access", access, raising=False)
        with TestClient(main.app, base_url=f"http://127.0.0.1:{listener.getsockname()[1]}", client=("127.0.0.1", 12345)) as client:
            yield client, access, paid
    paid.assert_not_called()


def test_requested_fixed_code_uses_existing_access_token_without_device_credential(local_backend):
    client, access, paid = local_backend
    original_key = os.environ["JARVIS_AUTH_SIGNING_KEY"]
    assert client.get("/auth/capabilities").json() == {"developer_login": True}
    response = client.post("/auth/developer", json={"passcode": dev.LOCAL_DEVELOPMENT_PASSCODE})
    assert response.status_code == 200
    result = response.json()
    assert set(result) == {"access_token", "principal", "expires_in_seconds"}
    claims = auth.verify(result["access_token"])
    assert claims["sub"] == access.configuration["principal"]
    assert claims["exp"] - claims["iat"] == result["expires_in_seconds"] == 1800
    assert response.headers["cache-control"] == "no-store"
    assert os.environ["JARVIS_AUTH_SIGNING_KEY"] == original_key
    paid.assert_not_called()


def test_wrong_code_is_rejected_without_echoing_input(local_backend):
    client, _, _ = local_backend
    response = client.post("/auth/developer", json={"passcode": "incorrect local fixture"})
    assert response.status_code == 401
    assert "incorrect local fixture" not in response.text


@pytest.mark.parametrize("flag", [None, "false", "False", "", "1"])
def test_disabled_mode_is_unavailable_even_with_an_attached_local_listener(local_backend, monkeypatch, flag):
    client, access, _ = local_backend
    if flag is None:
        monkeypatch.delenv("JARVIS_LOCAL_DEVELOPER_LOGIN")
    else:
        monkeypatch.setenv("JARVIS_LOCAL_DEVELOPER_LOGIN", flag)
    assert client.get("/auth/capabilities").json() == {"developer_login": False}
    assert client.post("/auth/developer", json={"passcode": dev.LOCAL_DEVELOPMENT_PASSCODE}).status_code == 404
    with pytest.raises(HTTPException) as denied:
        access.login(dev.LOCAL_DEVELOPMENT_PASSCODE)
    assert denied.value.status_code == 404


@pytest.mark.parametrize("variable", dev.DEPLOYED_ENVIRONMENT_VARIABLES)
def test_deployed_environments_refuse_fixed_code_even_with_opt_in(local_backend, monkeypatch, variable):
    client, _, _ = local_backend
    monkeypatch.setenv(variable, "hosted-fixture")
    assert client.get("/auth/capabilities").json() == {"developer_login": False}
    assert client.post("/auth/developer", json={"passcode": dev.LOCAL_DEVELOPMENT_PASSCODE}).status_code == 404
    with pytest.raises(dev.PrivateConfigurationError):
        local_dev.require_local_environment()


@pytest.mark.parametrize("base,peer", [
    ("https://jarvis-backend-cmyi.onrender.com", "127.0.0.1"),
    ("http://192.168.1.10:8000", "127.0.0.1"),
    ("http://127.0.0.1:8000", "203.0.113.1"),
])
def test_hosted_lan_and_nonlocal_peer_requests_cannot_use_fixed_code(local_backend, base, peer):
    with TestClient(main.app, base_url=base, client=(peer, 12345)) as client:
        assert client.post("/auth/developer", json={"passcode": dev.LOCAL_DEVELOPMENT_PASSCODE}).status_code == 403


def test_normal_uvicorn_application_never_attaches_developer_login(monkeypatch):
    monkeypatch.setenv("JARVIS_LOCAL_DEVELOPER_LOGIN", "true")
    monkeypatch.setattr(main.app.state, "developer_access", None, raising=False)
    with TestClient(main.app, base_url="https://jarvis-backend-cmyi.onrender.com", client=("127.0.0.1", 12345)) as client:
        assert client.get("/auth/capabilities").json() == {"developer_login": False}
        assert client.post("/auth/developer", json={"passcode": dev.LOCAL_DEVELOPMENT_PASSCODE}).status_code == 404


def test_wildcard_listener_cannot_use_fixed_code(local_backend):
    client, access, _ = local_backend
    with socket.socket() as listener:
        listener.bind(("0.0.0.0", 0))
        access.listener = listener
        assert client.post("/auth/developer", json={"passcode": dev.LOCAL_DEVELOPMENT_PASSCODE}).status_code == 403


def test_fixed_code_does_not_change_permanent_login_or_refresh(local_backend, monkeypatch):
    client, _, _ = local_backend
    permanent_phrase = "synthetic permanent credential for isolation"
    monkeypatch.setenv("JARVIS_PRIVATE_LOGIN_HASH", private_login.create_verifier(permanent_phrase))
    assert client.post("/auth/private-login", json={"code": dev.LOCAL_DEVELOPMENT_PASSCODE}).status_code == 401
    permanent = client.post("/auth/private-login", json={"code": permanent_phrase})
    assert permanent.status_code == 200
    result = permanent.json()
    assert result["device_expires_in_seconds"] == 7776000
    renewed = client.post("/auth/refresh", json={"device_token": result["device_token"]})
    assert renewed.status_code == 200
    assert renewed.json()["expires_in_seconds"] == 1800
    assert auth.verify(renewed.json()["access_token"])["sub"] == result["principal"]
    assert client.post("/auth/refresh", json={"device_token": dev.LOCAL_DEVELOPMENT_PASSCODE}).status_code == 401


def test_success_failure_and_validation_never_log_fixed_code_or_tokens(local_backend, caplog, capsys):
    client, access, _ = local_backend
    with caplog.at_level(logging.DEBUG):
        result = client.post("/auth/developer", json={"passcode": dev.LOCAL_DEVELOPMENT_PASSCODE}).json()
        client.post("/auth/developer", json={"passcode": "incorrect local fixture"})
        invalid = client.post("/auth/developer", json={"passcode": [dev.LOCAL_DEVELOPMENT_PASSCODE]})
    captured = capsys.readouterr()
    output = caplog.text + captured.out + captured.err + invalid.text
    for secret in (dev.LOCAL_DEVELOPMENT_PASSCODE, result["access_token"], access.configuration["signing_key"], access.configuration["digest"]):
        assert secret not in output


def test_launcher_requires_explicit_flag_before_reading_private_configuration(monkeypatch):
    monkeypatch.delenv("JARVIS_LOCAL_DEVELOPER_LOGIN", raising=False)
    load = Mock(side_effect=AssertionError("Disabled mode must not read private configuration"))
    monkeypatch.setattr(local_dev, "load_config", load)
    with pytest.raises(dev.PrivateConfigurationError, match="JARVIS_LOCAL_DEVELOPER_LOGIN"):
        local_dev.serve(0)
    load.assert_not_called()


def test_launcher_can_reuse_an_existing_key_without_passphrase_setup_or_key_rotation(monkeypatch):
    monkeypatch.setenv("JARVIS_LOCAL_DEVELOPER_LOGIN", "true")
    original_key = auth.signing_key()
    monkeypatch.setattr(local_dev, "load_config", Mock(side_effect=FileNotFoundError))
    import uvicorn
    class LocalServer:
        def __init__(self, config):
            assert config.proxy_headers is False and config.access_log is False
        def run(self, sockets):
            access = main.app.state.developer_access
            assert access.listener is sockets[0]
            assert access.login(dev.LOCAL_DEVELOPMENT_PASSCODE)["expires_in_seconds"] == 1800
    monkeypatch.setattr(uvicorn, "Server", LocalServer)
    local_dev.serve(0)
    assert os.environ["JARVIS_AUTH_SIGNING_KEY"] == original_key
    assert main.app.state.developer_access is None


def test_missing_setup_never_generates_a_new_signing_key(monkeypatch):
    monkeypatch.setenv("JARVIS_LOCAL_DEVELOPER_LOGIN", "true")
    monkeypatch.delenv("JARVIS_AUTH_SIGNING_KEY")
    monkeypatch.setattr(local_dev, "load_config", Mock(side_effect=FileNotFoundError))
    with pytest.raises(dev.PrivateConfigurationError, match="existing local signing key"):
        local_dev.serve(0)
    assert "JARVIS_AUTH_SIGNING_KEY" not in os.environ
