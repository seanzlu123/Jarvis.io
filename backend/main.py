from fastapi import FastAPI, File, HTTPException, Request, Response, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator
from dotenv import load_dotenv
from typing import Literal

from tts import TTSConfigurationError, TTSSynthesisError, synthesize_speech
from stt import STTConfigurationError, STTTranscriptionError, transcribe_speech
from voice_personas import VoicePersonaId
from response_policy import ChatMode
from latency import ProviderTimingMiddleware, provider_span
from llm import ChatMessage, LLMConfigurationError, LLMProviderError, generate_reply
from voice_v2 import router as voice_v2_router
from voice_v3 import router as voice_v3_router
from auth import PrivateAccessMiddleware, origins, enroll
from starlette.concurrency import run_in_threadpool
from developer_auth import MAX_PASSCODE_BYTES, developer_access
from private_login import MAX_PASSPHRASE_BYTES, private_login, refresh_access
from personal_api import router as personal_router
from personal_store import DataError
from fastapi.exceptions import RequestValidationError
from fastapi.exception_handlers import request_validation_exception_handler

#Load environment variables from .env file
load_dotenv()

# Create the Jarvis backend application object.
app = FastAPI()
app.include_router(voice_v2_router)
app.include_router(voice_v3_router)
app.include_router(personal_router)


@app.exception_handler(RequestValidationError)
async def safe_personal_validation(request: Request, error: RequestValidationError):
    if request.url.path.startswith(("/conversations", "/brain/", "/tasks")) or request.url.path == "/chat":
        fields = {"body", "path", "query", "id", "message", "history", "role", "content", "mode", "conversation_id", "turn_key",
                  "title", "archived", "kind", "text", "pinned", "notes", "due_at", "due_text", "priority", "status", "limit", "offset", "newest_first"}
        return JSONResponse({"detail": [{"loc": [part if type(part) is int or part in fields else "field" for part in item["loc"]],
                    "type": item["type"], "msg": "Invalid request."} for item in error.errors()]}, status_code=422)
    return await request_validation_exception_handler(request, error)
app.add_middleware(ProviderTimingMiddleware)
app.add_middleware(PrivateAccessMiddleware)

# Allow the local Expo web app to call this development backend.
app.add_middleware(
    CORSMiddleware,
    allow_origins=origins(),
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["X-Jarvis-Trace-Id", "Server-Timing"],
)

# Return a simple JSON response so we can verify the backend is running.
@app.get("/health")
def health():
    return {"status": "ok"}


class EnrollmentRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    code: str = Field(min_length=1, max_length=3500)


@app.post("/auth/enroll")
def private_enrollment(request: EnrollmentRequest):
    return JSONResponse(enroll(request.code), headers={"Cache-Control": "no-store"})


@app.get("/auth/capabilities")
def authentication_capabilities(request: Request):
    try:
        developer_access(request.scope)
        available = True
    except HTTPException:
        available = False
    return JSONResponse({"developer_login": available}, headers={"Cache-Control": "no-store"})


async def private_credential(request: Request, name: str, maximum: int) -> str:
    # Validation errors must never echo submitted passphrases/device tokens.
    try:
        payload = await request.json()
        if (not isinstance(payload, dict) or set(payload) != {name}
                or not isinstance(payload[name], str)
                or not 1 <= len(payload[name].encode("utf-8")) <= maximum):
            raise ValueError()
        return payload[name]
    except (ValueError, TypeError, UnicodeError):
        raise HTTPException(401, "Private access could not be verified.") from None


@app.post("/auth/private-login")
async def private_sign_in(request: Request):
    code = await private_credential(request, "code", MAX_PASSPHRASE_BYTES)
    result = await run_in_threadpool(private_login, code)
    return JSONResponse(result, headers={"Cache-Control": "no-store"})


@app.post("/auth/refresh")
async def private_refresh(request: Request):
    token = await private_credential(request, "device_token", 3500)
    result = refresh_access(token)
    return JSONResponse(result, headers={"Cache-Control": "no-store"})


