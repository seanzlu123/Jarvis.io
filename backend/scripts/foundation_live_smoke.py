"""Small, capped non-sensitive provider check. Never prints content or credentials.

Uses existing provider configuration; no AWS calls or new paid resources.
Results separate provider/protocol timing from native/acoustic latency.
"""

import asyncio
import base64
import json
import os
import re
import sys
from pathlib import Path
from time import perf_counter
from urllib.parse import urlencode
import audioop
import httpx
import websockets
from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "backend"))
load_dotenv(ROOT / "backend/.env")
from progressive_tts import progressive_pcm
from llm import stream_openai_reply
from voice_v3 import generate, Turn


def now_ms(start):
    return round((perf_counter() - start) * 1000, 1)


async def fixture_pcm():
    queue = asyncio.Queue(maxsize=8)
    await queue.put("One, two, three, four, five, six, seven, eight, nine, ten.")
    await queue.put(None)
    start = perf_counter()
    first = None
    chunks = []
    async with asyncio.timeout(15):
        async for chunk in progressive_pcm(queue, "nova"):
            if first is None:
                first = now_ms(start)
            chunks.append(chunk)
    pcm24 = b"".join(chunks)
    pcm16, _ = audioop.ratecv(pcm24, 2, 1, 24000, 16000, None)
    return pcm16, {
        "case": "fixture_tts_pcm",
        "first_chunk_ms": first,
        "complete_ms": now_ms(start),
        "audio_bytes": len(pcm24),
    }


async def recognition(pcm, name, scale):
    if scale != 1:
        pcm = audioop.mul(pcm, 2, scale)
    async with httpx.AsyncClient(timeout=8) as client:
        response = await client.post(
            "https://api.elevenlabs.io/v1/single-use-token/realtime_scribe",
            headers={"xi-api-key": os.environ["ELEVENLABS_API_KEY"]},
        )
        response.raise_for_status()
        token = response.json()["token"]
    query = urlencode(
        {
            "model_id": "scribe_v2_realtime",
            "token": token,
            "audio_format": "pcm_16000",
            "language_code": "eng",
            "commit_strategy": "vad",
            "vad_silence_threshold_secs": 0.5,
            "vad_threshold": 0.4,
            "min_speech_duration_ms": 100,
            "min_silence_duration_ms": 100,
            "include_timestamps": "true",
            "keepalive_interval_ms": 1000,
        }
    )
    events = []
    finals = []
    first_partial = None
    start = perf_counter()
    last_input_speech = None
    nonempty_after_final = 0
    async with websockets.connect(
        "wss://api.elevenlabs.io/v1/speech-to-text/realtime?" + query,
        open_timeout=5,
        close_timeout=1,
        max_size=65536,
    ) as socket:
        ready = json.loads(await asyncio.wait_for(socket.recv(), 5))
        assert ready["message_type"] == "session_started"

        async def send():
            nonlocal last_input_speech
            audio = (
                bytes(6400) + pcm + bytes(96000)
            )  # 200 ms lead-in and 3 s trailing silence
            for offset in range(0, len(audio), 3200):
                await socket.send(
                    json.dumps(
                        {
                            "message_type": "input_audio_chunk",
                            "audio_base_64": base64.b64encode(
                                audio[offset : offset + 3200]
                            ).decode(),
                            "sample_rate": 16000,
                            "commit": False,
                        }
                    )
                )
                if offset < len(pcm) + 6400:
                    last_input_speech = now_ms(start)
                await asyncio.sleep(0.1)

        sender = asyncio.create_task(send())
        try:
            while not sender.done():
                try:
                    raw = await asyncio.wait_for(socket.recv(), 0.25)
                except TimeoutError:
                    continue
                e = json.loads(raw)
                kind = e.get("message_type", "unknown")
                events.append(kind)
                if (
                    kind == "partial_transcript"
                    and e.get("text")
                    and first_partial is None
                ):
                    first_partial = now_ms(start)
                if kind == "partial_transcript" and e.get("text") and finals:
                    nonempty_after_final += 1
                if kind == "committed_transcript_with_timestamps":
                    finals.append((e, now_ms(start)))
                if e.get("error"):
                    raise RuntimeError("recognizer_provider_error")
            await sender
            # Allow delayed timestamp companion without manufacturing a manual endpoint.
            deadline = perf_counter() + 2
            while perf_counter() < deadline:
                try:
                    e = json.loads(await asyncio.wait_for(socket.recv(), 0.25))
                except TimeoutError:
                    continue
                events.append(e.get("message_type", "unknown"))
                if e.get("message_type") == "committed_transcript_with_timestamps":
                    finals.append((e, now_ms(start)))
        finally:
            sender.cancel()
            await asyncio.gather(sender, return_exceptions=True)
    dictionary = {
        word: i
        for i, word in enumerate(
            [
                "one",
                "two",
                "three",
                "four",
                "five",
                "six",
                "seven",
                "eight",
                "nine",
                "ten",
            ],
            1,
        )
    }
    recognized = [
        dictionary.get(word, int(word) if word.isdigit() else -1)
        for e, _ in finals
        for word in re.findall(r"[a-z]+|\d+", e["text"].lower())
    ]
    normalized = "".join(e["text"].lower() for e, _ in finals)
    for word, digit in dictionary.items():
        normalized = re.sub(r"\b" + word + r"\b", str(digit), normalized)
    canonical = re.sub(r"[^0-9]", "", normalized)
    return {
        "case": name,
        "audio_scale": scale,
        "first_partial_ms": first_partial,
        "timestamped_finals": len(finals),
        "strict_token_match": recognized == list(range(1, 11)),
        "canonical_counting_match": canonical == "12345678910",
        "recognized_token_count": len(recognized),
        "post_final_nonempty_partials": nonempty_after_final,
        "last_input_chunk_ms": last_input_speech,
        "first_final_ms": finals[0][1] if finals else None,
        "total_ms": now_ms(start),
        "events": events[:40],
    }


