"""Provider-neutral language-model boundary for Jarvis chat turns."""

import os
from collections.abc import AsyncIterator
from typing import Literal, TypedDict, cast

from google import genai
from openai import AsyncOpenAI, OpenAI

from response_policy import ChatMode, instructions_for_mode

LLMProvider = Literal["gemini", "openai"]
MessageRole = Literal["user", "assistant"]

DEFAULT_GEMINI_MODEL = "gemini-3.8-flash"
DEFAULT_OPENAI_MODEL = "gpt-5.6-luna"
DEFAULT_V2_OPENAI_MODEL = "gpt-6-luna"
ALLOWED_V2_OPENAI_MODELS = {"gpt-6-luna", "gpt-5.6-luna"}


class ChatMessage(TypedDict):
    role: MessageRole
    content: str


class LLMConfigurationError(Exception):
    """Raised when the selected provider is unavailable or invalid."""


class LLMProviderError(Exception):
    """Raised when a configured provider cannot return a usable reply."""


_gemini_client = None
_openai_client: OpenAI | None = None
_async_openai_client: AsyncOpenAI | None = None


def selected_provider() -> LLMProvider:
    value = os.getenv("JARVIS_LLM_PROVIDER", "gemini").strip().lower()
    if value not in ("gemini", "openai"):
        raise LLMConfigurationError("Unsupported Jarvis LLM provider.")
    return cast(LLMProvider, value)


def model_for_provider(provider: LLMProvider) -> str:
    if provider == "gemini":
        return os.getenv("GEMINI_MODEL", DEFAULT_GEMINI_MODEL).strip() or DEFAULT_GEMINI_MODEL
    return os.getenv("OPENAI_MODEL", DEFAULT_OPENAI_MODEL).strip() or DEFAULT_OPENAI_MODEL


def _get_gemini_client():
    global _gemini_client
    api_key = os.getenv("GEMINI_API_KEY")
    if not api_key:
        raise LLMConfigurationError("Gemini API key is missing.")
    if _gemini_client is None:
        _gemini_client = genai.Client(api_key=api_key, http_options={"timeout": 12000})
    return _gemini_client


def _get_openai_client() -> OpenAI:
    global _openai_client
    api_key = os.getenv("OPENAI_API_KEY")
    if not api_key:
        raise LLMConfigurationError("OpenAI API key is missing.")
    if _openai_client is None:
        _openai_client = OpenAI(api_key=api_key, timeout=12.0, max_retries=0)
    return _openai_client


def _get_async_openai_client() -> AsyncOpenAI:
    global _async_openai_client
    api_key = os.getenv("OPENAI_API_KEY")
    if not api_key:
        raise LLMConfigurationError("OpenAI API key is missing.")
    if _async_openai_client is None:
        _async_openai_client = AsyncOpenAI(api_key=api_key, timeout=12.0, max_retries=0)
    return _async_openai_client


def v2_model() -> str:
    model = os.getenv("JARVIS_V2_OPENAI_MODEL", DEFAULT_V2_OPENAI_MODEL).strip()
    if model not in ALLOWED_V2_OPENAI_MODELS:
        raise LLMConfigurationError("Unsupported V2 OpenAI model.")
    return model


def _generate_gemini(messages: list[ChatMessage], mode: ChatMode) -> str:
    contents = [
        {
            "role": "model" if message["role"] == "assistant" else "user",
            "parts": [{"text": message["content"]}],
        }
        for message in messages
    ]
    options: dict[str, object] = {
        "model": model_for_provider("gemini"),
        "contents": contents,
    }
    instructions = instructions_for_mode(mode)
    if instructions is not None:
        options["config"] = {"system_instruction": instructions}

    response = _get_gemini_client().models.generate_content(**options)
    reply = response.text
    if not reply or not reply.strip():
        raise LLMProviderError("Gemini returned an empty response.")
    return reply


def _generate_openai(messages: list[ChatMessage], mode: ChatMode) -> str:
    options: dict[str, object] = {
        "model": model_for_provider("openai"),
        "input": [dict(message) for message in messages],
        # Conversation Memory V0 is app-owned and ephemeral.
        "store": False,
    }
    instructions = instructions_for_mode(mode)
    if instructions is not None:
        options["instructions"] = instructions
        options["reasoning"] = {"effort": "none"}

    response = _get_openai_client().responses.create(**options)
    reply = response.output_text
    if not reply or not reply.strip():
        raise LLMProviderError("OpenAI returned an empty response.")
    return reply


def generate_reply(
    messages: list[ChatMessage],
    mode: ChatMode,
    *,
    provider: LLMProvider | None = None,
) -> str:
    """Generate one reply from validated, ordered user/assistant messages."""
    active_provider = provider or selected_provider()
    try:
        if active_provider == "gemini":
            return _generate_gemini(messages, mode)
        if active_provider == "openai":
            return _generate_openai(messages, mode)
        raise LLMConfigurationError("Unsupported Jarvis LLM provider.")
    except (LLMConfigurationError, LLMProviderError):
        raise
    except Exception as error:
        raise LLMProviderError("The selected LLM provider request failed.") from error


async def stream_openai_reply(
    messages: list[ChatMessage],
    mode: ChatMode = "voice",
    *,
    model: str | None = None,
    tool_context=None,
) -> AsyncIterator[str]:
    """Yield provider-neutral text deltas from the Responses API."""
    selected_model = model or v2_model()
    if selected_model not in ALLOWED_V2_OPENAI_MODELS:
        raise LLMConfigurationError("Unsupported V2 OpenAI model.")
    options: dict[str, object] = {
        "model": selected_model,
        "input": [dict(message) for message in messages],
        "store": False,
        "stream": True,
        "reasoning": {"effort": "none"},
    }
    instructions = instructions_for_mode(mode)
    if tool_context is not None:
        notice = tool_context.unavailable_notice(messages[-1]["content"])
        if notice:
            instructions = (instructions or "") + notice
        allowed = tool_context.available(messages[-1]["content"])
        if allowed:
            from tools_v0.calling import stream_with_tools

            async for delta in stream_with_tools(
                _get_async_openai_client(), selected_model, messages, instructions,
                tool_context, allowed,
            ):
                yield delta
            return
    if instructions is not None:
        options["instructions"] = instructions

    stream = None
    try:
        stream = await _get_async_openai_client().responses.create(**options)
        async for event in stream:
            if event.type == "response.output_text.delta" and event.delta:
                yield event.delta
            elif event.type in {"error", "response.failed", "response.incomplete"}:
                raise LLMProviderError("OpenAI streaming returned an error.")
    except (LLMConfigurationError, LLMProviderError):
        raise
    except Exception as error:
        raise LLMProviderError("The selected LLM provider request failed.") from error
    finally:
        if stream is not None:
            await stream.close()