@app.post("/auth/developer")
async def developer_sign_in(request: Request):
    access = developer_access(request.scope)
    # Pydantic's default validation errors include submitted input. Parse this
    # credential body explicitly so malformed secrets never enter error output.
    try:
        payload = await request.json()
        if not isinstance(payload, dict) or set(payload) != {"passcode"} or not isinstance(payload["passcode"], str):
            raise ValueError()
        if not 1 <= len(payload["passcode"].encode("utf-8")) <= MAX_PASSCODE_BYTES:
            raise ValueError()
    except (ValueError, TypeError, UnicodeError):
        raise HTTPException(400, "Enter a valid developer passcode.") from None
    result = await run_in_threadpool(access.login, payload["passcode"])
    return JSONResponse(result, headers={"Cache-Control": "no-store"})


MAX_HISTORY_MESSAGES = 12
MAX_HISTORY_INPUT_MESSAGES = 24
MAX_HISTORY_CONTENT_CHARS = 2_000
MAX_HISTORY_TOTAL_CHARS = 12_000


class HistoryMessage(BaseModel):
    model_config = ConfigDict(extra="forbid")
    role: Literal["user", "assistant"]
    content: str = Field(min_length=1, max_length=MAX_HISTORY_CONTENT_CHARS)


class ChatRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    message: str = Field(min_length=1, max_length=2000)
    # Older clients remain text-mode. Only validated modality selects policy.
    mode: ChatMode = "text"
    conversation_id: str | None = Field(default=None, pattern=r"^[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$")
    turn_key: str | None = Field(default=None, min_length=8, max_length=80, pattern=r"^[A-Za-z0-9_-]+$")
    history: list[HistoryMessage] = Field(
        default_factory=list,
        max_length=MAX_HISTORY_INPUT_MESSAGES,
    )

    @field_validator("history", mode="after")
    @classmethod
    def keep_recent_history(
        cls, history: list[HistoryMessage]
    ) -> list[HistoryMessage]:
        return history[-MAX_HISTORY_MESSAGES:]

    @model_validator(mode="after")
    def enforce_history_size(self):
        if bool(self.conversation_id) != bool(self.turn_key):
            raise ValueError("Conversation id and independent turn key must be supplied together")
        if sum(len(message.content) for message in self.history) > MAX_HISTORY_TOTAL_CHARS:
            raise ValueError("Conversation history is too large.")
        return self


class TTSRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    text: str = Field(min_length=1, max_length=5000)
    persona_id: VoicePersonaId | None = None


@app.post("/chat")
async def chat(request: ChatRequest, http: Request):
    try:
        if request.conversation_id:
            from personal_turn import typed_reply
            return {"response": await typed_reply(http.state.principal, request)}
        messages: list[ChatMessage] = [
            {"role": message.role, "content": message.content}
            for message in request.history
        ]
        # The current message is separate from prior history and appended once.
        messages.append({"role": "user", "content": request.message})

        with provider_span("llm"):
            reply = await run_in_threadpool(generate_reply, messages, request.mode)
        if len(reply) > 10000:
            raise LLMProviderError("Response bound exceeded.")

        # Keep the existing frontend response contract unchanged.
        return {"response": reply}
    except DataError as error:
        raise HTTPException(error.status, detail=error.code) from None
    except LLMConfigurationError:
        raise HTTPException(
            status_code=503,
            detail="Jarvis language generation is not configured on this server.",
        ) from None
    except LLMProviderError:
        # Do not expose provider errors, API keys, or internal details.
        raise HTTPException(
            status_code=502,
            detail="Jarvis could not get a response.",
        ) from None


@app.post("/tts")
def tts(request: TTSRequest):
    """Synthesize a completed Jarvis reply and return playable MP3 bytes."""
    try:
        audio = synthesize_speech(request.text, request.persona_id)
        return Response(content=audio, media_type="audio/mpeg")
    except TTSConfigurationError:
        raise HTTPException(
            status_code=503,
            detail="Jarvis speech is not configured on this server.",
        ) from None
    except TTSSynthesisError:
        raise HTTPException(
            status_code=502,
            detail="Jarvis could not generate speech.",
        ) from None


@app.post("/stt")
def stt(file: UploadFile = File(...)):
    """Transcribe one recorded utterance and return the provider-neutral result."""
    try:
        transcript = transcribe_speech(
            file.file.read(3 * 1024 * 1024 + 1),
            file.filename or "recording",
            file.content_type or "application/octet-stream",
        )
        return {"transcript": transcript}
    except STTConfigurationError:
        raise HTTPException(
            status_code=503,
            detail="Jarvis speech recognition is not configured on this server.",
        ) from None
    except STTTranscriptionError:
        raise HTTPException(
            status_code=502,
            detail="Jarvis could not transcribe the recording.",
        ) from None
