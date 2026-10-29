"""Synthetic credentials only: no real keys, passphrases or provider requests."""
import base64
import hashlib
import hmac
from unittest.mock import Mock

import jwt
import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

import auth
import main
import private_login as login

PASSPHRASE = "  synthetic permanent test passphrase  "


@pytest.fixture(scope="module")
def verifier():
    return login.create_verifier(PASSPHRASE)


@pytest.fixture
def configured(monkeypatch, verifier):
    monkeypatch.setenv("JARVIS_PRIVATE_LOGIN_HASH", verifier)
    paid = Mock(side_effect=AssertionError("Authentication must not call providers"))
    for name in ("generate_reply", "synthesize_speech", "transcribe_speech"):
        monkeypatch.setattr(main, name, paid)
    yield TestClient(main.app), paid
    paid.assert_not_called()


def sign_in(client):
    response = client.post("/auth/private-login", json={"code": PASSPHRASE})
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    return response.json()


def test_correct_passphrase_issues_separate_bounded_credentials(configured):
    client, _ = configured
    result = sign_in(client)
    access = auth.verify(result["access_token"])
    device = auth.verify(result["device_token"], auth.DEVICE_AUDIENCE)
    assert access["aud"] == "jarvis"  # Enrollment/legacy-client compatibility.
    assert device["aud"] == "jarvis-device"
    assert access["exp"] - access["iat"] == result["expires_in_seconds"] == 1800
    assert device["exp"] - device["iat"] == result["device_expires_in_seconds"] == 7776000
    assert access["sub"] == device["sub"] == result["principal"] == "private-user"
    assert access["iss"] == device["iss"] == auth.ISSUER
    assert access["jti"] != device["jti"]


def test_wrong_code_and_whitespace_changes_are_generic(configured):
    client, _ = configured
    for code in ("incorrect synthetic passphrase", PASSPHRASE.strip()):
        response = client.post("/auth/private-login", json={"code": code})
        assert response.status_code == 401
        assert response.json() == {"detail": "Private access could not be verified."}
        assert code not in response.text


@pytest.mark.parametrize("raw", [None, "", "malformed", "pbkdf2_sha256$1$abcd$abcd",
    "pbkdf2_sha256$999999999999999999999999$abcd$abcd", "x" * 300,
    "pbkdf2_sha256$600000$not_base64$not_base64"])
def test_missing_or_malformed_configuration_fails_closed(monkeypatch, raw):
    if raw is None:
        monkeypatch.delenv("JARVIS_PRIVATE_LOGIN_HASH", raising=False)
    else:
        monkeypatch.setenv("JARVIS_PRIVATE_LOGIN_HASH", raw)
    response = TestClient(main.app).post("/auth/private-login", json={"code": PASSPHRASE})
    assert response.status_code == 503
    assert response.json() == {"detail": "Private sign in is unavailable."}
    assert PASSPHRASE not in response.text


def test_missing_signing_key_also_fails_closed(configured, monkeypatch):
    client, _ = configured
    monkeypatch.delenv("JARVIS_AUTH_SIGNING_KEY")
    assert client.post("/auth/private-login", json={"code": PASSPHRASE}).status_code == 503
    assert client.post("/auth/refresh", json={"device_token": "synthetic"}).status_code == 503


@pytest.mark.parametrize("body", [[], {}, {"code": 42}, {"code": ""},
    {"code": "synthetic-sensitive", "extra": "synthetic-sensitive"},
    {"code": "é" * 513}])
def test_invalid_input_never_echoes_a_supplied_secret(configured, body):
    client, _ = configured
    response = client.post("/auth/private-login", json=body)
    assert response.status_code == 401
    assert response.json() == {"detail": "Private access could not be verified."}
    assert "synthetic-sensitive" not in response.text


def test_malformed_json_and_oversized_auth_bodies_are_bounded(configured):
    client, _ = configured
    assert client.post("/auth/private-login", content=b'{"code":"private').status_code == 401
    assert client.post("/auth/private-login", content=b"x" * 4097).status_code == 413
    assert client.post("/auth/refresh", content=b"x" * 4097).status_code == 413


def test_per_ip_attempts_are_limited_before_password_hashing(configured, monkeypatch):
    client, _ = configured
    derive = Mock(wraps=hashlib.pbkdf2_hmac)
    monkeypatch.setattr(login.hashlib, "pbkdf2_hmac", derive)
    for _ in range(5):
        assert client.post("/auth/private-login", json={"code": "incorrect fixture"}).status_code == 401
    assert client.post("/auth/private-login", json={"code": PASSPHRASE}).status_code == 429
    assert derive.call_count == 5
    other = TestClient(main.app, client=("other-fixture-ip", 123))
    assert other.post("/auth/private-login", json={"code": PASSPHRASE}).status_code == 200


