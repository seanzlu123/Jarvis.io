"""Shared typed entry point; voice uses the same PersonalTurn and tool context."""
import asyncio
from assistant_service import assistant_text
from personal_store import sensitive
from personal_tools import PersonalTurn, explicit_remember
from tools_v0.registry import ToolContext, ToolMemory

SECRET_REFUSAL = "I can’t store passwords, keys, login codes, or other secrets in your Personal Brain."


async def typed_reply(principal, request):
    personal = await asyncio.to_thread(PersonalTurn, principal, request.conversation_id, request.turn_key, request.message, request.mode)
    if personal.prior_reply:
        return personal.prior_reply
    async def emit(*args, **kwargs):
        pass
    async def location():
        from tools_v0.models import LocationReply
        return LocationReply(status="unavailable")
    context = ToolContext(principal, ToolMemory(), emit, location, personal)
    try:
        if sensitive(request.message) and explicit_remember(request.message):
            reply = SECRET_REFUSAL
        else:
            reply = "".join([part async for part in assistant_text(personal.history + [{"role": "user", "content": request.message}], request.mode, tool_context=context)])
        await personal.complete(reply)
        return reply
    finally:
        await context.close()
