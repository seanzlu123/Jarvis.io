# Give the Gemini SDK a fake key before importing our Fast API app.
# The tests mock Gemini, so this is never a real secret or API request.

import os
import sys
from pathlib import Path
from unittest.mock import Mock

os.environ["GEMINI_API_KEY"] = "fake-key"

# Allow this test module to import backend/main.py when Pytest runs from tests/.
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from test_support import AuthenticatedTestClient as TestClient
import httpx
import pytest

import main
import llm
import stt
import tts
from voice_personas import VOICE_IDS


# TestClient lets us call FastAPI routes in Python without starting Uvicorn.
client = TestClient(main.app)

def test_health_returns_ok():
    #Call the health endpooint exactly as a frontend/client would.
    response = client.get("/health")

    #Verify both the HTTP Status code and the JSON response body.
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}

def test_chat_returns_provider_response(monkeypatch):
    generate = Mock(return_value="Hello from a mocked provider!")
    monkeypatch.setattr(main, "generate_reply", generate)

    #Send a normal request to FastAPI; no real Gemini request is made.
    response = client.post(
        "/chat", 
        json={"message": "Hello, Jarvis!"}
        )

    #Verify FastAPI preserved the frontend response shape.
    assert response.status_code == 200
    assert response.json() == {"response": "Hello from a mocked provider!"}

    # The current user turn is appended once after the prior history.
    generate.assert_called_once_with(
        [{"role": "user", "content": "Hello, Jarvis!"}],
        "text",
    )



def test_chat_hides_provider_errors(monkeypatch):
    # Simulate a low-level upstream failure that the frontend should never see.
    def fail_to_generate(*args, **kwargs):
        raise ConnectionError("Internal Gemini connection details")

    # Replace the real Gemini call with the failing pretend version.
    monkeypatch.setattr(
        main,
        "generate_reply",
        Mock(side_effect=llm.LLMProviderError("private provider details")),
    )

    # Call the route normally, as the frontend would.
    response = client.post(
        "/chat",
        json={"message": "Hello, Jarvis."},
    )

    # Verify the backend translates the internal failure into a safe API error.
    assert response.status_code == 502
    assert response.json() == {
        "detail": "Jarvis could not get a response.",
    }


def test_chat_hides_configuration_errors(monkeypatch):
    monkeypatch.setattr(
        main,
        "generate_reply",
        Mock(side_effect=llm.LLMConfigurationError("private configuration details")),
    )
    response = client.post("/chat", json={"message": "Hello, Jarvis."})
    assert response.status_code == 503
    assert response.json() == {
        "detail": "Jarvis language generation is not configured on this server.",
    }


def test_chat_preserves_bounded_history_order_and_appends_current_once(monkeypatch):
    generate = Mock(return_value="Context-aware reply.")
    monkeypatch.setattr(main, "generate_reply", generate)
    history = [
        {
            "role": "user" if index % 2 == 0 else "assistant",
            "content": f"turn-{index}",
        }
        for index in range(14)
    ]
    response = client.post(
        "/chat",
        json={"message": "follow-up", "mode": "voice", "history": history},
    )
    assert response.status_code == 200
    messages, mode = generate.call_args.args
    assert mode == "voice"
    assert messages == history[-12:] + [{"role": "user", "content": "follow-up"}]
    assert messages.count({"role": "user", "content": "follow-up"}) == 1


@pytest.mark.parametrize(
    "history",
    [
        [{"role": "system", "content": "unsafe"}],
        [{"role": "tool", "content": "unsafe"}],
        [{"role": "user", "content": "ok", "extra": "unsafe"}],
    ],
)
def test_chat_rejects_unapproved_history_roles_and_fields(monkeypatch, history):
    generate = Mock()
    monkeypatch.setattr(main, "generate_reply", generate)
    response = client.post("/chat", json={"message": "hello", "history": history})
    assert response.status_code == 422
    generate.assert_not_called()


