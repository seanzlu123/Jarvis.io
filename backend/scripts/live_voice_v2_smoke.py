"""Low-cost live provider/protocol smoke checks; prints metadata only."""

import asyncio
import base64
import json
import os
from pathlib import Path
import sys
from time import perf_counter
from urllib.parse import urlencode

import httpx
from dotenv import load_dotenv
from fastapi.testclient import TestClient
import websockets

BACKEND_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND_DIR))
load_dotenv(BACKEND_DIR / ".env")

import main  # noqa: E402
from streaming_tts import synthesize_phrase_streaming  # noqa: E402


async def realtime_scribe_smoke() -> None:
    api_key = os.getenv("ELEVENLABS_API_KEY")
    if not api_key:
        print("scribe_realtime: skipped; ELEVENLABS_API_KEY missing")
        return
    response = httpx.post(
        "https://api.elevenlabs.io/v1/single-use-token/realtime_scribe",
        headers={"xi-api-key": api_key},
        timeout=10,
    )
    response.raise_for_status()
    token = response.json()["token"]
    query = urlencode(
        {
            "model_id": "scribe_v2_realtime",
            "token": token,
            "audio_format": "pcm_16000",
            "language_code": "eng",
            "commit_strategy": "manual",
        }
    )
    started = perf_counter()
    event_types: list[str] = []
    async with websockets.connect(
        f"wss://api.elevenlabs.io/v1/speech-to-text/realtime?{query}",
        open_timeout=10,
        close_timeout=5,
    ) as socket:
        first = json.loads(await asyncio.wait_for(socket.recv(), timeout=10))
        event_types.append(first.get("message_type", "unknown"))
        # The check validates manual-commit transport, not transcription quality.
        # Keep each PCM chunk at 100 ms, inside the documented 0.1–1 s range.
        silence_chunk = base64.b64encode(bytes(3_200)).decode("ascii")
        for _ in range(20):
            await socket.send(
                json.dumps(
                    {
                        "message_type": "input_audio_chunk",
                        "audio_base_64": silence_chunk,
                    }
                )
            )
        await socket.send(
            json.dumps(
                {
                    "message_type": "input_audio_chunk",
                    "audio_base_64": "",
                    "commit": True,
                }
            )
        )
        try:
            while len(event_types) < 5:
                event = json.loads(await asyncio.wait_for(socket.recv(), timeout=8))
                event_types.append(event.get("message_type", "unknown"))
                if event.get("message_type") == "committed_transcript":
                    break
        except TimeoutError:
            event_types.append("timeout_waiting_for_silence_commit")
    print(
        "scribe_realtime: connected=true manual_commit_sent=true "
        f"elapsed_ms={(perf_counter() - started) * 1000:.1f} events={event_types}"
    )


async def flash_tts_smoke() -> None:
    started = perf_counter()
    phrase = await synthesize_phrase_streaming("Four.", "nova")
    print(
        "tts_websocket: model=eleven_flash_v2_5 "
        f"first_byte_ms={phrase.first_byte_ms:.1f} "
        f"full_ms={(perf_counter() - started) * 1000:.1f} bytes={len(phrase.audio)}"
    )


def backend_websocket_smoke() -> None:
    started = perf_counter()
    event_types: list[str] = []
    first_delta_ms: float | None = None
    first_audio_ms: float | None = None
    audio_bytes = 0
    websocket_audio_bytes = 0
    valid_mp3_segments = 0
    client = TestClient(main.app)
    with client.websocket_connect("/voice/v2") as socket:
        socket.send_json({"type": "session.start", "persona_id": "nova"})
        ready = socket.receive_json()
        event_types.append(ready["type"])
        socket.send_json(
            {
                "type": "user_turn",
                "turn_id": 1,
                "generation_id": 1,
                "transcript": "What is two plus two? Answer in one sentence.",
                "history": [],
                "completion_class": "COMPLETE",
                "adaptive_threshold_ms": 480,
                "commit_reason": "adaptive_threshold",
            }
        )
        while True:
            event = socket.receive_json()
            event_types.append(event["type"])
            if event["type"] == "assistant.text.delta" and first_delta_ms is None:
                first_delta_ms = (perf_counter() - started) * 1_000
            if event["type"] == "assistant.audio_stream_ready":
                first_audio_ms = first_audio_ms or (perf_counter() - started) * 1_000
                inline_audio = base64.b64decode(event["audio_base64"], validate=True)
                if len(inline_audio) != event["audio_byte_length"]:
                    raise RuntimeError("inline_audio_length_mismatch")
                is_mp3 = inline_audio.startswith(b"ID3") or (
                    len(inline_audio) >= 2
                    and inline_audio[0] == 0xFF
                    and inline_audio[1] & 0xE0 == 0xE0
                )
                if not is_mp3:
                    raise RuntimeError("inline_audio_invalid_mp3")
                audio = client.get(event["audio_url"])
                audio.raise_for_status()
                if audio.content != inline_audio:
                    raise RuntimeError("audio_transport_mismatch")
                audio_bytes += len(audio.content)
                websocket_audio_bytes += len(inline_audio)
                valid_mp3_segments += 1
            if event["type"] in ("assistant.done", "error"):
                break
        socket.send_json({"type": "session.stop"})
    first_delta_label = "none" if first_delta_ms is None else f"{first_delta_ms:.1f}"
    first_audio_label = "none" if first_audio_ms is None else f"{first_audio_ms:.1f}"
    print(
        "backend_voice_v2: "
        f"terminal_event={event_types[-1]} first_delta_ms={first_delta_label} "
        f"first_audio_ready_ms={first_audio_label} full_ms={(perf_counter() - started) * 1000:.1f} "
        f"http_audio_bytes={audio_bytes} websocket_audio_bytes={websocket_audio_bytes} "
        f"valid_mp3_segments={valid_mp3_segments} event_count={len(event_types)}"
    )


async def main_smoke() -> None:
    await realtime_scribe_smoke()
    await flash_tts_smoke()
    await asyncio.to_thread(backend_websocket_smoke)


if __name__ == "__main__":
    asyncio.run(main_smoke())
