from types import SimpleNamespace
from unittest.mock import Mock

import pytest

from response_policy import CONCISE_VOICE_INSTRUCTIONS, response_options
from test_main import client, main


@pytest.mark.parametrize("mode", ["text", "voice"])
def test_chat_applies_modality_at_the_gemini_boundary(monkeypatch, mode):
    provider = Mock(return_value=SimpleNamespace(output_text="A complete reply."))
    monkeypatch.setattr(main.gemini_client.interactions, "create", provider)
    response = client.post("/chat", json={"message": "Explain this.", "mode": mode})
    assert response.status_code == 200
    assert response.json() == {"response": "A complete reply."}
    expected = {"model": "gemini-3.8-flash", "input": "Explain this."}
    if mode == "voice":
        expected["system_instruction"] = CONCISE_VOICE_INSTRUCTIONS
    provider.assert_called_once_with(**expected)


def test_voice_policy_is_spoken_calibrated_and_extensible():
    instructions = response_options("voice")["system_instruction"]
    for phrase in [
        "20–60 words",
        "2–3",
        "spoken",
        "Markdown",
        "uncertainty",
        "health, finance or law",
        "explicit requests for a detailed explanation",
    ]:
        assert phrase in instructions
    assert response_options("text") == {}


@pytest.mark.parametrize("mode", ["unknown", None, 42])
def test_invalid_mode_never_reaches_gemini(monkeypatch, mode):
    provider = Mock()
    monkeypatch.setattr(main.gemini_client.interactions, "create", provider)
    assert (
        client.post("/chat", json={"message": "Hello", "mode": mode}).status_code == 422
    )
    provider.assert_not_called()


def test_voice_answer_is_not_hard_truncated(monkeypatch):
    answer = "Necessary detail. " * 150
    provider = Mock(return_value=SimpleNamespace(output_text=answer))
    monkeypatch.setattr(main.gemini_client.interactions, "create", provider)
    response = client.post(
        "/chat", json={"message": "Explain in depth.", "mode": "voice"}
    )
    assert response.json()["response"] == answer
    assert "generation_config" not in provider.call_args.kwargs


def test_voice_mode_preserves_safe_provider_error_handling(monkeypatch):
    provider = Mock(side_effect=RuntimeError("private provider details"))
    monkeypatch.setattr(main.gemini_client.interactions, "create", provider)
    response = client.post("/chat", json={"message": "Hello", "mode": "voice"})
    assert response.status_code == 502
    assert response.json() == {"detail": "Jarvis could not get a response."}