def test_chat_rejects_excessive_history_size(monkeypatch):
    generate = Mock()
    monkeypatch.setattr(main, "generate_reply", generate)
    history = [
        {"role": "user" if index % 2 == 0 else "assistant", "content": "x" * 1_001}
        for index in range(12)
    ]
    response = client.post("/chat", json={"message": "hello", "history": history})
    assert response.status_code == 422
    generate.assert_not_called()


def test_chat_rejects_an_empty_message():
    # Send invalid JSON input without calling Gemini.
    response = client.post("/chat", json={"message": ""})

    # Pydantic should reject the empty message before the route body runs.
    assert response.status_code == 422
    assert response.json()["detail"][0]["loc"] == ["body", "message"]


def test_chat_allows_cors_preflight_from_the_web_app():
    # Simulate the browser's OPTIONS request before a cross-origin JSON POST.
    response = client.options(
        "/chat",
        headers={
            "Origin": "http://localhost:8081",
            "Access-Control-Request-Method": "POST",
        },
    )

    # The CORS middleware must allow the browser to send the real POST afterward.
    assert response.status_code == 200
    assert response.headers["access-control-allow-origin"] == "http://localhost:8081"
    assert "POST" in response.headers["access-control-allow-methods"]


def test_tts_returns_mocked_mp3(monkeypatch):
    monkeypatch.setenv("ELEVENLABS_API_KEY", "fake-elevenlabs-key")
    monkeypatch.setenv("ELEVENLABS_VOICE_ID", "fake-voice-id")
    monkeypatch.delenv("ELEVENLABS_MODEL_ID", raising=False)

    fake_response = Mock(content=b"ID3pretend-mp3")
    fake_response.raise_for_status = Mock()
    mock_post = Mock(return_value=fake_response)
    monkeypatch.setattr(tts.httpx, "post", mock_post)

    response = client.post("/tts", json={"text": "Hello from Jarvis."})

    assert response.status_code == 200
    assert response.content == b"ID3pretend-mp3"
    assert response.headers["content-type"] == "audio/mpeg"
    mock_post.assert_called_once_with(
        "https://api.elevenlabs.io/v1/text-to-speech/fake-voice-id",
        params={"output_format": "mp3_44100_128"},
        headers={
            "xi-api-key": "fake-elevenlabs-key",
            "Content-Type": "application/json",
            "Accept": "audio/mpeg",
        },
        json={"text": "Hello from Jarvis.", "model_id": "eleven_multilingual_v2"},
        timeout=30.0,
    )


def test_tts_reports_missing_configuration(monkeypatch):
    monkeypatch.delenv("ELEVENLABS_API_KEY", raising=False)
    monkeypatch.delenv("ELEVENLABS_VOICE_ID", raising=False)

    response = client.post("/tts", json={"text": "Hello from Jarvis."})

    assert response.status_code == 503
    assert response.json() == {
        "detail": "Jarvis speech is not configured on this server.",
    }


@pytest.mark.parametrize("persona_id,voice_id", [
    ("nova", "kdmDKE6EkgrWrrykO9Qt"),
    ("atlas", "HDA9tsk27wYi3uq0fPcK"),
    ("lyra", "OYTbf65OHHFELVut7v2H"),
    ("echo", "L0Dsvb3SLTyegXwtm47J"),
    ("orion", "g6xIsTj2HwM6VR4iXFCw"),
])
def test_tts_maps_curated_personas(monkeypatch, persona_id, voice_id):
    monkeypatch.setenv("ELEVENLABS_API_KEY", "fake-key")
    monkeypatch.delenv("ELEVENLABS_VOICE_ID", raising=False)
    fake_response = Mock(content=b"ID3mocked-mp3")
    mock_post = Mock(return_value=fake_response)
    monkeypatch.setattr(tts.httpx, "post", mock_post)

    response = client.post("/tts", json={"text": "A selected voice.", "persona_id": persona_id})

    assert response.status_code == 200
    assert response.content == b"ID3mocked-mp3"
    assert mock_post.call_args.args[0] == f"https://api.elevenlabs.io/v1/text-to-speech/{voice_id}"
    assert VOICE_IDS[persona_id] == voice_id


