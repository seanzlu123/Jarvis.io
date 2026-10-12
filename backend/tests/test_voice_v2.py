import asyncio
import base64
import logging
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from test_support import AuthenticatedTestClient as TestClient
from pydantic import ValidationError

import llm
import main
import voice_v2
from response_policy import CONCISE_VOICE_INSTRUCTIONS
from streaming_tts import StreamedPhrase, StreamingTTSError


def test_v2_model_defaults_to_gpt_6_and_is_server_allowlisted(monkeypatch):
    monkeypatch.delenv("JARVIS_V2_OPENAI_MODEL", raising=False)
    assert llm.v2_model() == "gpt-6-luna"
    monkeypatch.setenv("JARVIS_V2_OPENAI_MODEL", "frontend-supplied-model")
    with pytest.raises(llm.LLMConfigurationError):
        llm.v2_model()


def test_openai_responses_stream_yields_only_text_deltas(monkeypatch):
    class FakeStream:
        def __init__(self):
            self.events = iter([
                SimpleNamespace(type="response.created"),
                SimpleNamespace(type="response.output_text.delta", delta="Four"),
                SimpleNamespace(type="response.output_text.delta", delta="."),
                SimpleNamespace(type="response.completed"),
            ])
            self.closed = False

        def __aiter__(self):
            return self

        async def __anext__(self):
            try:
                return next(self.events)
            except StopIteration:
                raise StopAsyncIteration

        async def close(self):
            self.closed = True

    stream = FakeStream()
    create = AsyncMock(return_value=stream)
    monkeypatch.setattr(
        llm,
        "_async_openai_client",
        SimpleNamespace(responses=SimpleNamespace(create=create)),
    )

    async def collect():
        return [delta async for delta in llm.stream_openai_reply(
            [{"role": "user", "content": "What is two plus two?"}],
            model="gpt-6-luna",
        )]

    assert asyncio.run(collect()) == ["Four", "."]
    create.assert_awaited_once_with(
        model="gpt-6-luna",
        input=[{"role": "user", "content": "What is two plus two?"}],
        store=False,
        stream=True,
        reasoning={"effort": "none"},
        instructions=CONCISE_VOICE_INSTRUCTIONS,
    )
    assert stream.closed is True


def test_openai_responses_stream_rejects_failed_terminal_events(monkeypatch):
    class FailedStream:
        def __init__(self):
            self.events = iter([SimpleNamespace(type="response.failed")])
            self.closed = False

        def __aiter__(self):
            return self

        async def __anext__(self):
            try:
                return next(self.events)
            except StopIteration:
                raise StopAsyncIteration

        async def close(self):
            self.closed = True

    stream = FailedStream()
    monkeypatch.setattr(
        llm,
        "_async_openai_client",
        SimpleNamespace(
            responses=SimpleNamespace(create=AsyncMock(return_value=stream))
        ),
    )

    async def collect():
        return [delta async for delta in llm.stream_openai_reply(
            [{"role": "user", "content": "Hello"}],
            model="gpt-6-luna",
        )]

    with pytest.raises(llm.LLMProviderError):
        asyncio.run(collect())
    assert stream.closed is True


def test_protocol_rejects_unknown_fields_personas_and_frontend_models():
    with pytest.raises(ValidationError):
        voice_v2.client_event_adapter.validate_python({
            "type": "session.start",
            "persona_id": "caller-controlled-id",
        })
    with pytest.raises(ValidationError):
        voice_v2.client_event_adapter.validate_python({
            "type": "session.start",
            "persona_id": "nova",
            "model": "caller-controlled-model",
        })


def test_scribe_token_route_returns_only_short_lived_token(monkeypatch):
    class FakeResponse:
        def raise_for_status(self):
            return None

        def json(self):
            return {"token": "single-use-token"}

    fake_client = AsyncMock()
    fake_client.post.return_value = FakeResponse()
    fake_context = AsyncMock()
    fake_context.__aenter__.return_value = fake_client
    fake_context.__aexit__.return_value = None
    monkeypatch.setenv("ELEVENLABS_API_KEY", "private-provider-key")
    monkeypatch.setattr(voice_v2.httpx, "AsyncClient", lambda **_kwargs: fake_context)

    response = TestClient(main.app).post("/voice/v2/scribe-token")
    assert response.status_code == 200
    assert response.json() == {"token": "single-use-token", "expires_in_seconds": 900}
    assert response.headers["cache-control"] == "no-store"
    assert "private-provider-key" not in response.text