async def server_turn(output):
    start = perf_counter()
    first_text = None
    first_audio = None
    terminal = None
    chunks = 0
    progress = []
    acks = asyncio.Queue(maxsize=64)
    turn = Turn(
        type="user_turn",
        session_epoch=1,
        utterance_id=1,
        commit_sequence=1,
        generation_id=1,
        transcript="What is two plus two? Answer in one sentence.",
        history=[],
        mode="voice",
        speak=True,
    )

    async def send(event):
        nonlocal first_text, first_audio, terminal, chunks
        if event["type"] == "text.delta" and first_text is None:
            first_text = now_ms(start)
        if event["type"] == "audio":
            if first_audio is None:
                first_audio = now_ms(start)
            chunks += 1
            if output == "pcm_24000":
                await acks.put(
                    event["audio_sequence"]
                )  # simulated sink, not native playback
        if event["type"] == "progress" and event["stage"] not in progress:
            progress.append(event["stage"])
        if event["type"] in ("done", "error", "cancelled"):
            terminal = event["type"]

    async with asyncio.timeout(25):
        await generate(turn, "nova", output, send, acks)
    return {
        "case": "server_" + output,
        "first_text_ms": first_text,
        "first_audio_available_ms": first_audio,
        "total_ms": now_ms(start),
        "chunks": chunks,
        "terminal": terminal,
        "stages": progress,
        "native_playback": False,
        "acoustic_ttfa_ms": None,
    }


async def main():
    rows = []
    if not os.getenv("ELEVENLABS_API_KEY"):
        rows.append({"case": "providers", "status": "skipped_missing_configuration"})
    else:
        try:
            pcm, fixture = await fixture_pcm()
            rows.append(fixture)
            for name, scale in [
                ("normal_counting_continuous", 1),
                ("quiet_counting_continuous", 0.12),
            ]:
                try:
                    rows.append(await recognition(pcm, name, scale))
                except Exception as error:
                    rows.append(
                        {
                            "case": name,
                            "status": "failed",
                            "category": type(error).__name__,
                        }
                    )
        except Exception as error:
            rows.append(
                {
                    "case": "fixture_tts_pcm",
                    "status": "failed",
                    "category": type(error).__name__,
                }
            )
        if os.getenv("OPENAI_API_KEY") and "--recognition-only" not in sys.argv:
            for mode in ["completed_mp3", "pcm_24000"]:
                try:
                    rows.append(await server_turn(mode))
                except Exception as error:
                    rows.append(
                        {
                            "case": "server_" + mode,
                            "status": "failed",
                            "category": type(error).__name__,
                        }
                    )
    report = {
        "method": "capped provider/protocol smoke; simulated sink; no percentile inference; not controlled model A/B",
        "physical_verified": False,
        "rows": rows,
    }
    destination = ROOT / (
        "docs/foundation-recognition-followup.json"
        if "--recognition-only" in sys.argv
        else "docs/foundation-provider-smoke.json"
    )
    destination.write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps(report))


if __name__ == "__main__":
    asyncio.run(main())
