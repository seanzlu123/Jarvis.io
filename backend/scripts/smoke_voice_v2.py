"""Low-cost FILE-BASED / SYNTHETIC Voice V2 provider smoke test.

Generates a non-sensitive 16 kHz PCM speech fixture with ElevenLabs, streams it
to Scribe using a single-use token and manual commit, then streams the committed
text through Luna and Flash TTS. Printed output is metadata only.
"""

import asyncio
import base64
import json
from pathlib import Path
import sys
from time import perf_counter
from urllib.parse import urlencode

import httpx
import websockets
from dotenv import load_dotenv

BACKEND_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND_DIR))
load_dotenv(BACKEND_DIR / ".env")

from llm import stream_openai_reply, v2_model  # noqa: E402
from streaming_tts import synthesize_phrase_streaming  # noqa: E402
from voice_personas import voice_id_for_persona  # noqa: E402

FIXTURE_TEXT = "What is two plus two? Answer in one sentence."


async def create_pcm_fixture() -> tuple[bytes, float]:
    import os

    api_key = os.getenv("ELEVENLABS_API_KEY")
    if not api_key:
        raise RuntimeError("elevenlabs_not_configured")
    query = urlencode({
        "model_id": "eleven_flash_v2_5",
        "output_format": "pcm_16000",
    })
    uri = (
        "wss://api.elevenlabs.io/v1/text-to-speech/"
        f"{voice_id_for_persona('nova')}/stream-input?{query}"
    )
    audio = bytearray()
    started = perf_counter()
    first_byte_ms = 0.0
    async with websockets.connect(uri, open_timeout=10, close_timeout=5) as socket:
        await socket.send(json.dumps({
            "text": " ",
            "xi_api_key": api_key,
            "generation_config": {"chunk_length_schedule": [50, 120, 160, 290]},
        }))
        await socket.send(json.dumps({"text": FIXTURE_TEXT, "flush": True}))
        await socket.send(json.dumps({"text": ""}))
        async for raw in socket:
            event = json.loads(raw)
            encoded = event.get("audio")
            if encoded:
                if not audio:
                    first_byte_ms = (perf_counter() - started) * 1_000
                audio.extend(base64.b64decode(encoded, validate=True))
            if event.get("isFinal"):
                break
    if not audio:
        raise RuntimeError("fixture_tts_empty")
    return bytes(audio), first_byte_ms


async def mint_scribe_token() -> str:
    import os

    api_key = os.getenv("ELEVENLABS_API_KEY")
    if not api_key:
        raise RuntimeError("elevenlabs_not_configured")
    async with httpx.AsyncClient(timeout=10) as client:
        response = await client.post(
            "https://api.elevenlabs.io/v1/single-use-token/realtime_scribe",
            headers={"xi-api-key": api_key},
        )
    response.raise_for_status()
    token = response.json().get("token")
    if not isinstance(token, str) or not token:
        raise RuntimeError("scribe_token_invalid")
    return token


async def transcribe_pcm(pcm: bytes, token: str) -> tuple[str, dict[str, float | None]]:
    query = urlencode({
        "model_id": "scribe_v2_realtime",
        "token": token,
        "audio_format": "pcm_16000",
        "language_code": "eng",
        "commit_strategy": "manual",
    })
    uri = f"wss://api.elevenlabs.io/v1/speech-to-text/realtime?{query}"
    first_sent_at: float | None = None
    first_partial_ms: float | None = None
    commit_sent_at: float | None = None
    committed_ms: float | None = None
    transcript = ""
    async with websockets.connect(uri, open_timeout=10, close_timeout=5) as socket:
        while True:
            event = json.loads(await asyncio.wait_for(socket.recv(), timeout=10))
            if event.get("message_type") == "session_started":
                break
        for offset in range(0, len(pcm), 3_200):
            chunk = pcm[offset : offset + 3_200]
            if first_sent_at is None:
                first_sent_at = perf_counter()
            await socket.send(json.dumps({
                "message_type": "input_audio_chunk",
                "audio_base_64": base64.b64encode(chunk).decode("ascii"),
            }))
            await asyncio.sleep(0.1)
            while True:
                try:
                    raw = await asyncio.wait_for(socket.recv(), timeout=0.001)
                except TimeoutError:
                    break
                event = json.loads(raw)
                if event.get("message_type") == "partial_transcript" and first_partial_ms is None:
                    first_partial_ms = (perf_counter() - first_sent_at) * 1_000
        commit_sent_at = perf_counter()
        await socket.send(json.dumps({
            "message_type": "input_audio_chunk",
            "audio_base_64": "",
            "commit": True,
        }))
        while True:
            event = json.loads(await asyncio.wait_for(socket.recv(), timeout=15))
            message_type = event.get("message_type")
            if message_type == "partial_transcript" and first_partial_ms is None and first_sent_at:
                first_partial_ms = (perf_counter() - first_sent_at) * 1_000
            if message_type == "committed_transcript":
                transcript = str(event.get("text", "")).strip()
                committed_ms = (perf_counter() - commit_sent_at) * 1_000
                break
    if not transcript:
        raise RuntimeError("scribe_committed_empty")
    return transcript, {
        "stt_first_partial_latency_ms": round(first_partial_ms, 1) if first_partial_ms else None,
        "stt_commit_finalize_ms": round(committed_ms, 1) if committed_ms else None,
    }


async def main() -> None:
    started = perf_counter()
    pcm, fixture_tts_first_byte_ms = await create_pcm_fixture()
    token = await mint_scribe_token()
    transcript, stt_metrics = await transcribe_pcm(pcm, token)

    llm_started = perf_counter()
    llm_first_delta_ms: float | None = None
    response = ""
    async for delta in stream_openai_reply(
        [{"role": "user", "content": transcript}],
        "voice",
        model=v2_model(),
    ):
        if llm_first_delta_ms is None:
            llm_first_delta_ms = (perf_counter() - llm_started) * 1_000
        response += delta
    llm_total_ms = (perf_counter() - llm_started) * 1_000
    spoken = await synthesize_phrase_streaming(response, "nova")
    result = {
        "label": "FILE-BASED / SYNTHETIC",
        "fixture_pcm_bytes": len(pcm),
        "fixture_tts_first_byte_ms": round(fixture_tts_first_byte_ms, 1),
        **stt_metrics,
        "committed_transcript_chars": len(transcript),
        "llm_model": v2_model(),
        "llm_first_delta_ms": round(llm_first_delta_ms or 0, 1),
        "llm_total_ms": round(llm_total_ms, 1),
        "response_chars": len(response),
        "tts_model": "eleven_flash_v2_5",
        "tts_first_byte_ms": round(spoken.first_byte_ms, 1),
        "tts_audio_bytes": len(spoken.audio),
        "protocol_total_ms": round((perf_counter() - started) * 1_000, 1),
        "physical_microphone_or_playback": False,
    }
    print(json.dumps(result, sort_keys=True))


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except Exception as error:
        print(json.dumps({
            "label": "FILE-BASED / SYNTHETIC",
            "status": "failed",
            "error_category": type(error).__name__,
        }))
        raise SystemExit(1)