def test_v2_websocket_streams_text_completed_audio_segments_and_metrics(monkeypatch):
    async def fake_reply(*_args, **_kwargs):
        yield "The answer is four."

    synthesize = AsyncMock(
        return_value=StreamedPhrase(b"ID3-test-audio", first_byte_ms=12.5)
    )
    monkeypatch.setattr(voice_v2, "stream_openai_reply", fake_reply)
    monkeypatch.setattr(voice_v2, "synthesize_phrase_streaming", synthesize)

    client = TestClient(main.app)
    with client.websocket_connect("/voice/v2") as socket:
        socket.send_json({"type": "session.start", "persona_id": "nova"})
        ready = socket.receive_json()
        assert ready["type"] == "session.ready"
        assert ready["playback_strategy"] == "completed_phrase_segments"
        assert "llm_model" not in ready
        assert "tts_model" not in ready
        socket.send_json({
            "type": "user_turn",
            "turn_id": 1,
            "generation_id": 1,
            "transcript": "What is two plus two?",
            "history": [],
            "completion_class": "COMPLETE",
            "adaptive_threshold_ms": 480,
            "commit_reason": "adaptive_threshold",
        })
        events = []
        for _ in range(10):
            event = socket.receive_json()
            events.append(event)
            if event["type"] == "assistant.done":
                break
        event_types = [event["type"] for event in events]
        assert event_types[0] == "assistant.generation_started"
        assert "assistant.text.delta" in event_types
        assert "assistant.text.done" in event_types
        assert "assistant.audio_stream_ready" in event_types
        assert event_types[-1] == "assistant.done"

        audio_event = next(
            event for event in events if event["type"] == "assistant.audio_stream_ready"
        )
        assert base64.b64decode(audio_event["audio_base64"]) == b"ID3-test-audio"
        assert audio_event["audio_byte_length"] == len(b"ID3-test-audio")
        audio = client.get(audio_event["audio_url"])
        assert audio.status_code == 200
        assert audio.content == b"ID3-test-audio"
        done = events[-1]
        assert done["metrics"]["tts_first_byte_ms"] == 12.5
        assert done["metrics"]["tts_provider_first_byte_ms"] == 12.5
        assert done["turn_metadata"] == {
            "completion_class": "COMPLETE",
            "adaptive_threshold_ms": 480,
            "commit_reason": "adaptive_threshold",
        }
        socket.send_json({"type": "session.stop"})


def test_short_response_is_synthesized_and_audio_ready_precedes_done(monkeypatch):
    async def fake_reply(*_args, **_kwargs):
        yield "I hear you loud and clear."

    synthesize = AsyncMock(
        return_value=StreamedPhrase(b"ID3-short-response", first_byte_ms=8.0)
    )
    monkeypatch.setattr(voice_v2, "stream_openai_reply", fake_reply)
    monkeypatch.setattr(voice_v2, "synthesize_phrase_streaming", synthesize)

    with TestClient(main.app).websocket_connect("/voice/v2") as socket:
        socket.send_json({"type": "session.start", "persona_id": "nova"})
        socket.receive_json()
        socket.send_json({
            "type": "user_turn",
            "turn_id": 1,
            "generation_id": 1,
            "transcript": "Check check check",
            "history": [],
            "completion_class": "COMPLETE",
            "adaptive_threshold_ms": 480,
            "commit_reason": "adaptive_threshold",
        })
        events = []
        while not events or events[-1]["type"] != "assistant.done":
            events.append(socket.receive_json())

    event_types = [event["type"] for event in events]
    assert event_types.index("assistant.audio_stream_ready") < event_types.index("assistant.done")
    synthesize.assert_awaited_once_with("I hear you loud and clear.", "nova")