def test_valid_device_refreshes_without_extending_device_expiry(configured):
    client, _ = configured
    original = sign_in(client)
    response = client.post("/auth/refresh", json={"device_token": original["device_token"]})
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    result = response.json()
    assert auth.verify(result["access_token"])["sub"] == original["principal"]
    assert result["expires_in_seconds"] == 1800
    assert result["access_token"] != original["access_token"]
    assert "device_token" not in result


def test_access_and_enrollment_proofs_cannot_refresh(configured):
    client, _ = configured
    original = sign_in(client)
    for token in (original["access_token"], auth.issue_token("fixture", "jarvis-enrollment", 600)):
        assert client.post("/auth/refresh", json={"device_token": token}).status_code == 401


@pytest.mark.parametrize("path", ["/chat", "/tts", "/stt", "/voice/v2/scribe-token"])
def test_device_credential_cannot_authorize_paid_http(configured, path):
    client, _ = configured
    token = sign_in(client)["device_token"]
    assert client.post(path, json={}, headers={"Authorization": "Bearer " + token}).status_code == 401


@pytest.mark.parametrize("path", ["/voice/v2", "/voice/v3"])
def test_device_credential_cannot_authorize_voice(configured, path):
    client, _ = configured
    token = sign_in(client)["device_token"]
    with client.websocket_connect(path) as socket:
        socket.send_json({"type": "authenticate", "access_token": token})
        with pytest.raises(WebSocketDisconnect) as error:
            socket.receive_json()
        assert error.value.code == 1008


def test_expired_device_and_other_signing_keys_cannot_refresh(configured):
    client, _ = configured
    expired = auth.issue_token("fixture", auth.DEVICE_AUDIENCE, -1)
    claims = auth.verify(auth.issue_token("fixture", auth.DEVICE_AUDIENCE, auth.DEVICE_SECONDS), auth.DEVICE_AUDIENCE)
    wrong_key = jwt.encode(claims, "other-fixture-key-" + "b" * 48, algorithm="HS256")
    wrong_algorithm = jwt.encode(claims, auth.signing_key(), algorithm="HS384")
    for token in (expired, wrong_key, wrong_algorithm, "invalid"):
        assert client.post("/auth/refresh", json={"device_token": token}).status_code == 401


@pytest.mark.parametrize("claim,value", [("sub", ""), ("sub", []), ("sub", "x" * 81),
    ("jti", []), ("jti", "x" * 129), ("iat", True), ("iat", "123"),
    ("exp", "9999999999"), ("exp", True), ("aud", ["jarvis-device", "jarvis"]),
    ("iss", "other-issuer")])
def test_malformed_signed_device_claims_fail_closed(configured, claim, value):
    client, _ = configured
    claims = auth.verify(auth.issue_token("fixture", auth.DEVICE_AUDIENCE, auth.DEVICE_SECONDS), auth.DEVICE_AUDIENCE)
    claims[claim] = value
    token = jwt.encode(claims, auth.signing_key(), algorithm="HS256")
    assert client.post("/auth/refresh", json={"device_token": token}).status_code == 401


@pytest.mark.parametrize("claim", ["sub", "jti", "iat", "exp", "aud", "iss"])
def test_missing_device_claims_fail_closed(configured, claim):
    client, _ = configured
    claims = auth.verify(auth.issue_token("fixture", auth.DEVICE_AUDIENCE, auth.DEVICE_SECONDS), auth.DEVICE_AUDIENCE)
    del claims[claim]
    token = jwt.encode(claims, auth.signing_key(), algorithm="HS256")
    assert client.post("/auth/refresh", json={"device_token": token}).status_code == 401


def test_excessive_device_lifetime_fails_closed(configured):
    client, _ = configured
    token = auth.issue_token("fixture", auth.DEVICE_AUDIENCE, auth.DEVICE_SECONDS + 1)
    assert client.post("/auth/refresh", json={"device_token": token}).status_code == 401


def test_refresh_body_errors_never_echo_token(configured):
    client, _ = configured
    for body in ({"device_token": []}, {"device_token": "private-fixture", "extra": True}, {}):
        response = client.post("/auth/refresh", json=body)
        assert response.status_code == 401
        assert "private-fixture" not in response.text


def test_enrollment_recovery_still_works_with_and_without_private_hash(configured, monkeypatch):
    client, _ = configured
    for enabled in (True, False):
        if not enabled:
            monkeypatch.delenv("JARVIS_PRIVATE_LOGIN_HASH")
        proof = auth.issue_token("recovery-fixture", "jarvis-enrollment", 600)
        result = client.post("/auth/enroll", json={"code": proof})
        assert result.status_code == 200
        assert auth.verify(result.json()["access_token"])["sub"] == "recovery-fixture"


