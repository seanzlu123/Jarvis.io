"""Text/context orchestration; audio delivery and action execution are separate.

No actions are implemented. Cancelling delivery must never imply that a future
already-executed action was reversed.
"""

import asyncio
from llm import stream_openai_reply, LLMProviderError

FIRST_OUTPUT_SECONDS = 12
STALL_SECONDS = 12
MAX_OUTPUT_CHARS = 10000


async def assistant_text(messages, mode="voice"):
    source = stream_openai_reply(messages, mode)
    chars = 0
    try:
        while True:
            try:
                delta = await asyncio.wait_for(
                    anext(source), FIRST_OUTPUT_SECONDS if chars == 0 else STALL_SECONDS
                )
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