@pytest.mark.parametrize("extra", [
    {"persona_id": "unknown"},
    {"persona_id": "kdmDKE6EkgrWrrykO9Qt"},
    {"persona_id": "../escape"},
    {"voice_id": "arbitrary-provider-id"},
    {"voiceId": "arbitrary-provider-id"},
])
def test_tts_rejects_unapproved_voice_input(monkeypatch, extra):
    synthesize = Mock()
    monkeypatch.setattr(main, "synthesize_speech", synthesize)

    response = client.post("/tts", json={"text": "Hello", **extra})

    assert response.status_code == 422
    synthesize.assert_not_called()


def test_tts_hides_provider_errors(monkeypatch):
    monkeypatch.setenv("ELEVENLABS_API_KEY", "fake-elevenlabs-key")
    monkeypatch.setenv("ELEVENLABS_VOICE_ID", "fake-voice-id")
    monkeypatch.setattr(
        tts.httpx,
        "post",
        Mock(side_effect=httpx.ConnectError("provider details")),
    )

    response = client.post("/tts", json={"text": "Hello from Jarvis."})

    assert response.status_code == 502
    assert response.json() == {"detail": "Jarvis could not generate speech."}


def test_tts_rejects_invalid_audio(monkeypatch):
    monkeypatch.setenv("ELEVENLABS_API_KEY", "fake-elevenlabs-key")
    monkeypatch.setenv("ELEVENLABS_VOICE_ID", "fake-voice-id")
    fake_response = Mock(content=b"not-an-mp3")
    fake_response.raise_for_status = Mock()
    monkeypatch.setattr(tts.httpx, "post", Mock(return_value=fake_response))

    response = client.post("/tts", json={"text": "Hello from Jarvis."})

    assert response.status_code == 502
    assert response.json() == {"detail": "Jarvis could not generate speech."}


def test_stt_returns_a_provider_transcript(monkeypatch):
    monkeypatch.setenv("ELEVENLABS_API_KEY", "fake-elevenlabs-key")

    fake_response = Mock()
    fake_response.json.return_value = {"text": "Hello from recorded audio."}
    fake_response.raise_for_status = Mock()
    mock_post = Mock(return_value=fake_response)
    monkeypatch.setattr(stt.httpx, "post", mock_post)

    response = client.post(
        "/stt",
        files={"file": ("utterance.m4a", b"pretend-audio", "audio/mp4")},
    )

    assert response.status_code == 200
    assert response.json() == {"transcript": "Hello from recorded audio."}
    mock_post.assert_called_once_with(
        "https://api.elevenlabs.io/v1/speech-to-text",
        headers={"xi-api-key": "fake-elevenlabs-key"},
        data={"model_id": "scribe_v2", "language_code": "eng"},
        files={"file": ("utterance.m4a", b"pretend-audio", "audio/mp4")},
        timeout=60.0,
    )


def test_stt_reports_missing_configuration(monkeypatch):
    monkeypatch.delenv("ELEVENLABS_API_KEY", raising=False)

    response = client.post(
        "/stt",
        files={"file": ("utterance.m4a", b"pretend-audio", "audio/mp4")},
    )

    assert response.status_code == 503
    assert response.json() == {
        "detail": "Jarvis speech recognition is not configured on this server.",
    }


def test_stt_hides_provider_errors(monkeypatch):
    monkeypatch.setenv("ELEVENLABS_API_KEY", "fake-elevenlabs-key")
    monkeypatch.setattr(
        stt.httpx,
        "post",
        Mock(side_effect=httpx.ConnectError("provider details")),
    )

    response = client.post(
        "/stt",
        files={"file": ("utterance.m4a", b"pretend-audio", "audio/mp4")},
    )

    assert response.status_code == 502
    assert response.json() == {"detail": "Jarvis could not transcribe the recording."}
