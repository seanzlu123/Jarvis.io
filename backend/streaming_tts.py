"""ElevenLabs WebSocket TTS adapted to completed, cancellable MP3 phrases."""

import base64
import json
import logging
import os
from dataclasses import dataclass
from time import perf_counter
from urllib.parse import quote

import websockets

from voice_personas import VoicePersonaId, voice_id_for_persona


logger = logging.getLogger("jarvis.voice_v2.audio")


def _log_audio(stage: str, **metadata: object) -> None:
    if os.getenv("JARVIS_V2_AUDIO_DIAGNOSTICS", "").lower() != "true":
        return
    fields = " ".join(f"{key}={value}" for key, value in metadata.items())
    logger.info("[voice-v2:audio] stage=%s %s", stage, fields)


class StreamingTTSConfigurationError(Exception):
    """Raised when private TTS configuration is unavailable."""


class StreamingTTSError(Exception):
    """Raised when the TTS WebSocket cannot return a playable phrase."""


@dataclass(frozen=True)
class StreamedPhrase:
    audio: bytes
    first_byte_ms: float


def tts_model() -> str:
    return os.getenv("ELEVENLABS_V2_TTS_MODEL", "eleven_flash_v2_5").strip() or "eleven_flash_v2_5"


async def synthesize_phrase_streaming(
    text: str,
    persona_id: VoicePersonaId,
) -> StreamedPhrase:
    """Stream one phrase from ElevenLabs and return a completed MP3 segment.

    Expo 57 does not document arbitrary incremental PCM output. The transport
    therefore aggregates provider chunks per phrase for the verified AudioPlayer
    queue fallback. It is isolated so progressive playback can replace it later.
    """
    api_key = os.getenv("ELEVENLABS_API_KEY")
    if not api_key:
        raise StreamingTTSConfigurationError("ElevenLabs API key is missing.")

    voice_id = voice_id_for_persona(persona_id)
    model_id = tts_model()
    uri = (
        f"wss://api.elevenlabs.io/v1/text-to-speech/{quote(voice_id)}/stream-input"
        f"?model_id={quote(model_id)}&output_format=mp3_44100_128"
    )
    audio = bytearray()
    request_started = perf_counter()
    first_byte_ms: float | None = None
    try:
        async with websockets.connect(uri, open_timeout=10, close_timeout=5) as socket:
            await socket.send(
                json.dumps(
                    {
                        "text": " ",
                        "voice_settings": {
                            "stability": 0.5,
                            "similarity_boost": 0.8,
                            "use_speaker_boost": False,
                        },
                        "generation_config": {
                            "chunk_length_schedule": [50, 120, 160, 290]
                        },
                        "xi_api_key": api_key,
                    }
                )
            )
            await socket.send(json.dumps({"text": text, "flush": True}))
            await socket.send(json.dumps({"text": ""}))
            async for raw_message in socket:
                message = json.loads(raw_message)
                encoded_audio = message.get("audio")
                if encoded_audio:
                    decoded_audio = base64.b64decode(encoded_audio, validate=True)
                    if first_byte_ms is None:
                        first_byte_ms = (perf_counter() - request_started) * 1_000
                        _log_audio(
                            "tts_first_byte_received",
                            provider_first_byte_ms=round(first_byte_ms, 1),
                            chunk_bytes=len(decoded_audio),
                        )
                    audio.extend(decoded_audio)
                if message.get("isFinal"):
                    break
    except Exception as error:
        _log_audio("tts_synthesis_failed", failure_stage="tts_provider")
        raise StreamingTTSError("ElevenLabs streaming TTS failed.") from error

    is_mp3 = audio.startswith(b"ID3") or (
        len(audio) >= 2 and audio[0] == 0xFF and audio[1] & 0xE0 == 0xE0
    )
    if not is_mp3:
        _log_audio("tts_synthesis_failed", failure_stage="invalid_audio")
        raise StreamingTTSError("ElevenLabs streaming TTS returned invalid audio.")
    _log_audio(
        "tts_phrase_completed",
        audio_bytes=len(audio),
        provider_first_byte_ms=round(first_byte_ms or 0.0, 1),
    )
    return StreamedPhrase(bytes(audio), first_byte_ms or 0.0)
