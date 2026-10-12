import asyncio
import base64
import json
import logging

import streaming_tts


class FakeSocket:
    def __init__(self):
        self.sent: list[dict] = []

    async def send(self, raw: str):
        self.sent.append(json.loads(raw))

    def __aiter__(self):
        async def messages():
            yield json.dumps({
                "audio": base64.b64encode(b"ID3mock-mp3").decode("ascii"),
                "isFinal": False,
            })
            yield json.dumps({"isFinal": True})

        return messages()


class FakeConnection:
    def __init__(self, socket: FakeSocket):
        self.socket = socket

    async def __aenter__(self):
        return self.socket

    async def __aexit__(self, *_args):
        return None


def test_streaming_tts_uses_flash_websocket_and_flushes_phrase(monkeypatch, caplog):
    monkeypatch.setenv("ELEVENLABS_API_KEY", "private-key")
    monkeypatch.setenv("JARVIS_V2_AUDIO_DIAGNOSTICS", "true")
    monkeypatch.delenv("ELEVENLABS_V2_TTS_MODEL", raising=False)
    caplog.set_level(logging.INFO, logger="jarvis.voice_v2.audio")
    socket = FakeSocket()
    captured_uri = ""

    def connect(uri, **_kwargs):
        nonlocal captured_uri
        captured_uri = uri
        return FakeConnection(socket)

    monkeypatch.setattr(streaming_tts.websockets, "connect", connect)
    result = asyncio.run(streaming_tts.synthesize_phrase_streaming("Hello there.", "nova"))

    assert "model_id=eleven_flash_v2_5" in captured_uri
    assert result.audio == b"ID3mock-mp3"
    assert result.first_byte_ms >= 0
    assert socket.sent[0]["xi_api_key"] == "private-key"
    assert socket.sent[1] == {"text": "Hello there.", "flush": True}
    assert socket.sent[2] == {"text": ""}
    messages = [record.getMessage() for record in caplog.records]
    assert any("stage=tts_first_byte_received" in message for message in messages)
    assert any("stage=tts_phrase_completed" in message for message in messages)
