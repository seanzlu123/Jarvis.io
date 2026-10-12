from unittest.mock import Mock
import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect
import main
import auth


@pytest.mark.parametrize(
    "path,payload",
    [
        ("/chat", {"message": "hello"}),
        ("/tts", {"text": "hello"}),
        ("/voice/v2/scribe-token", {}),
    ],
)
def test_unauthorized_requests_never_reach_paid_providers(monkeypatch, path, payload):
    paid = Mock(side_effect=AssertionError("provider must not be called"))
    monkeypatch.setattr(main, "generate_reply", paid)
    monkeypatch.setattr(main, "synthesize_speech", paid)
    response = TestClient(main.app).post(path, json=payload)
    assert response.status_code == 401
    paid.assert_not_called()


def test_unauthorized_stt_and_audio_retrieval():
    client = TestClient(main.app)
    assert (
        client.post("/stt", files={"file": ("fixture.wav", b"fixture")}).status_code
        == 401
    )
    assert client.get("/voice/v2/audio/private/1/1").status_code == 401


def test_missing_configuration_fails_closed(monkeypatch):
    monkeypatch.delenv("JARVIS_AUTH_SIGNING_KEY", raising=False)
    assert (
        TestClient(main.app).post("/chat", json={"message": "hello"}).status_code == 503
    )


def test_enrollment_requires_signed_expiring_single_use_proof():
    client = TestClient(main.app)
    assert (
        client.post("/auth/enroll", json={"code": "not-a-credential"}).status_code
        == 401
    )
    code = auth.issue_token("fixture-principal", "jarvis-enrollment", 600)
    response = client.post("/auth/enroll", json={"code": code})
    assert response.status_code == 200
    assert auth.verify(response.json()["access_token"])["sub"] == "fixture-principal"
    assert client.post("/auth/enroll", json={"code": code}).status_code == 401
    assert (
        client.post(
            "/auth/enroll",
            json={
                "code": auth.issue_token("fixture-principal", "jarvis-enrollment", -1)
            },
        ).status_code
        == 401
    )


@pytest.mark.parametrize("path", ["/voice/v2", "/voice/v3"])
def test_websocket_rejects_invalid_credentials_before_work(path):
    with TestClient(main.app).websocket_connect(path) as socket:
        socket.send_json({"type": "authenticate", "access_token": "invalid"})
        with pytest.raises(WebSocketDisconnect) as error:
            socket.receive_json()
        assert error.value.code == 1008


@pytest.mark.parametrize("path", ["/voice/v2", "/voice/v3"])
@pytest.mark.parametrize("payload", [[], {"type": "authenticate", "access_token": []}, "binary", "oversized"])
def test_websocket_malformed_auth_fails_closed(path, payload):
    with TestClient(main.app).websocket_connect(path) as socket:
        if payload == "binary":
            socket.send_bytes(b"not-json")
        elif payload == "oversized":
            socket.send_text('{"type":"authenticate","access_token":"' + "é" * 2050 + '"}')
        else:
            socket.send_json(payload)
        with pytest.raises(WebSocketDisconnect) as error:
            socket.receive_json()
        assert error.value.code == 1008


@pytest.mark.parametrize("claim,value", [("jti", []), ("jti", ""), ("exp", "9999999999"), ("iat", True)])
def test_malformed_signed_claims_are_rejected(claim, value):
    import jwt
    from fastapi import HTTPException
    claims = auth.verify(auth.issue_token("fixture"))
    claims[claim] = value
    token = jwt.encode(claims, auth.signing_key(), algorithm="HS256")
    with pytest.raises(HTTPException) as error:
        auth.verify(token)
    assert error.value.status_code == 401


def test_body_bound_and_browser_origin(monkeypatch):
    client = TestClient(main.app)
    headers = {"Authorization": "Bearer " + auth.issue_token("test")}
    assert (
        client.post(
            "/chat", content=b"x" * (auth.MAX_BODY + 1), headers=headers
        ).status_code
        == 413
    )
    assert (
        client.post(
            "/chat",
            json={"message": "hello"},
            headers={**headers, "Origin": "https://untrusted.invalid"},
        ).status_code
        == 403
    )


def test_process_local_quota_is_bounded():
    for _ in range(60):
        auth.charge("fixture")
    with pytest.raises(Exception) as error:
        auth.charge("fixture")
    assert error.value.status_code == 429


def test_enrollment_consumption_is_atomic_across_threads():
    from concurrent.futures import ThreadPoolExecutor
    from fastapi import HTTPException

    code = auth.issue_token("fixture-principal", "jarvis-enrollment", 600)

    def use():
        try:
            return auth.enroll(code)["expires_in_seconds"]
        except HTTPException as error:
            return error.status_code

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(lambda _: use(), range(2)))
    assert sorted(results) == [401, 1800]


def test_expired_http_credentials_fail_before_paid_work(monkeypatch):
    paid = Mock(side_effect=AssertionError("must not call provider"))
    monkeypatch.setattr(main, "generate_reply", paid)
    assert (
        TestClient(main.app)
        .post(
            "/chat",
            json={"message": "fixture"},
            headers={
                "Authorization": "Bearer " + auth.issue_token("fixture", seconds=-1)
            },
        )
        .status_code
        == 401
    )
    paid.assert_not_called()


def test_retained_legacy_audio_is_owned_by_the_authenticated_principal():
    import voice_v2

    session = voice_v2.VoiceSession("fixture-session", "nova", principal="owner")
    session.segments[(1, 1)] = b"fixture"
    voice_v2._sessions[session.session_id] = session
    try:
        client = TestClient(main.app)
        path = "/voice/v2/audio/fixture-session/1/1"
        assert (
            client.get(
                path, headers={"Authorization": "Bearer " + auth.issue_token("other")}
            ).status_code
            == 404
        )
        assert (
            client.get(
                path, headers={"Authorization": "Bearer " + auth.issue_token("owner")}
            ).content
            == b"fixture"
        )
    finally:
        voice_v2._sessions.pop(session.session_id, None)


def test_work_slot_limits_release_after_cancellation():
    import asyncio
    from fastapi import HTTPException

    async def exercise():
        async with auth.work_slot("fixture", 1):
            with pytest.raises(HTTPException) as error:
                async with auth.work_slot("fixture", 1):
                    pass
            assert error.value.status_code == 429
        async with auth.work_slot("fixture", 1):
            assert auth._active["fixture"] == 1
        assert not auth._active

    asyncio.run(exercise())


@pytest.mark.parametrize("path", ["/voice/v2", "/voice/v3"])
def test_websocket_origin_is_checked_even_with_valid_credentials(path):
    with pytest.raises(WebSocketDisconnect):
        with TestClient(main.app).websocket_connect(
            path, headers={"Origin": "https://untrusted.invalid"}
        ) as socket:
            socket.send_json(
                {"type": "authenticate", "access_token": auth.issue_token("fixture")}
            )
