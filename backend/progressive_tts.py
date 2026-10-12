"""One TTS socket per generation. PCM chunks are forwarded before EOS.

This adapter is used only by an explicitly negotiated experimental native sink.
"""

import asyncio
import base64
import json
import os
from urllib.parse import quote
import websockets
from streaming_tts import StreamingTTSError, StreamingTTSConfigurationError, tts_model
from voice_personas import voice_id_for_persona


async def progressive_pcm(phrases: asyncio.Queue, persona_id, on_ready=None):
    key = os.getenv("ELEVENLABS_API_KEY")
    if not key:
        raise StreamingTTSConfigurationError("TTS unavailable.")
    uri = (
        f"wss://api.elevenlabs.io/v1/text-to-speech/{quote(voice_id_for_persona(persona_id))}/stream-input"
        f"?model_id={quote(tts_model())}&output_format=pcm_24000"
    )
    total = 0
    try:
        async with websockets.connect(
            uri, open_timeout=5, close_timeout=1, max_size=2**20
        ) as socket:
            await socket.send(
                json.dumps(
                    {
                        "text": " ",
                        "xi_api_key": key,
                        "voice_settings": {
                            "stability": 0.5,
                            "similarity_boost": 0.8,
                            "use_speaker_boost": False,
                        },
                        "generation_config": {
                            "chunk_length_schedule": [50, 120, 160, 290]
                        },
                    }
                )
            )
            if on_ready:
                await on_ready()
            phrase_sent = asyncio.Event()

            async def writer():
                while True:
                    phrase = await phrases.get()
                    if phrase is None:
                        phrase_sent.set()
                        await socket.send(json.dumps({"text": ""}))
                        return
                    phrase_sent.set()
                    await socket.send(json.dumps({"text": phrase + " ", "flush": True}))

            writing = asyncio.create_task(writer())
            first_phrase = asyncio.create_task(phrase_sent.wait())
            reading = None
            try:
                while True:
                    reading = asyncio.create_task(socket.recv())
                    watched = (
                        {reading}
                        | ({writing} if not writing.done() else set())
                        | ({first_phrase} if not phrase_sent.is_set() else set())
                    )
                    done, _ = await asyncio.wait(
                        watched,
                        timeout=8 if phrase_sent.is_set() else None,
                        return_when=asyncio.FIRST_COMPLETED,
                    )
                    if not done:
                        reading.cancel()
                        await asyncio.gather(reading, return_exceptions=True)
                        raise TimeoutError()
                    if writing in done and writing.exception():
                        reading.cancel()
                        await asyncio.gather(reading, return_exceptions=True)
                        raise writing.exception()
                    raw = await asyncio.wait_for(reading, 8)
                    if len(raw) > 2**20:
                        raise StreamingTTSError("TTS message bound exceeded.")
                    message = json.loads(raw)
                    if "error" in message:
                        raise StreamingTTSError("TTS provider failed.")
                    if message.get("audio"):
                        audio = base64.b64decode(message["audio"], validate=True)
                        if len(audio) % 2:
                            raise StreamingTTSError("Invalid PCM.")
                        total += len(audio)
                        if total > 4 * 1024 * 1024:
                            raise StreamingTTSError("TTS audio bound exceeded.")
                        # 40 ms frames limit bridge and socket buffering units.
                        for offset in range(0, len(audio), 1920):
                            yield audio[offset : offset + 1920]
                    if message.get("isFinal"):
                        break
                await writing
                if not total:
                    raise StreamingTTSError("Empty PCM.")
            finally:
                writing.cancel()
                first_phrase.cancel()
                if reading:
                    reading.cancel()
                await asyncio.gather(
                    writing,
                    first_phrase,
                    *([reading] if reading else []),
                    return_exceptions=True,
                )
    except asyncio.CancelledError:
        raise
    except (StreamingTTSConfigurationError, StreamingTTSError):
        raise
    except Exception as error:
        raise StreamingTTSError("TTS progress failed.") from error
