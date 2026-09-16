"""Small provider boundary for Jarvis text-to-speech."""

import os

import httpx


class TTSConfigurationError(Exception):
    """Raised when the server is missing its private TTS configuration."""


class TTSSynthesisError(Exception):
    """Raised when the TTS provider cannot return usable audio."""


def synthesize_speech(text: str) -> bytes:
    """Return MP3 bytes for text without exposing ElevenLabs details to callers."""
    api_key = os.getenv("ELEVENLABS_API_KEY")
    voice_id = os.getenv("ELEVENLABS_VOICE_ID")

    if not api_key or not voice_id:
        raise TTSConfigurationError("ElevenLabs API key or voice ID is missing.")

    model_id = os.getenv("ELEVENLABS_MODEL_ID", "eleven_multilingual_v2")

    try:
        response = httpx.post(
            f"https://api.elevenlabs.io/v1/text-to-speech/{voice_id}",
            params={"output_format": "mp3_44100_128"},
            headers={
                "xi-api-key": api_key,
                "Content-Type": "application/json",
                "Accept": "audio/mpeg",
            },
            json={"text": text, "model_id": model_id},
            timeout=30.0,
        )
        response.raise_for_status()
    except httpx.HTTPError as error:
        raise TTSSynthesisError("ElevenLabs request failed.") from error

    audio = response.content
    is_mp3 = audio.startswith(b"ID3") or (
        len(audio) >= 2 and audio[0] == 0xFF and audio[1] & 0xE0 == 0xE0
    )
    if not is_mp3:
        raise TTSSynthesisError("ElevenLabs returned empty audio.")

    return audio
