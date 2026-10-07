"""Request-local, content-free provider timings. No logging or analytics service."""

from contextlib import contextmanager
from contextvars import ContextVar
import math
import re
from time import perf_counter
from typing import Literal

_timings: ContextVar[dict[str, float] | None] = ContextVar("jarvis_timings", default=None)
_trace_id = re.compile(rb"jv-[a-f0-9]{32}")


@contextmanager
def provider_span(stage: Literal["stt", "llm", "tts"]):
    timings = _timings.get()
    if timings is None:
        yield
        return
    try:
        started = perf_counter()
    except Exception:
        started = None
    try:
        yield
    finally:
        # Preserve the original return/exception even if telemetry fails.
        try:
            if started is not None:
                elapsed = (perf_counter() - started) * 1000
                if math.isfinite(elapsed) and elapsed >= 0:
                    timings[f"{stage}_provider"] = elapsed
        except Exception:
            pass


class ProviderTimingMiddleware:
    """Pure ASGI: does not consume, buffer, or change request/response bodies.

    The mutable timing dictionary is request-local and propagates into FastAPI's
    sync worker context. No global 'current turn', so concurrent users cannot mix.
    Untraced/invalid-ID requests retain their original behavior and body contract.
    """

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or scope.get("path") not in ("/stt", "/chat", "/tts"):
            return await self.app(scope, receive, send)
        ids = [value for key, value in scope["headers"] if key.lower() == b"x-jarvis-trace-id"]
        if len(ids) != 1 or not _trace_id.fullmatch(ids[0]):
            return await self.app(scope, receive, send)
        timings: dict[str, float] = {}
        token = _timings.set(timings)

        async def timed_send(message):
            if message["type"] == "http.response.start":
                try:
                    headers = list(message.get("headers", []))
                    headers.append((b"x-jarvis-trace-id", ids[0]))
                    if timings:
                        value = ", ".join(f"{name};dur={ms:.3f}" for name, ms in timings.items())
                        headers.append((b"server-timing", value.encode("ascii")))
                    message = {**message, "headers": headers}
                except Exception:
                    pass
            await send(message)

        try:
            await self.app(scope, receive, timed_send)
        finally:
            _timings.reset(token)
