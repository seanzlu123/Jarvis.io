"""Low-cost live smoke test through the Jarvis /voice/v2 ASGI WebSocket."""

import json
from pathlib import Path
import sys
from time import perf_counter

from dotenv import load_dotenv
from fastapi.testclient import TestClient

BACKEND_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND_DIR))
load_dotenv(BACKEND_DIR / ".env")

from main import app  # noqa: E402


def main() -> None:
    client = TestClient(app)
    event_types: list[str] = []
    audio_bytes = 0
    started = perf_counter()
    with client.websocket_connect("/voice/v2") as socket:
        socket.send_json({"type": "session.start", "persona_id": "nova"})
        ready = socket.receive_json()
        if ready.get("type") != "session.ready":
            raise RuntimeError("session_not_ready")
        socket.send_json({
            "type": "user_turn",
            "turn_id": 1,
            "generation_id": 1,
            "transcript": "What is two plus two? Answer in one sentence.",
            "history": [],
            "completion_class": "COMPLETE",
            "adaptive_threshold_ms": 480,
            "commit_reason": "adaptive_threshold",
        })
        done = None
        for _ in range(30):
            event = socket.receive_json()
            event_type = str(event.get("type"))
            event_types.append(event_type)
            if event_type == "error":
                raise RuntimeError(f"backend_event_{event.get('code', 'error')}")
            if event_type == "assistant.audio_stream_ready":
                response = client.get(event["audio_url"])
                if response.status_code != 200 or not response.content:
                    raise RuntimeError("audio_segment_unavailable")
                audio_bytes += len(response.content)
            if event_type == "assistant.done":
                done = event
                break
        if done is None:
            raise RuntimeError("assistant_done_missing")
        socket.send_json({"type": "session.stop"})

    print(json.dumps({
        "label": "LIVE BACKEND V2 WEBSOCKET SMOKE",
        "status": "passed",
        "event_types": event_types,
        "segment_count": done["segment_count"],
        "audio_bytes": audio_bytes,
        "provider_metrics_ms": done["metrics"],
        "wall_ms": round((perf_counter() - started) * 1_000, 1),
        "physical_playback": False,
    }, sort_keys=True))


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(json.dumps({
            "label": "LIVE BACKEND V2 WEBSOCKET SMOKE",
            "status": "failed",
            "error_category": type(error).__name__,
        }))
        raise SystemExit(1)
