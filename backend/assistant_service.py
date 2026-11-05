"""Text/context orchestration; audio delivery and action execution are separate.

Read-only external tools and bounded personal-data actions share orchestration.
Cancelling delivery must never imply that an already-committed action was reversed.
"""

import asyncio
from llm import stream_openai_reply, LLMProviderError

FIRST_OUTPUT_SECONDS = 12
STALL_SECONDS = 12
MAX_OUTPUT_CHARS = 10000


async def assistant_text(messages, mode="voice", tool_context=None):
    tools_active = tool_context is not None and bool(tool_context.available(messages[-1]["content"]))
    capability_notice = tool_context is not None and bool(tool_context.unavailable_notice(messages[-1]["content"]))
    source = stream_openai_reply(messages, mode, tool_context=tool_context) if tools_active or capability_notice else stream_openai_reply(messages, mode)
    chars = 0
    try:
        while True:
            try:
                # Tool orchestration owns separate model/provider/permission and
                # total deadlines; the old text-only progress bound stays intact.
                delta = await anext(source) if tools_active else await asyncio.wait_for(
                    anext(source), FIRST_OUTPUT_SECONDS if chars == 0 else STALL_SECONDS)
            except StopAsyncIteration:
                break
            except TimeoutError:
                raise LLMProviderError("Model progress deadline exceeded.") from None
            chars += len(delta)
            if chars > MAX_OUTPUT_CHARS:
                raise LLMProviderError("Response bound exceeded.")
            yield delta
        if not chars:
            raise LLMProviderError("Empty response.")
    finally:
        await source.aclose()
