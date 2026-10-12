"""Provider-neutral Jarvis Voice Session V2 WebSocket protocol."""

import asyncio
import base64
import logging
import os
from dataclasses import dataclass, field
from time import perf_counter
from typing import Annotated, Literal
from uuid import uuid4

import httpx
from fastapi import APIRouter, HTTPException, Response, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, TypeAdapter, ValidationError, model_validator

from llm import (
    ChatMessage,
    LLMConfigurationError,
    LLMProviderError,
    stream_openai_reply,
    v2_model,
)
from speech_chunker import SpeechPhraseChunker
from streaming_tts import (
    StreamingTTSConfigurationError,
    StreamingTTSError,
    synthesize_phrase_streaming,
)
from voice_personas import VoicePersonaId
from auth import authenticate_socket, charge, work_slot

router = APIRouter()
logger = logging.getLogger("jarvis.voice_v2.audio")

MAX_HISTORY_MESSAGES = 12
MAX_HISTORY_CONTENT_CHARS = 2_000
MAX_HISTORY_TOTAL_CHARS = 12_000


def _log_audio(stage: str, **metadata: object) -> None:
    if os.getenv("JARVIS_V2_AUDIO_DIAGNOSTICS", "").lower() != "true":
        return
    fields = " ".join(f"{key}={value}" for key, value in metadata.items())
    logger.info("[voice-v2:audio] stage=%s %s", stage, fields)


class V2HistoryMessage(BaseModel):
    model_config = ConfigDict(extra="forbid")
    role: Literal["user", "assistant"]
    content: str = Field(min_length=1, max_length=MAX_HISTORY_CONTENT_CHARS)


class SessionStart(BaseModel):
    model_config = ConfigDict(extra="forbid")
    type: Literal["session.start"]
    persona_id: VoicePersonaId


class UserTurn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    type: Literal["user_turn"]
    turn_id: int = Field(ge=1)
    generation_id: int = Field(ge=1)
    transcript: str = Field(min_length=1, max_length=2_000)
    history: list[V2HistoryMessage] = Field(default_factory=list, max_length=24)
    completion_class: Literal["COMPLETE", "NEUTRAL", "LIKELY_INCOMPLETE"]
    adaptive_threshold_ms: int = Field(ge=0, le=10_000)
    commit_reason: Literal["adaptive_threshold", "hard_max", "manual"]

    @model_validator(mode="after")
    def validate_history(self):
        self.history = self.history[-MAX_HISTORY_MESSAGES:]
        if sum(len(message.content) for message in self.history) > MAX_HISTORY_TOTAL_CHARS:
            raise ValueError("Conversation history is too large.")
        return self


class CancelTurn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    type: Literal["cancel_turn"]
    turn_id: int = Field(ge=1)
    generation_id: int = Field(ge=1)
    reason: Literal["late_continuation", "stop", "interruption", "superseded"]


class SessionStop(BaseModel):
    model_config = ConfigDict(extra="forbid")
    type: Literal["session.stop"]


ClientEvent = Annotated[
    SessionStart | UserTurn | CancelTurn | SessionStop,
    Field(discriminator="type"),
]
client_event_adapter = TypeAdapter(ClientEvent)


@dataclass
class VoiceSession:
    session_id: str
    persona_id: VoicePersonaId
    principal: str = ""
    active_turn_id: int = 0
    active_generation_id: int = 0
    active_task: asyncio.Task[None] | None = None
    segments: dict[tuple[int, int], bytes] = field(default_factory=dict)


_sessions: dict[str, VoiceSession] = {}


def _milliseconds_since(started: float) -> float:
    return round((perf_counter() - started) * 1_000, 1)


async def _send_error(
    websocket: WebSocket,
    code: str,
    message: str,
    *,
    recoverable: bool,
    failure_stage: str | None = None,
    turn_id: int | None = None,
    generation_id: int | None = None,
) -> None:
    payload: dict[str, object] = {
        "type": "error",
        "code": code,
        "message": message,
        "recoverable": recoverable,
    }
    if failure_stage is not None:
        payload["failure_stage"] = failure_stage
    if turn_id is not None:
        payload["turn_id"] = turn_id
    if generation_id is not None:
        payload["generation_id"] = generation_id
    await websocket.send_json(payload)


async def _cancel_active(
    session: VoiceSession,
    websocket: WebSocket,
    *,
    notify: bool,
    reason: str,
) -> None:
    task = session.active_task
    cancelled_turn = session.active_turn_id
    cancelled_generation = session.active_generation_id
    if task is not None and not task.done():
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
    session.active_task = None
    session.segments = {
        key: value
        for key, value in session.segments.items()
        if key[0] != cancelled_turn
    }
    if notify and cancelled_turn:
        await websocket.send_json(
            {
                "type": "turn.cancelled",
                "turn_id": cancelled_turn,
                "generation_id": cancelled_generation,
                "reason": reason,
            }
        )


