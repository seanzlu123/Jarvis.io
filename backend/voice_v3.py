"""Foundation protocol: bounded text/audio delivery; no HTTP audio storage.

v2 remains an explicit old-client compatibility endpoint. v3 negotiates file
rollback or experimental PCM; neither mode relies on process affinity.
"""

import asyncio
import base64
import json
import logging
import os
import time
from uuid import uuid4
from contextlib import suppress
from typing import Literal

from fastapi import APIRouter, WebSocket, WebSocketDisconnect, HTTPException
from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator
from auth import authenticate_socket, work_slot, charge
from assistant_service import assistant_text
from speech_chunker import SpeechPhraseChunker
from streaming_tts import synthesize_phrase_streaming
from progressive_tts import progressive_pcm
from voice_personas import VoicePersonaId
from llm import v2_model, LLMConfigurationError
from tools_v0.registry import ToolContext, ToolMemory
from tools_v0.device_context import ContextResponse, LocationBridge, PlaceReferences
from personal_store import DataError, sensitive
from personal_tools import PersonalTurn, explicit_remember

router = APIRouter()
logger = logging.getLogger("jarvis.foundation")
if not logger.handlers:
    logger.addHandler(logging.StreamHandler())
logger.setLevel(logging.INFO)
logger.propagate = False
SESSION_SECONDS = 1200
TURN_SECONDS = 90
MAX_EVENT_BYTES = 65536


