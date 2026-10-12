from unittest.mock import Mock

import pytest

import llm
from response_policy import CONCISE_VOICE_INSTRUCTIONS, instructions_for_mode
from test_main import client, main


@pytest.mark.parametrize("mode", ["text", "voice"])
def test_chat_applies_modality_at_the_provider_boundary(monkeypatch, mode):
    provider = Mock(return_value="A complete reply.")
    monkeypatch.setattr(main, "generate_reply", provider)
    response = client.post("/chat", json={"message": "Explain this.", "mode": mode})
    assert response.status_code == 200
    assert response.json() == {"response": "A complete reply."}
    provider.assert_called_once_with(
        [{"role": "user", "content": "Explain this."}],
        mode,
    )


def test_voice_policy_is_spoken_calibrated_and_extensible():
    instructions = instructions_for_mode("voice")
    assert instructions is not None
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
    assert instructions_for_mode("text") is None


@pytest.mark.parametrize("mode", ["unknown", None, 42])
def test_invalid_mode_never_reaches_gemini(monkeypatch, mode):
    provider = Mock()
    monkeypatch.setattr(main, "generate_reply", provider)
    assert (
        client.post("/chat", json={"message": "Hello", "mode": mode}).status_code == 422
    )
    provider.assert_not_called()


def test_voice_answer_is_not_hard_truncated(monkeypatch):
    answer = "Necessary detail. " * 150
    provider = Mock(return_value=answer)
    monkeypatch.setattr(main, "generate_reply", provider)
    response = client.post(
        "/chat", json={"message": "Explain in depth.", "mode": "voice"}
    )
    assert response.json()["response"] == answer
    assert provider.call_args.args[1] == "voice"


def test_voice_mode_preserves_safe_provider_error_handling(monkeypatch):
    provider = Mock(side_effect=llm.LLMProviderError("private provider details"))
    monkeypatch.setattr(main, "generate_reply", provider)
    response = client.post("/chat", json={"message": "Hello", "mode": "voice"})
    assert response.status_code == 502
    assert response.json() == {"detail": "Jarvis could not get a response."}