async def _supervised_deltas(source, worker):
    """Compatibility protocol also observes sibling failure while awaiting tokens."""
    pending = None
    try:
        while True:
            pending = asyncio.create_task(anext(source))
            done, _ = await asyncio.wait({pending, worker}, timeout=12, return_when=asyncio.FIRST_COMPLETED)
            if not done:
                raise LLMProviderError("Model progress deadline exceeded.")
            if worker in done:
                worker.result()
                raise StreamingTTSError("TTS ended before model completion.")
            try:
                yield pending.result()
            except StopAsyncIteration:
                return
    finally:
        if pending:
            pending.cancel()
            await asyncio.gather(pending, return_exceptions=True)
        await source.aclose()


async def _generate_turn(
    websocket: WebSocket,
    session: VoiceSession,
    event: UserTurn,
) -> None:
    turn_started = perf_counter()
    llm_started = perf_counter()
    llm_first_delta_ms: float | None = None
    llm_completed_ms: float | None = None
    tts_first_text_ms: float | None = None
    tts_first_audio_ms: float | None = None
    tts_provider_first_byte_ms: float | None = None
    response_chars = 0
    chunker = SpeechPhraseChunker()
    phrase_queue: asyncio.Queue[str | None] = asyncio.Queue(maxsize=8)
    segment_count = 0

    async def tts_worker() -> None:
        nonlocal segment_count, tts_first_text_ms, tts_first_audio_ms
        nonlocal tts_provider_first_byte_ms
        while True:
            phrase = await phrase_queue.get()
            if phrase is None:
                return
            if tts_first_text_ms is None:
                tts_first_text_ms = _milliseconds_since(turn_started)
            _log_audio(
                "tts_phrase_synthesis_started",
                turn_id=event.turn_id,
                generation_id=event.generation_id,
                next_segment_id=segment_count + 1,
                phrase_chars=len(phrase),
            )
            async with asyncio.timeout(12):
                streamed = await synthesize_phrase_streaming(phrase, session.persona_id)
            if tts_first_audio_ms is None:
                tts_first_audio_ms = _milliseconds_since(turn_started)
                tts_provider_first_byte_ms = round(streamed.first_byte_ms, 1)
            _log_audio(
                "tts_first_byte_received",
                turn_id=event.turn_id,
                generation_id=event.generation_id,
                next_segment_id=segment_count + 1,
                provider_first_byte_ms=round(streamed.first_byte_ms, 1),
            )
            segment_count += 1
            if segment_count > 64 or sum(map(len, session.segments.values())) + len(streamed.audio) > 4 * 1024 * 1024:
                raise StreamingTTSError("Audio bound exceeded.")
            session.segments[(event.turn_id, segment_count)] = streamed.audio
            _log_audio(
                "segment_stored",
                turn_id=event.turn_id,
                generation_id=event.generation_id,
                segment_id=segment_count,
                audio_bytes=len(streamed.audio),
            )
            await websocket.send_json(
                {
                    "type": "assistant.audio_stream_ready",
                    "turn_id": event.turn_id,
                    "generation_id": event.generation_id,
                    "segment_id": segment_count,
                    "audio_url": (
                        f"/voice/v2/audio/{session.session_id}/"
                        f"{event.turn_id}/{segment_count}"
                    ),
                    "audio_base64": base64.b64encode(streamed.audio).decode("ascii"),
                    "audio_byte_length": len(streamed.audio),
                    "media_type": "audio/mpeg",
                    "playback_strategy": "completed_phrase_segments",
                }
            )
            _log_audio(
                "audio_stream_ready_sent",
                turn_id=event.turn_id,
                generation_id=event.generation_id,
                segment_id=segment_count,
                audio_bytes=len(streamed.audio),
                transport="websocket_base64_with_https_fallback",
            )

    async def queue_phrase(phrase: str, *, final: bool) -> None:
        _log_audio(
            "speech_chunk_emitted",
            turn_id=event.turn_id,
            generation_id=event.generation_id,
            phrase_chars=len(phrase),
            final=final,
        )
        await phrase_queue.put(phrase)

    worker = asyncio.create_task(tts_worker())
    try:
        messages: list[ChatMessage] = [
            {"role": message.role, "content": message.content}
            for message in event.history
        ]
        messages.append({"role": "user", "content": event.transcript})
        await websocket.send_json(
            {
                "type": "assistant.generation_started",
                "turn_id": event.turn_id,
                "generation_id": event.generation_id,
                "metrics": {"turn_commit_to_request_ms": _milliseconds_since(turn_started)},
            }
        )

        async for delta in _supervised_deltas(stream_openai_reply(messages, "voice"), worker):
            if llm_first_delta_ms is None:
                llm_first_delta_ms = _milliseconds_since(llm_started)
            response_chars += len(delta)
            if worker.done():
                worker.result()  # Observe a failed sibling even before LLM EOF.
            if response_chars > 10000:
                raise LLMProviderError("Response bound exceeded.")
            await websocket.send_json(
                {
                    "type": "assistant.text.delta",
                    "turn_id": event.turn_id,
                    "generation_id": event.generation_id,
                    "delta": delta,
                }
            )
            for phrase in chunker.feed(delta):
                await queue_phrase(phrase, final=False)

        if response_chars == 0:
            raise LLMProviderError("OpenAI returned an empty streaming response.")
        llm_completed_ms = _milliseconds_since(llm_started)
        for phrase in chunker.finish():
            await queue_phrase(phrase, final=True)
        await phrase_queue.put(None)
        await websocket.send_json(
            {
                "type": "assistant.text.done",
                "turn_id": event.turn_id,
                "generation_id": event.generation_id,
                "response_chars": response_chars,
            }
        )
        await worker
        await websocket.send_json(
            {
                "type": "assistant.done",
                "turn_id": event.turn_id,
                "generation_id": event.generation_id,
                "segment_count": segment_count,
                "metrics": {
                    "llm_ttft_ms": llm_first_delta_ms,
                    "llm_total_ms": llm_completed_ms,
                    "tts_first_text_ms": tts_first_text_ms,
                    "tts_first_audio_ms": tts_first_audio_ms,
                    "tts_first_byte_ms": tts_provider_first_byte_ms,
                    "tts_provider_first_byte_ms": tts_provider_first_byte_ms,
                    "post_commit_audio_ready_ms": tts_first_audio_ms,
                },
                "turn_metadata": {
                    "completion_class": event.completion_class,
                    "adaptive_threshold_ms": event.adaptive_threshold_ms,
                    "commit_reason": event.commit_reason,
                },
            }
        )
    except asyncio.CancelledError:
        worker.cancel()
        await asyncio.gather(worker, return_exceptions=True)
        raise
    except (LLMConfigurationError, StreamingTTSConfigurationError):
        worker.cancel()
        await asyncio.gather(worker, return_exceptions=True)
        await _send_error(
            websocket,
            "voice_provider_not_configured",
            "Jarvis Voice V2 is not fully configured on this server.",
            recoverable=True,
            failure_stage="provider_configuration",
            turn_id=event.turn_id,
            generation_id=event.generation_id,
        )
    except LLMProviderError:
        worker.cancel()
        await asyncio.gather(worker, return_exceptions=True)
        await _send_error(
            websocket,
            "voice_provider_failed",
            "Jarvis could not complete this voice turn.",
            recoverable=True,
            failure_stage="llm_provider",
            turn_id=event.turn_id,
            generation_id=event.generation_id,
        )
    except StreamingTTSError:
        worker.cancel()
        await asyncio.gather(worker, return_exceptions=True)
        _log_audio(
            "tts_synthesis_failed",
            turn_id=event.turn_id,
            generation_id=event.generation_id,
            failure_stage="tts_provider",
        )
        await _send_error(
            websocket,
            "voice_provider_failed",
            "Jarvis could not complete this voice turn.",
            recoverable=True,
            failure_stage="tts_provider",
            turn_id=event.turn_id,
            generation_id=event.generation_id,
        )
    except Exception:
        worker.cancel()
        await asyncio.gather(worker, return_exceptions=True)
        await _send_error(
            websocket,
            "voice_turn_failed",
            "Jarvis could not complete this voice turn.",
            recoverable=True,
            failure_stage="voice_turn",
            turn_id=event.turn_id,
            generation_id=event.generation_id,
        )


