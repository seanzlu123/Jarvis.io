from types import SimpleNamespace
from unittest.mock import Mock

import pytest

import llm
from response_policy import CONCISE_VOICE_INSTRUCTIONS


def gemini_client(reply: str = "Gemini reply"):
    generate = Mock(return_value=SimpleNamespace(text=reply))
    return SimpleNamespace(models=SimpleNamespace(generate_content=generate)), generate


def openai_client(reply: str = "OpenAI reply"):
    create = Mock(return_value=SimpleNamespace(output_text=reply))
    return SimpleNamespace(responses=SimpleNamespace(create=create)), create

def test_legacy_provider_clients_have_explicit_network_deadlines(monkeypatch):
    monkeypatch.setenv('GEMINI_API_KEY','test-only-key');monkeypatch.setattr(llm,'_gemini_client',None)
    gemini=Mock();monkeypatch.setattr(llm.genai,'Client',gemini);llm._get_gemini_client()
    gemini.assert_called_once_with(api_key='test-only-key',http_options={'timeout':12000})
    monkeypatch.setattr(llm,'_openai_client',None);openai=Mock();monkeypatch.setattr(llm,'OpenAI',openai);llm._get_openai_client()
    openai.assert_called_once_with(api_key='test-only-not-a-real-key',timeout=12.0,max_retries=0)


def test_gemini_is_default_and_preserves_structured_history(monkeypatch):
    monkeypatch.delenv("JARVIS_LLM_PROVIDER", raising=False)
    monkeypatch.setenv("GEMINI_API_KEY", "fake-key")
    monkeypatch.delenv("GEMINI_MODEL", raising=False)
    client, generate = gemini_client()
    monkeypatch.setattr(llm, "_gemini_client", client)
    messages = [
        {"role": "user", "content": "Who is Robert Downey Jr?"},
        {"role": "assistant", "content": "He is an actor."},
        {"role": "user", "content": "How old is he?"},
    ]

    assert llm.generate_reply(messages, "text") == "Gemini reply"
    generate.assert_called_once_with(
        model="gemini-3.8-flash",
        contents=[
            {"role": "user", "parts": [{"text": "Who is Robert Downey Jr?"}]},
            {"role": "model", "parts": [{"text": "He is an actor."}]},
            {"role": "user", "parts": [{"text": "How old is he?"}]},
        ],
    )


def test_openai_voice_uses_luna_no_reasoning_and_shared_policy(monkeypatch):
    monkeypatch.setenv("JARVIS_LLM_PROVIDER", "openai")
    monkeypatch.setenv("OPENAI_API_KEY", "fake-key")
    monkeypatch.delenv("OPENAI_MODEL", raising=False)
    client, create = openai_client()
    monkeypatch.setattr(llm, "_openai_client", client)
    messages = [{"role": "user", "content": "Hello"}]

    assert llm.generate_reply(messages, "voice") == "OpenAI reply"
    create.assert_called_once_with(
        model="gpt-5.6-luna",
        input=messages,
        store=False,
        instructions=CONCISE_VOICE_INSTRUCTIONS,
        reasoning={"effort": "none"},
    )


def test_openai_text_does_not_receive_voice_policy_or_forced_reasoning(monkeypatch):
    monkeypatch.setenv("OPENAI_API_KEY", "fake-key")
    client, create = openai_client()
    monkeypatch.setattr(llm, "_openai_client", client)
    messages = [{"role": "user", "content": "Write a detailed explanation."}]

    llm.generate_reply(messages, "text", provider="openai")
    assert create.call_args.kwargs == {
        "model": "gpt-5.6-luna",
        "input": messages,
        "store": False,
    }


def test_both_adapters_receive_equivalent_semantic_context(monkeypatch):
    messages = [
        {"role": "user", "content": "What is the capital of France?"},
        {"role": "assistant", "content": "Paris."},
        {"role": "user", "content": "What country is that in?"},
    ]
    monkeypatch.setenv("GEMINI_API_KEY", "fake-gemini")
    monkeypatch.setenv("OPENAI_API_KEY", "fake-openai")
    gemini, gemini_generate = gemini_client()
    openai, openai_create = openai_client()
    monkeypatch.setattr(llm, "_gemini_client", gemini)
    monkeypatch.setattr(llm, "_openai_client", openai)

    llm.generate_reply(messages, "text", provider="gemini")
    llm.generate_reply(messages, "text", provider="openai")

    gemini_turns = [
        {
            "role": "assistant" if turn["role"] == "model" else "user",
            "content": turn["parts"][0]["text"],
        }
        for turn in gemini_generate.call_args.kwargs["contents"]
    ]
    assert gemini_turns == messages
    assert openai_create.call_args.kwargs["input"] == messages


def test_model_names_are_server_configurable(monkeypatch):
    monkeypatch.setenv("GEMINI_MODEL", "gemini-server-choice")
    monkeypatch.setenv("OPENAI_MODEL", "openai-server-choice")
    assert llm.model_for_provider("gemini") == "gemini-server-choice"
    assert llm.model_for_provider("openai") == "openai-server-choice"


def test_invalid_provider_configuration_fails_safely(monkeypatch):
    monkeypatch.setenv("JARVIS_LLM_PROVIDER", "frontend-controlled-value")
    with pytest.raises(llm.LLMConfigurationError):
        llm.generate_reply([{"role": "user", "content": "Hello"}], "text")


def test_missing_openai_key_does_not_affect_gemini(monkeypatch):
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    monkeypatch.setenv("GEMINI_API_KEY", "fake-gemini")
    client, _ = gemini_client()
    monkeypatch.setattr(llm, "_gemini_client", client)
    assert llm.generate_reply(
        [{"role": "user", "content": "Hello"}], "text", provider="gemini"
    ) == "Gemini reply"
    with pytest.raises(llm.LLMConfigurationError):
        llm.generate_reply(
            [{"role": "user", "content": "Hello"}], "text", provider="openai"
        )


@pytest.mark.parametrize("provider", ["gemini", "openai"])
def test_provider_failures_are_wrapped_without_changing_the_public_type(monkeypatch, provider):
    monkeypatch.setenv("GEMINI_API_KEY", "fake-gemini")
    monkeypatch.setenv("OPENAI_API_KEY", "fake-openai")
    if provider == "gemini":
        client, call = gemini_client()
        monkeypatch.setattr(llm, "_gemini_client", client)
    else:
        client, call = openai_client()
        monkeypatch.setattr(llm, "_openai_client", client)
    call.side_effect = RuntimeError("private provider details")
    with pytest.raises(llm.LLMProviderError):
        llm.generate_reply(
            [{"role": "user", "content": "private prompt"}],
            "text",
            provider=provider,
        )
