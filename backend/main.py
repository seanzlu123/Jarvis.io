from fastapi import FastAPI, File, HTTPException, Response, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
from dotenv import load_dotenv
from google import genai

from tts import TTSConfigurationError, TTSSynthesisError, synthesize_speech
from stt import STTConfigurationError, STTTranscriptionError, transcribe_speech

#Load environment variables from .env file
load_dotenv()

#Create one reusable client for Gemini API requests.
gemini_client = genai.Client()



# Create the Jarvis backend application object.
app = FastAPI()

# Allow the local Expo web app to call this development backend.
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Return a simple JSON response so we can verify the backend is running.
@app.get("/health")
def health():
    return {"status": "ok"}


class ChatRequest(BaseModel):
    message: str = Field(min_length=1, max_length=2000)


class TTSRequest(BaseModel):
    text: str = Field(min_length=1, max_length=5000)


@app.post("/chat")
def chat(request: ChatRequest):
    try:
        #Send the user's message to Gemini and wait for response.
        interaction = gemini_client.interactions.create(
            model = "gemini-3.8-flash",
            input=request.message,
        )

        #Reject an unexpected successful response that contains no readable text.
        if not interaction.output_text:
            raise HTTPException(
                status_code=502,
                detail="Gemini returned an empty response."
            )

        #keep our existing frontend response contract unchanged.
        return {"response": interaction.output_text}
    except HTTPException:
        raise
    except Exception:
        #Do not expose Gemini errors, API keys, or internal details to the frontend.
        raise HTTPException(
            status_code=502,
            detail="Jarvis could not get a response.",
        ) from None


@app.post("/tts")
def tts(request: TTSRequest):
    """Synthesize a completed Jarvis reply and return playable MP3 bytes."""
    try:
        audio = synthesize_speech(request.text)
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
            file.file.read(),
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
