# Jarvis.io

Jarvis.io is an Expo/React Native client with a FastAPI backend. A typed prompt
flows through Gemini for a text response, then through the backend's TTS route
to generate and play Jarvis speech.

## Run locally

### Prerequisites

- Node.js and npm
- Python 3.12+
- [uv](https://docs.astral.sh/uv/)
- Gemini and ElevenLabs API credentials

### 1. Install dependencies

From the repository root:

```powershell
npm.cmd install
```

In a second terminal, install the backend environment:

```powershell
cd backend
uv sync
```

### 2. Configure backend secrets

Create `backend/.env` from `backend/.env.example`. This file is ignored by Git;
never put these values in `App.tsx` or commit them.

```env
GEMINI_API_KEY=your-gemini-api-key
ELEVENLABS_API_KEY=your-elevenlabs-api-key
ELEVENLABS_VOICE_ID=your-saved-jarvis-voice-id
# Optional. The backend defaults to eleven_multilingual_v2.
ELEVENLABS_MODEL_ID=eleven_multilingual_v2
```

Use a saved/design voice you control. Jarvis does not require voice cloning.

### 3. Start the backend

From `backend/`:

```powershell
uv run uvicorn main:app --reload
```

Confirm it is running by opening <http://127.0.0.1:8000/health>. It should
return:

```json
{"status":"ok"}
```

### 4. Start the Expo app

From the repository root, in another terminal:

```powershell
npm.cmd run web
```

The current development backend URL is `http://127.0.0.1:8000`, so Expo Web on
the same computer is the supported first test path. A physical phone cannot use
its own `127.0.0.1` to reach your computer; configuring a LAN backend URL is a
future development-networking step.

## Verify text-to-speech

1. Enter a short prompt and press **Send message**.
2. Confirm Gemini text appears in the app.
3. Confirm the session moves from `Processing` to `Speaking` only once the
   audio player reports playback has started.
4. Let the audio finish and confirm the session returns to `Idle`.
5. Send another prompt, press **Stop** during playback, and confirm audio stops
   immediately and the session returns to `Idle`.
6. Send a new prompt after Stop to confirm an old request does not resume.

## Automated checks

Frontend, from the repository root:

```powershell
npm.cmd exec tsc -- --noEmit
npm.cmd test -- --run
```

Backend, from `backend/`:

```powershell
uv run pytest
```

## Current architecture

```text
Expo app
  -> POST /chat -> Gemini -> JSON text
  -> POST /tts  -> ElevenLabs -> MP3 bytes
  -> Expo audio player -> device playback
```

The ElevenLabs-specific HTTP request and credentials live in `backend/tts.py`.
The FastAPI route and Expo playback flow only depend on the general contract:
text in, MP3 bytes out.
