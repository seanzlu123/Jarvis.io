"""Explicit, paid development-time ElevenLabs generation + live /tts smoke test.

Run from backend: uv run python ../scripts/generate-voice-previews.py --generate --verify-live
Never run this in ordinary tests or from the frontend. Existing matching assets
are reused unless --overwrite is supplied. No credentials enter output/metadata.
"""

import argparse
import hashlib
import json
import os
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))

from dotenv import load_dotenv
import httpx

load_dotenv(ROOT / "backend" / ".env")
from tts import synthesize_speech, TTSConfigurationError, TTSSynthesisError


def provider_error(error):
    """Only provider status/message, never request objects, headers or traces."""
    cause = error.__cause__
    result = {"error": type(error).__name__}
    if isinstance(cause, httpx.HTTPStatusError):
        result["provider_http_status"] = cause.response.status_code
        try:
            detail = cause.response.json().get("detail", {})
            if isinstance(detail, dict):
                result["provider_status"] = str(detail.get("status", ""))
                message = str(detail.get("message", ""))
                api_key = os.getenv("ELEVENLABS_API_KEY")
                result["message"] = (
                    message.replace(api_key, "[redacted]")[:600]
                    if api_key
                    else message[:600]
                )
        except (ValueError, AttributeError):
            result["message"] = "Provider returned a non-JSON error."
    elif isinstance(cause, httpx.RequestError):
        result["message"] = "Provider transport request failed."
    else:
        result["message"] = "Missing server configuration or unusable provider audio."
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--generate", action="store_true")
    parser.add_argument("--verify-live", action="store_true")
    parser.add_argument("--overwrite", action="store_true")
    args = parser.parse_args()
    if not (args.generate or args.verify_live):
        parser.print_help()
        return

    catalog = json.loads(
        (ROOT / "shared" / "voice-personas.json").read_text(encoding="utf-8")
    )
    asset_dir = ROOT / "assets" / "voice-previews"
    manifest_path = asset_dir / "manifest.json"
    manifest = (
        json.loads(manifest_path.read_text(encoding="utf-8"))
        if manifest_path.exists()
        else {}
    )
    model = os.getenv("ELEVENLABS_MODEL_ID", "eleven_multilingual_v2")
    failed = False

    if args.generate:
        asset_dir.mkdir(parents=True, exist_ok=True)
        for persona in catalog:
            persona_id = persona["id"]
            target = asset_dir / f"{persona_id}.mp3"
            metadata = {
                "provider": "elevenlabs",
                "voiceId": persona["elevenLabsVoiceId"],
                "modelId": model,
                "text": persona["previewText"],
                "file": target.name,
                "format": "mp3_44100_128",
            }
            existing = manifest.get(persona_id, {})
            if (
                not args.overwrite
                and target.exists()
                and all(existing.get(k) == v for k, v in metadata.items())
            ):
                if hashlib.sha256(target.read_bytes()).hexdigest() == existing.get(
                    "sha256"
                ):
                    print(
                        json.dumps(
                            {
                                "persona": persona_id,
                                "preview": "existing verified asset",
                            }
                        ),
                        flush=True,
                    )
                    continue
            try:
                audio = synthesize_speech(persona["previewText"], persona_id)
                target.write_bytes(audio)
                manifest[persona_id] = {
                    **metadata,
                    "bytes": len(audio),
                    "sha256": hashlib.sha256(audio).hexdigest(),
                }
                manifest_path.write_text(
                    json.dumps(manifest, indent=2) + "\n", encoding="utf-8"
                )
                print(
                    json.dumps(
                        {
                            "persona": persona_id,
                            "preview": "generated",
                            "bytes": len(audio),
                            "model": model,
                        }
                    ),
                    flush=True,
                )
            except (TTSConfigurationError, TTSSynthesisError) as error:
                failed = True
                print(
                    json.dumps(
                        {
                            "persona": persona_id,
                            "preview": "failed",
                            **provider_error(error),
                        }
                    ),
                    flush=True,
                )

    if args.verify_live:
        # Exercise the actual FastAPI /tts route and production provider, not a
        # mock or a prerecorded asset. The observer only retains safe errors.
        import main as backend
        from fastapi.testclient import TestClient

        original = backend.synthesize_speech
        observed_error = {}

        def observe(text, persona_id=None):
            observed_error.clear()
            try:
                return original(text, persona_id)
            except (TTSConfigurationError, TTSSynthesisError) as error:
                observed_error.update(provider_error(error))
                raise

        backend.synthesize_speech = observe
        try:
            with TestClient(backend.app) as client:
                for persona in catalog:
                    response = client.post(
                        "/tts",
                        json={
                            "text": f"This is {persona['displayName']}, your Jarvis voice.",
                            "persona_id": persona["id"],
                        },
                    )
                    ok = (
                        response.status_code == 200
                        and response.headers.get("content-type") == "audio/mpeg"
                        and len(response.content) > 1000
                    )
                    failed |= not ok
                    print(
                        json.dumps(
                            {
                                "persona": persona["id"],
                                "live_tts": "passed" if ok else "failed",
                                "http_status": response.status_code,
                                "bytes": len(response.content) if ok else 0,
                                **observed_error,
                            }
                        ),
                        flush=True,
                    )
        finally:
            backend.synthesize_speech = original
    if failed:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