def test_tts_failure_after_text_is_sent_as_safe_protocol_error(monkeypatch):
    async def fake_reply(*_args, **_kwargs):
        yield "I hear you loud and clear."

    async def failed_synthesis(*_args, **_kwargs):
        raise StreamingTTSError("provider detail that must not escape")

    monkeypatch.setattr(voice_v2, "stream_openai_reply", fake_reply)
    monkeypatch.setattr(voice_v2, "synthesize_phrase_streaming", failed_synthesis)

    with TestClient(main.app).websocket_connect("/voice/v2") as socket:
        socket.send_json({"type": "session.start", "persona_id": "nova"})
        socket.receive_json()
        socket.send_json({
            "type": "user_turn",
            "turn_id": 1,
            "generation_id": 1,
            "transcript": "Check check check",
            "history": [],
            "completion_class": "COMPLETE",
            "adaptive_threshold_ms": 480,
            "commit_reason": "adaptive_threshold",
        })
        events = []
        while not events or events[-1]["type"] != "error":
            events.append(socket.receive_json())

    error = events[-1]
    assert "assistant.text.delta" in [event["type"] for event in events]
    assert error == {
        "type": "error",
        "code": "voice_provider_failed",
        "message": "Jarvis could not complete this voice turn.",
        "recoverable": True,
        "failure_stage": "tts_provider",
        "turn_id": 1,
        "generation_id": 1,
    }
    assert "provider detail" not in str(error)


def test_audio_get_diagnostics_cover_success_and_404(monkeypatch, caplog):
    monkeypatch.setenv("JARVIS_V2_AUDIO_DIAGNOSTICS", "true")
    caplog.set_level(logging.INFO, logger="jarvis.voice_v2.audio")
    session = voice_v2.VoiceSession("diagnostic-session", "nova", principal="test-principal")
    session.segments[(1, 1)] = b"ID3-diagnostic"
    voice_v2._sessions[session.session_id] = session
    try:
        client = TestClient(main.app)
        assert client.get("/voice/v2/audio/diagnostic-session/1/1").status_code == 200
        assert client.get("/voice/v2/audio/diagnostic-session/1/2").status_code == 404
    finally:
        voice_v2._sessions.pop(session.session_id, None)

    messages = [record.getMessage() for record in caplog.records]
    assert any("stage=audio_get_requested" in message for message in messages)
    assert any("stage=audio_get_success" in message for message in messages)
    assert any("stage=audio_get_404" in message for message in messages)


def test_cancel_invalidates_generation_and_deletes_queued_audio(monkeypatch):
    gate = asyncio.Event()

    async def slow_reply(*_args, **_kwargs):
        yield "A phrase long enough to start synthesis."
        await gate.wait()

    async def slow_synthesize(*_args, **_kwargs):
        await asyncio.sleep(60)
        return StreamedPhrase(b"ID3-stale", first_byte_ms=1.0)
    monkeypatch.setattr(voice_v2, "stream_openai_reply", slow_reply)
    monkeypatch.setattr(voice_v2, "synthesize_phrase_streaming", slow_synthesize)
    client = TestClient(main.app)
    with client.websocket_connect("/voice/v2") as socket:
        socket.send_json({"type": "session.start", "persona_id": "nova"})
        socket.receive_json()
        socket.send_json({
            "type": "user_turn",
            "turn_id": 1,
            "generation_id": 1,
            "transcript": "Continue",
            "history": [],
            "completion_class": "NEUTRAL",
            "adaptive_threshold_ms": 900,
            "commit_reason": "adaptive_threshold",
        })
        assert socket.receive_json()["type"] == "assistant.generation_started"
        assert socket.receive_json()["type"] == "assistant.text.delta"
        socket.send_json({
            "type": "cancel_turn",
            "turn_id": 1,
            "generation_id": 1,
            "reason": "late_continuation",
        })
        cancelled = socket.receive_json()
        assert cancelled == {
            "type": "turn.cancelled",
            "turn_id": 1,
            "generation_id": 1,
            "reason": "late_continuation",
        }