@router.post("/voice/v2/scribe-token")
async def create_scribe_token():
    api_key = os.getenv("ELEVENLABS_API_KEY")
    if not api_key:
        raise HTTPException(
            status_code=503,
            detail="Jarvis realtime speech recognition is not configured.",
        )
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            response = await client.post(
                "https://api.elevenlabs.io/v1/single-use-token/realtime_scribe",
                headers={"xi-api-key": api_key},
            )
        response.raise_for_status()
        token = response.json().get("token")
        if not isinstance(token, str) or not token:
            raise ValueError("Missing single-use token")
        return JSONResponse(
            {"token": token, "expires_in_seconds": 900},
            headers={"Cache-Control": "no-store"},
        )
    except Exception:
        raise HTTPException(
            status_code=502,
            detail="Jarvis could not prepare realtime speech recognition.",
        ) from None


@router.get("/voice/v2/audio/{session_id}/{turn_id}/{segment_id}")
def get_audio_segment(session_id: str, turn_id: int, segment_id: int, request: Request):
    _log_audio(
        "audio_get_requested",
        session_id=session_id,
        turn_id=turn_id,
        segment_id=segment_id,
    )
    session = _sessions.get(session_id)
    audio = session.segments.get((turn_id, segment_id)) if session and session.principal == request.state.principal else None
    if audio is None:
        _log_audio(
            "audio_get_404",
            session_id=session_id,
            turn_id=turn_id,
            segment_id=segment_id,
        )
        raise HTTPException(status_code=404, detail="Audio segment is unavailable.")
    _log_audio(
        "audio_get_success",
        session_id=session_id,
        turn_id=turn_id,
        segment_id=segment_id,
        audio_bytes=len(audio),
    )
    return Response(
        content=audio,
        media_type="audio/mpeg",
        headers={"Cache-Control": "no-store"},
    )