class Start(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    type: Literal["session.start"]
    persona_id: VoicePersonaId
    output: Literal["completed_mp3", "pcm_24000"] = "completed_mp3"


class History(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    role: Literal["user", "assistant"]
    content: str = Field(min_length=1, max_length=2000)


class Turn(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    type: Literal["user_turn", "audio_retry"]
    session_epoch: int = Field(ge=1, le=9007199254740991)
    utterance_id: int = Field(ge=1, le=9007199254740991)
    commit_sequence: int = Field(ge=1, le=9007199254740991)
    generation_id: int = Field(ge=1, le=9007199254740991)
    transcript: str = Field(min_length=1, max_length=2000)
    history: list[History] = Field(default_factory=list, max_length=12)
    mode: Literal["voice", "text"] = "voice"
    speak: bool = True
    response: str | None = Field(default=None, max_length=10000)
    conversation_id: str | None = Field(default=None, pattern=r"^[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$")
    turn_key: str | None = Field(default=None, min_length=8, max_length=80, pattern=r"^[A-Za-z0-9_-]+$")

    @model_validator(mode="after")
    def persistence_identity(self):
        if bool(self.conversation_id) != bool(self.turn_key):
            raise ValueError("Independent conversation and turn identifiers must be supplied together")
        return self


def identity(turn):
    return {
        key: getattr(turn, key)
        for key in ("session_epoch", "utterance_id", "commit_sequence", "generation_id")
    }


async def generate(turn: Turn, persona, output, send, acknowledgements: asyncio.Queue, tool_context=None):
    started = time.monotonic()
    trace_id = uuid4().hex
    phrases: asyncio.Queue[str | None] = asyncio.Queue(maxsize=8)
    outcome = "transport_failed"
    sequence = 0
    bytes_sent = 0
    outstanding: dict[int, float] = {}

    async def event(kind, **fields):
        await send({"type": kind, **identity(turn), **fields})

    async def progress(stage):
        await event(
            "progress",
            stage=stage,
            server_trace_id=trace_id,
            server_elapsed_ms=round((time.monotonic() - started) * 1000, 1),
        )

    async def publish(audio: bytes, pcm: bool):
        nonlocal sequence, bytes_sent
        duration = len(audio) / 48000 if pcm else 0
        # PCM acknowledgments mean native buffers consumed, not merely received.
        while pcm and sum(outstanding.values()) + duration > 1.5:
            async with asyncio.timeout(8):
                ack = await acknowledgements.get()
            if ack in outstanding:
                del outstanding[ack]
        sequence += 1
        bytes_sent += len(audio)
        if bytes_sent > 4 * 1024 * 1024 or len(audio) > 384000:
            raise ValueError("audio_bound")
        if pcm:
            outstanding[sequence] = duration
        await event(
            "audio",
            audio_sequence=sequence,
            encoding="pcm_s16le" if pcm else "mp3",
            sample_rate=24000 if pcm else 44100,
            channels=1,
            frames=len(audio) // 2 if pcm else None,
            audio_base64=base64.b64encode(audio).decode("ascii"),
            audio_bytes=len(audio),
        )
        await progress("audio_sent")

    async def speech():
        first_audio = True
        if output == "pcm_24000":
            async for audio in progressive_pcm(
                phrases, persona, lambda: progress("tts_connected")
            ):
                if first_audio:
                    await progress("tts_audio_usable")
                    first_audio = False
                await publish(audio, True)
        else:
            # Explicit rollback: completed per-phrase MP3, not progressive output.
            while True:
                phrase = await phrases.get()
                if phrase is None:
                    return
                await progress("tts_request_started")
                async with asyncio.timeout(12):
                    result = await synthesize_phrase_streaming(phrase, persona)
                if first_audio:
                    await progress("tts_audio_usable")
                    first_audio = False
                await event(
                    "progress",
                    stage="tts_provider_first_byte",
                    server_elapsed_ms=None,
                    provider_duration_ms=result.first_byte_ms,
                )
                await publish(result.audio, False)

    async def model():
        chunker = SpeechPhraseChunker()
        await progress("backend_turn_received")
        if turn.type == "audio_retry":
            if not turn.response or not turn.speak:
                raise ValueError("invalid_audio_retry")
            for phrase in chunker.feed(turn.response) + chunker.finish():
                await phrases.put(phrase)
        else:
            await progress("model_request_started")
            personal = getattr(tool_context, "personal", None)
            history = personal.history if personal else [m.model_dump() for m in turn.history]
            messages = history + [{"role": "user", "content": turn.transcript}]
            async def stored_or_refusal():
                from personal_turn import SECRET_REFUSAL
                yield personal.prior_reply or SECRET_REFUSAL
            source = stored_or_refusal() if personal and (personal.prior_reply or (sensitive(turn.transcript) and explicit_remember(turn.transcript))) else (assistant_text(messages, turn.mode, tool_context=tool_context) if tool_context is not None else assistant_text(messages, turn.mode))
            completed = ""
            pending = asyncio.create_task(anext(source))
            first = True
            first_phrase_started = time.monotonic()
            try:
                while True:
                    # Flush a useful word/clause boundary after 250 ms without
                    # waiting for a slow provider to produce the next delta.
                    done, _ = await asyncio.wait({pending}, timeout=0.25)
                    if not done:
                        if turn.speak:
                            for phrase in chunker.flush_waited(
                                time.monotonic() - first_phrase_started
                            ):
                                await phrases.put(phrase)
                        continue
                    try:
                        delta = pending.result()
                    except StopAsyncIteration:
                        break
                    if first:
                        await progress("model_first_delta")
                        first = False
                    await event("text.delta", delta=delta)
                    completed += delta
                    if turn.speak:
                        for phrase in chunker.feed(delta):
                            await progress("speakable_text")
                            await phrases.put(phrase)
                    pending = asyncio.create_task(anext(source))
                if personal and not await personal.complete(completed):
                    logger.info(json.dumps({"type": "persistence_write", "outcome": "unavailable", **identity(turn)}))
                await event("text.done")
                if turn.speak:
                    for phrase in chunker.finish():
                        await progress("speakable_text")
                        await phrases.put(phrase)
            finally:
                pending.cancel()
                await asyncio.gather(pending, return_exceptions=True)
                await source.aclose()
        if turn.speak:
            await phrases.put(None)

    try:
        async with asyncio.timeout(TURN_SECONDS):
            # TaskGroup cancels a stalled model immediately when its sibling TTS
            # worker fails (and vice versa); one parent owns the terminal result.
            async with asyncio.TaskGroup() as group:
                group.create_task(model())
                if turn.speak:
                    group.create_task(speech())
        await event("done", audio_count=sequence)
        outcome = "generated"
    except asyncio.CancelledError:
        with suppress(Exception):
            await event("cancelled")
        outcome = "cancelled"
        raise
    except Exception:
        await event(
            "error",
            code="turn_failed",
            message="Jarvis couldn't finish that reply. Try again.",
        )
        outcome = "failed"
    finally:
        if tool_context is not None:
            await tool_context.close()
        logger.info(
            json.dumps(
                {
                    "type": "foundation_terminal",
                    "server_trace_id": trace_id,
                    **identity(turn),
                    "outcome": outcome,
                    "server_elapsed_ms": round((time.monotonic() - started) * 1000, 1),
                    "audio_bytes": bytes_sent,
                    **({"tool_calls": tool_context.calls, "tools": tool_context.metrics, "tool_timing": tool_context.timings} if tool_context is not None else {}),
                }
            )
        )


async def prepare_and_generate(turn, persona, output, send, acknowledgements, context, principal):
    """DB work belongs to the cancellable turn, never the socket receive loop."""
    try:
        context.personal = await asyncio.wait_for(asyncio.to_thread(
            PersonalTurn, principal, turn.conversation_id, turn.turn_key, turn.transcript, turn.mode), timeout=10)
    except asyncio.CancelledError:
        await context.close()
        with suppress(Exception):
            await send({"type": "cancelled", **identity(turn)})
        raise
    except (DataError, TimeoutError) as failure:
        await context.close()
        await send({"type": "error", **identity(turn), "code": failure.code if isinstance(failure, DataError) else "persistence_unavailable",
                    "message": "This conversation could not be loaded. Try again."})
        return
    await generate(turn, persona, output, send, acknowledgements, context)


@router.websocket("/voice/v3")
async def voice_v3(websocket: WebSocket):
    try:
        principal = await authenticate_socket(websocket)
    except HTTPException:
        return
    task = None
    send_lock = asyncio.Lock()

    async def send(event):
        async with send_lock:
            async with asyncio.timeout(5):
                await websocket.send_json(event)

    started = time.monotonic()
    session = None
    active_generation = 0
    epoch = None
    acknowledgements: asyncio.Queue[int] = asyncio.Queue(maxsize=64)
    tool_memory = ToolMemory()
    location_bridge = None
    context = None
    context_identity = None
    try:
        async with work_slot(principal, 1):
            while True:
                remaining = min(
                    SESSION_SECONDS - (time.monotonic() - started),
                    websocket.state.auth_expires - time.time(),
                )
                if remaining <= 0:
                    await websocket.close(code=1008)
                    return
                async with asyncio.timeout(min(remaining, 100)):
                    raw = await websocket.receive_text()
                if len(raw.encode()) > MAX_EVENT_BYTES:
                    await websocket.close(code=1009)
                    return
                try:
                    message = json.loads(raw)
                    if not isinstance(message, dict):
                        raise ValueError()
                    kind = message.get("type")
                    if kind == "ping" and set(message) == {"type"}:
                        await send({"type": "pong"})
                        continue
                    if kind == "session.stop" and set(message) == {"type"}:
                        await websocket.close(code=1000)
                        return
                    if kind == "session.start":
                        candidate = Start.model_validate(message)
                        if session is not None:
                            raise ValueError()
                        try:
                            v2_model()
                            if not os.getenv("OPENAI_API_KEY") or not os.getenv(
                                "ELEVENLABS_API_KEY"
                            ):
                                raise LLMConfigurationError(
                                    "Provider configuration missing."
                                )
                        except LLMConfigurationError:
                            await send(
                                {
                                    "type": "session.error",
                                    "code": "provider_configuration_missing",
                                }
                            )
                            await websocket.close(code=1011)
                            return
                        session = candidate
                        await send(
                            {
                                "type": "session.ready",
                                "protocol_version": 3,
                                "output": session.output,
                            }
                        )
                        continue
                    if session is None:
                        raise ValueError()
                    if kind == "context.result":
                        response = ContextResponse.model_validate(message)
                        if location_bridge is not None:
                            location_bridge.resolve(response)
                        continue
                    if kind == "tool.references":
                        accepted = PlaceReferences.model_validate(message)
                        if context is not None and context_identity is not None and all(getattr(accepted, key) == value for key, value in context_identity.items()):
                            context.acknowledge_places(accepted.refs)
                        continue
                    if kind == "cancel" and set(message) == {"type", "generation_id"}:
                        if type(message["generation_id"]) is not int or not 1 <= message["generation_id"] <= 9007199254740991:
                            raise ValueError()
                        if message["generation_id"] == active_generation and task:
                            task.cancel()
                            await asyncio.gather(task, return_exceptions=True)
                            task = None
                        continue
                    if kind == "audio.ack" and set(message) == {
                        "type",
                        "generation_id",
                        "audio_sequence",
                    }:
                        if type(message["generation_id"]) is not int or not 1 <= message["generation_id"] <= 9007199254740991:
                            raise ValueError()
                        if message["generation_id"] == active_generation:
                            seq = message["audio_sequence"]
                            if (
                                type(seq) is not int
                                or seq < 1
                                or seq > 9007199254740991
                                or acknowledgements.full()
                            ):
                                raise ValueError()
                            acknowledgements.put_nowait(seq)
                        continue
                    turn = Turn.model_validate(message)
                    if sum(len(m.content) for m in turn.history) > 12000:
                        raise ValueError()
                    if turn.generation_id <= active_generation or (
                        epoch is not None and turn.session_epoch != epoch
                    ):
                        raise ValueError()
                    charge(principal, 60)
                    if task:
                        task.cancel()
                        await asyncio.gather(task, return_exceptions=True)
                    epoch = turn.session_epoch
                    active_generation = turn.generation_id
                    acknowledgements = asyncio.Queue(maxsize=64)
                    context = None
                    context_identity = None
                    persistent = bool(turn.conversation_id and turn.type == "user_turn")
                    if (os.getenv("JARVIS_TOOLS_ENABLED") == "true" or persistent) and turn.type == "user_turn":
                        location_bridge = LocationBridge(identity(turn), send)
                        async def tool_event(kind, _identity=identity(turn), **fields):
                            await send({"type": kind, **_identity, **fields})
                        context = ToolContext(principal, tool_memory, tool_event, location_bridge.request)
                        context_identity = identity(turn)
                    else:
                        location_bridge = None
                    task = asyncio.create_task(
                        (prepare_and_generate if persistent else generate)(
                            turn,
                            session.persona_id,
                            session.output,
                            send,
                            acknowledgements,
                            context,
                            *([principal] if persistent else []),
                        )
                    )
                except (ValidationError, ValueError, TypeError):
                    await send({"type": "protocol.error", "code": "invalid_event"})
    except (WebSocketDisconnect, TimeoutError):
        pass
    except HTTPException:
        with suppress(Exception):
            await websocket.close(code=1008)
    finally:
        if task:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        with suppress(Exception):
            await websocket.close(code=1000)
