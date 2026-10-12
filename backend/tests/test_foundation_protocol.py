import asyncio
from unittest.mock import AsyncMock
from test_support import AuthenticatedTestClient
import main
import voice_v3
from streaming_tts import StreamedPhrase, StreamingTTSError


def turn(**changes):
    return {
        "type": "user_turn",
        "session_epoch": 1,
        "utterance_id": 1,
        "commit_sequence": 1,
        "generation_id": 1,
        "transcript": "fixture",
        "history": [],
        "mode": "voice",
        "speak": True,
        **changes,
    }


def test_new_protocol_has_no_process_local_audio_dependency(monkeypatch):
    async def model(*args):
        yield "A clear spoken fixture."

    monkeypatch.setattr(voice_v3, "assistant_text", model)
    monkeypatch.setattr(
        voice_v3,
        "synthesize_phrase_streaming",
        AsyncMock(return_value=StreamedPhrase(b"ID3fixture", 1)),
    )
    with AuthenticatedTestClient(main.app).websocket_connect("/voice/v3") as socket:
        socket.send_json(
            {"type": "session.start", "persona_id": "nova", "output": "completed_mp3"}
        )
        assert socket.receive_json()["protocol_version"] == 3
        socket.send_json(turn())
        events = []
        while not events or events[-1]["type"] != "done":
            events.append(socket.receive_json())
        audio = next(e for e in events if e["type"] == "audio")
        assert "audio_url" not in audio
        assert audio["encoding"] == "mp3"
        assert any(
            e["type"] == "progress" and e["stage"] == "model_first_delta"
            for e in events
        )


def test_tts_failure_cancels_stalled_model_promptly(monkeypatch):
    cancelled = asyncio.Event()

    async def model(*args):
        try:
            yield "A complete phrase for synthesis."
            await asyncio.Event().wait()
        finally:
            cancelled.set()

    async def failed(*args):
        raise StreamingTTSError("fixture failure")

    monkeypatch.setattr(voice_v3, "assistant_text", model)
    monkeypatch.setattr(voice_v3, "synthesize_phrase_streaming", failed)

    async def exercise():
        events = []

        async def send(event):
            events.append(event)

        await asyncio.wait_for(
            voice_v3.generate(
                voice_v3.Turn.model_validate(turn()),
                "nova",
                "completed_mp3",
                send,
                asyncio.Queue(),
            ),
            0.5,
        )
        assert cancelled.is_set()
        assert sum(e["type"] == "error" for e in events) == 1
        assert not any(e["type"] == "done" for e in events)

    asyncio.run(exercise())


def test_pcm_is_forwarded_before_model_eof(monkeypatch):
    release = asyncio.Event()

    async def model(*args):
        yield "A complete phrase for synthesis."
        await release.wait()
        yield " The rest."

    async def pcm(phrases, persona, on_ready):
        await on_ready()
        assert await phrases.get()
        yield bytes(1920)
        release.set()
        while await phrases.get() is not None:
            pass

    monkeypatch.setattr(voice_v3, "assistant_text", model)
    monkeypatch.setattr(voice_v3, "progressive_pcm", pcm)

    async def exercise():
        events = []

        async def send(event):
            events.append(event)

        await asyncio.wait_for(
            voice_v3.generate(
                voice_v3.Turn.model_validate(turn()),
                "nova",
                "pcm_24000",
                send,
                asyncio.Queue(),
            ),
            1,
        )
        kinds = [e["type"] for e in events]
        assert kinds.index("audio") < kinds.index("text.done")
        assert events[-1]["type"] == "done"

    asyncio.run(exercise())


def test_malformed_or_stale_turn_never_starts_generation(monkeypatch):
    provider = AsyncMock()
    monkeypatch.setattr(voice_v3, "generate", provider)
    with AuthenticatedTestClient(main.app).websocket_connect("/voice/v3") as socket:
        socket.send_json({"type": "session.start", "persona_id": "nova"})
        socket.receive_json()
        socket.send_json(turn(extra="invalid"))
        assert socket.receive_json()["type"] == "protocol.error"
        provider.assert_not_called()


def test_missing_provider_configuration_never_claims_ready(monkeypatch):
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    with AuthenticatedTestClient(main.app).websocket_connect("/voice/v3") as socket:
        socket.send_json({"type": "session.start", "persona_id": "nova"})
        assert socket.receive_json() == {
            "type": "session.error",
            "code": "provider_configuration_missing",
        }


def test_strict_identity_rejects_bool_and_string_without_provider_work(monkeypatch):
    provider = AsyncMock()
    monkeypatch.setattr(voice_v3, "generate", provider)
    with AuthenticatedTestClient(main.app).websocket_connect("/voice/v3") as socket:
        socket.send_json({"type": "session.start", "persona_id": "nova"})
        socket.receive_json()
        for value in [True, "1", 0, 9007199254740992]:
            socket.send_json(turn(generation_id=value))
            assert socket.receive_json()["type"] == "protocol.error"
        provider.assert_not_called()


def test_control_identities_reject_bool_and_string_without_provider_work(monkeypatch):
    provider = AsyncMock()
    monkeypatch.setattr(voice_v3, "generate", provider)
    with AuthenticatedTestClient(main.app).websocket_connect("/voice/v3") as socket:
        socket.send_json({"type": "session.start", "persona_id": "nova"})
        socket.receive_json()
        for value in [True, "1", 0, 9007199254740992]:
            for event in [{"type": "cancel", "generation_id": value},
                          {"type": "audio.ack", "generation_id": value, "audio_sequence": 1}]:
                socket.send_json(event)
                assert socket.receive_json()["type"] == "protocol.error"
        provider.assert_not_called()


def test_pcm_backpressure_blocks_more_than_one_and_a_half_seconds(monkeypatch):
    async def model(*args):
        yield "A complete phrase."

    async def pcm(phrases, persona, on_ready):
        await on_ready()
        await phrases.get()
        for _ in range(40):
            yield bytes(1920)

    monkeypatch.setattr(voice_v3, "assistant_text", model)
    monkeypatch.setattr(voice_v3, "progressive_pcm", pcm)

    async def exercise():
        events = []
        acks = asyncio.Queue()
        blocked = asyncio.Event()

        async def send(event):
            events.append(event)
            if event["type"] == "audio" and event["audio_sequence"] == 37:
                blocked.set()

        task = asyncio.create_task(
            voice_v3.generate(
                voice_v3.Turn.model_validate(turn()), "nova", "pcm_24000", send, acks
            )
        )
        await asyncio.wait_for(blocked.wait(), 1)
        await asyncio.sleep(0.02)
        assert len([e for e in events if e["type"] == "audio"]) == 37
        for sequence in range(1, 41):
            acks.put_nowait(sequence)
        await asyncio.wait_for(task, 1)
        assert events[-1]["type"] == "done"

    asyncio.run(exercise())
