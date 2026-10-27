"""One bounded foreground-context request tied to all four turn identities."""
import asyncio
import time
from typing import Annotated, Literal
from uuid import uuid4

from pydantic import Field

from .models import LocationReply, StrictModel
from .registry import LOCATION_SECONDS


class ClientTurnIdentity(StrictModel):
    session_epoch: int = Field(ge=1, le=9007199254740991)
    utterance_id: int = Field(ge=1, le=9007199254740991)
    commit_sequence: int = Field(ge=1, le=9007199254740991)
    generation_id: int = Field(ge=1, le=9007199254740991)


class ContextResponse(ClientTurnIdentity):
    type: Literal["context.result"]
    request_id: str = Field(pattern=r"^[a-f0-9]{32}$")
    result: LocationReply


class PlaceReferences(ClientTurnIdentity):
    type: Literal["tool.references"]
    refs: list[Annotated[str, Field(pattern=r"^place_[a-f0-9]{16}$")]] = Field(max_length=4)


class LocationBridge:
    def __init__(self, identity: dict, send):
        self.identity = identity
        self.send = send
        self.request_id = uuid4().hex
        self.future = None

    async def request(self):
        self.future = asyncio.get_running_loop().create_future()
        started = time.monotonic()
        try:
            await self.send({"type": "context.request", **self.identity, "request_id": self.request_id, "capability": "location"})
            async with asyncio.timeout(LOCATION_SECONDS):
                while True:
                    done, _ = await asyncio.wait({self.future}, timeout=5)
                    if done:
                        return self.future.result()
                    await self.send({"type": "progress", **self.identity, "stage": "location_waiting", "server_elapsed_ms": None})
        except TimeoutError:
            return LocationReply(status="timeout", fix=None, location=None)
        finally:
            self.future.cancel()
            self.future = None
            await self.send({"type": "context.closed", **self.identity, "request_id": self.request_id,
                "duration_ms": round((time.monotonic() - started) * 1000, 1)})

    def resolve(self, message: ContextResponse):
        if self.future is None or self.future.done() or message.request_id != self.request_id:
            return  # A stale completion must not affect a newer request.
        if any(getattr(message, key) != value for key, value in self.identity.items()):
            return
        self.future.set_result(message.result)
