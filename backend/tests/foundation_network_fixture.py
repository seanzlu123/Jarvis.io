"""Loopback-only integration fixture. Never run as a production server.

The actual app, auth, assistant service and V3 router execute. Only external
provider calls and the provider-side Scribe socket are replaced. No .env loads.
Ephemeral enrollment proof is sent only to the test parent's private stdout pipe.
"""
import asyncio
import base64
import json
import os
import secrets
import socket
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
os.environ.update({
    "PYTHON_DOTENV_DISABLED": "1",
    "JARVIS_AUTH_SIGNING_KEY": secrets.token_urlsafe(48),
    "OPENAI_API_KEY": "non-secret-fixture",
    "ELEVENLABS_API_KEY": "non-secret-fixture",
    "LLM_V2_MODEL": "gpt-4o-mini",
})
import uvicorn
from fastapi import WebSocket, WebSocketDisconnect
import main
import auth
import assistant_service
import voice_v2
import voice_v3
from streaming_tts import StreamedPhrase, StreamingTTSError

state = {"model_calls": 0, "tts_calls": 0, "cancelled_models": 0, "history": []}


async def model(messages, mode):
    state["model_calls"] += 1
    state["history"] = messages
    try:
        yield "Retained fixture reply."
        if messages[-1]["content"] == "stall fixture":
            await asyncio.Event().wait()
    finally:
        if messages[-1]["content"] == "stall fixture":
            state["cancelled_models"] += 1


async def tts(phrase, persona):
    state["tts_calls"] += 1
    if state.pop("fail_tts_once", False):
        raise StreamingTTSError("non-sensitive fixture failure")
    # Existing synthetic product preview, not a microphone recording.
    audio = Path(__file__).resolve().parents[2] / "assets/voice-previews/nova.mp3"
    return StreamedPhrase(audio.read_bytes(), 1)


class TokenClient:
    def __init__(self, **kwargs):
        pass

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        pass

    async def post(self, url, **kwargs):
        assert url == "https://api.elevenlabs.io/v1/single-use-token/realtime_scribe"
        class Result:
            def raise_for_status(self):
                pass

            def json(self):
                return {"token": "non-secret-provider-fixture"}
        return Result()


assistant_service.stream_openai_reply = model
voice_v3.synthesize_phrase_streaming = tts
voice_v2.httpx.AsyncClient = TokenClient


@main.app.get("/fixture/stats")
async def stats():
    return state


@main.app.post("/fixture/control")
async def control(body: dict):
    state.update(body)
    return {"ok": True}


@main.app.websocket("/fixture/scribe")
async def scribe(websocket: WebSocket):
    await websocket.accept()
    await websocket.send_json({"message_type": "session_started", "config": {
        "commit_strategy": "vad", "sample_rate": 16000}})
    try:
        while True:
            event = await websocket.receive_json()
            assert event["message_type"] == "input_audio_chunk"
            assert event["sample_rate"] == 16000
            assert base64.b64decode(event["audio_base_64"])
            text = state.pop("recognize_text", None)
            if text:
                await websocket.send_json({"message_type": "partial_transcript", "text": text})
                await websocket.send_json({"message_type": "committed_transcript", "text": text})
                # Deliberately keep a provisional final in flight across UI events.
                await asyncio.sleep(0.04)
                await websocket.send_json({"message_type": "committed_transcript_with_timestamps",
                    "text": text, "words": [{"type": "word", "text": word,
                        "start": i * 0.02, "end": (i + 1) * 0.02}
                        for i, word in enumerate(text.split())]})
            else:
                await websocket.send_json({"message_type": "partial_transcript", "text": ""})
    except WebSocketDisconnect:
        pass


if __name__ == "__main__":
    listener = socket.socket()
    listener.bind(("127.0.0.1", 0))
    listener.listen(128)
    print(json.dumps({"base": "http://127.0.0.1:" + str(listener.getsockname()[1]),
        "proof": auth.issue_token("network-fixture", "jarvis-enrollment", 600)}), flush=True)
    uvicorn.Server(uvicorn.Config(main.app, log_level="error", access_log=False)).run(sockets=[listener])
