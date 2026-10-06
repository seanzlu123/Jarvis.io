"""Shared, curated Jarvis identities. Provider IDs never come from the caller."""

import json
from pathlib import Path
from typing import Literal

VoicePersonaId = Literal["nova", "atlas", "lyra", "echo", "orion"]

_catalog_path = Path(__file__).resolve().parents[1] / "shared" / "voice-personas.json"
VOICE_IDS: dict[str, str] = {
    persona["id"]: persona["elevenLabsVoiceId"]
    for persona in json.loads(_catalog_path.read_text(encoding="utf-8"))
}


def voice_id_for_persona(persona_id: str) -> str:
    # Deliberately reject unknown values; never interpolate caller data into
    # the ElevenLabs URL, and never silently select a different voice.
    return VOICE_IDS[persona_id]
