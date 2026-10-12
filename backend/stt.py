"""Provider boundary for Jarvis speech-to-text."""

import os

import httpx
from latency import provider_span


class STTConfigurationError(Exception):
    """Raised when the server is missing its private STT configuration."""


class STTTranscriptionError(Exception):
    """Raised when the STT provider cannot return a usable transcript."""


def transcribe_speech(
    audio: bytes,
    filename: str,
    content_type: str,
) -> str:
    """Return a transcript without exposing ElevenLabs details to callers."""
    api_key = os.getenv("ELEVENLABS_API_KEY")
    if not api_key:
        raise STTConfigurationError("ElevenLabs API key is missing.")

    if not audio:
        raise STTTranscriptionError("The uploaded recording was empty.")

    try:
        with provider_span("stt"):
            response = httpx.post(
                "https://api.elevenlabs.io/v1/speech-to-text",
                headers={"xi-api-key": api_key},
                data={"model_id": "scribe_v2", "language_code": "eng"},
                files={
                    "file": (
                        filename,
                        audio,
                        content_type or "application/octet-stream",
                    )
                },
                timeout=60.0,
            )
        response.raise_for_status()
    except httpx.HTTPError as error:
        raise STTTranscriptionError("ElevenLabs request failed.") from error

    try:
        transcript = response.json()["text"].strip()
    except (KeyError, TypeError, ValueError, AttributeError) as error:
        raise STTTranscriptionError("ElevenLabs returned an invalid transcript.") from error

    if not transcript:
        raise STTTranscriptionError("ElevenLabs returned an empty transcript.")

    return transcript