@router.websocket("/voice/v2")
async def voice_v2(websocket: WebSocket):
    try:
        principal = await authenticate_socket(websocket)
    except HTTPException:
        return
    connected_at = perf_counter()
    try:
        async with work_slot(principal, 1):
            session: VoiceSession | None = None
            try:
                while True:
                    remaining = min(1200 - (perf_counter() - connected_at), websocket.state.auth_expires - __import__('time').time())
                    if remaining <= 0:
                        await websocket.close(code=1008)
                        return
                    raw = await asyncio.wait_for(websocket.receive_text(), min(100, remaining))
                    if len(raw.encode()) > 65536:
                        await websocket.close(code=1009)
                        return
                    raw_event = __import__('json').loads(raw)
                    try:
                        event = client_event_adapter.validate_python(raw_event)
                    except ValidationError:
                        await _send_error(
                            websocket,
                            "invalid_event",
                            "The Voice V2 event was invalid.",
                            recoverable=True,
                        )
                        continue

                    if isinstance(event, SessionStart):
                        if session is not None:
                            await _send_error(
                                websocket,
                                "session_already_started",
                                "This Voice V2 session is already started.",
                                recoverable=True,
                            )
                            continue
                        try:
                            v2_model()
                        except LLMConfigurationError:
                            await _send_error(
                                websocket,
                                "voice_provider_not_configured",
                                "Jarvis Voice V2 is not fully configured on this server.",
                                recoverable=False,
                            )
                            continue
                        session = VoiceSession(uuid4().hex, event.persona_id, principal=principal)
                        _sessions[session.session_id] = session
                        await websocket.send_json(
                            {
                                "type": "session.ready",
                                "session_id": session.session_id,
                                "protocol_version": 2,
                                "playback_strategy": "completed_phrase_segments",
                            }
                        )
                        continue

                    if session is None:
                        await _send_error(
                            websocket,
                            "session_not_started",
                            "Start the Voice V2 session first.",
                            recoverable=True,
                        )
                        continue

                    if isinstance(event, UserTurn):
                        charge(principal)
                        if (
                            event.turn_id <= session.active_turn_id
                            or event.generation_id <= session.active_generation_id
                        ):
                            await _send_error(
                                websocket,
                                "stale_turn",
                                "The Voice V2 turn is stale.",
                                recoverable=True,
                            )
                            continue
                        await _cancel_active(
                            session,
                            websocket,
                            notify=False,
                            reason="superseded",
                        )
                        session.active_turn_id = event.turn_id
                        session.active_generation_id = event.generation_id
                        session.active_task = asyncio.create_task(
                            _generate_turn(websocket, session, event)
                        )
                        continue

                    if isinstance(event, CancelTurn):
                        if (
                            event.turn_id == session.active_turn_id
                            and event.generation_id == session.active_generation_id
                        ):
                            await _cancel_active(
                                session,
                                websocket,
                                notify=True,
                                reason=event.reason,
                            )
                        continue

                    if isinstance(event, SessionStop):
                        await _cancel_active(
                            session,
                            websocket,
                            notify=False,
                            reason="stop",
                        )
                        await websocket.close(code=1000)
                        return
            except (WebSocketDisconnect, TimeoutError):
                pass
            finally:
                if session is not None:
                    await _cancel_active(
                        session,
                        websocket,
                        notify=False,
                        reason="stop",
                    )
                    _sessions.pop(session.session_id, None)
    except HTTPException:
        try:
            await websocket.close(code=1008)
        except Exception:
            pass