def test_verifier_has_random_salt_and_constant_time_digest_comparison(configured, verifier, monkeypatch):
    first = login.parse_verifier(verifier)
    second = login.parse_verifier(login.create_verifier(PASSPHRASE))
    assert first[0] == 600000 and len(first[1]) == 16 and len(first[2]) == 32
    assert first[1:] != second[1:]
    compare = Mock(wraps=hmac.compare_digest)
    monkeypatch.setattr(login.hmac, "compare_digest", compare)
    login.private_login(PASSPHRASE)
    compare.assert_called_once()
    assert all(isinstance(v, bytes) and len(v) == 32 for v in compare.call_args.args)


def test_authentication_never_logs_secrets(configured, verifier, caplog, capsys):
    client, _ = configured
    result = sign_in(client)
    client.post("/auth/refresh", json={"device_token": result["device_token"]})
    client.post("/auth/private-login", json={"code": "wrong synthetic secret"})
    output = caplog.text + capsys.readouterr().out + capsys.readouterr().err
    for secret in (PASSPHRASE, verifier, result["access_token"], result["device_token"], "wrong synthetic secret"):
        assert secret not in output


def test_browser_origin_is_still_required(configured):
    client, _ = configured
    assert client.post("/auth/private-login", json={"code": PASSPHRASE},
                       headers={"Origin": "https://untrusted.invalid"}).status_code == 403


def test_verifier_helper_writes_only_hash_to_private_file(tmp_path, monkeypatch, capsys):
    from scripts import private_login_hash as script
    destination = tmp_path / "operator" / "login.private.txt"
    answers = iter([PASSPHRASE, PASSPHRASE])
    monkeypatch.setattr(script.sys, "argv", ["private_login_hash.py", "--out", str(destination)])
    monkeypatch.setattr(script.sys.stdin, "isatty", lambda: True)
    monkeypatch.setattr(script.getpass, "getpass", lambda _prompt: next(answers))
    script.main()
    raw = destination.read_text()
    login.parse_verifier(raw)
    assert destination.stat().st_mode & 0o777 == 0o600
    output = capsys.readouterr()
    assert PASSPHRASE not in raw + output.out + output.err
    assert raw not in output.out + output.err
    with pytest.raises(Exception, match="overwrite"):
        script.main()


def test_verifier_helper_refuses_noninteractive_and_mismatched_input(tmp_path, monkeypatch):
    from scripts import private_login_hash as script
    destination = tmp_path / "operator" / "login.private.txt"
    monkeypatch.setattr(script.sys, "argv", ["private_login_hash.py", "--out", str(destination)])
    monkeypatch.setattr(script.sys.stdin, "isatty", lambda: False)
    with pytest.raises(Exception, match="interactive"):
        script.main()
    monkeypatch.setattr(script.sys.stdin, "isatty", lambda: True)
    answers = iter([PASSPHRASE, "different synthetic passphrase"])
    monkeypatch.setattr(script.getpass, "getpass", lambda _prompt: next(answers))
    with pytest.raises(Exception, match="did not match"):
        script.main()
    assert not destination.exists()


def test_refresh_is_bounded_and_does_not_depend_on_password_verifier(configured, monkeypatch):
    client, _ = configured
    device = sign_in(client)["device_token"]
    monkeypatch.delenv("JARVIS_PRIVATE_LOGIN_HASH")
    for _ in range(60):
        assert client.post("/auth/refresh", json={"device_token": device}).status_code == 200
    assert client.post("/auth/refresh", json={"device_token": device}).status_code == 429


@pytest.mark.parametrize("count,salt_size,digest_size", [(599999,16,32), (2000001,16,32),
    (600000,15,32), (600000,17,32), (600000,16,31), (600000,16,33)])
def test_malformed_verifier_parameters_fail_before_derivation(count, salt_size, digest_size, monkeypatch):
    raw = "$".join(("pbkdf2_sha256", str(count), base64.b64encode(b"s" * salt_size).decode(),
                    base64.b64encode(b"d" * digest_size).decode()))
    monkeypatch.setenv("JARVIS_PRIVATE_LOGIN_HASH", raw)
    derive = Mock(side_effect=AssertionError("Invalid configuration must not derive a password"))
    monkeypatch.setattr(login.hashlib, "pbkdf2_hmac", derive)
    response = TestClient(main.app).post("/auth/private-login", json={"code": PASSPHRASE})
    assert response.status_code == 503
    derive.assert_not_called()
