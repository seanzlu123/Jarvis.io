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

All frontend backend calls use `src/apiConfig.ts`, which reads
`EXPO_PUBLIC_API_BASE_URL`. When this variable is absent, **development web only**
falls back to `http://127.0.0.1:8000`. Native and production builds require an
explicit value and fail clearly if it is missing. An explicitly empty or malformed
value fails on every platform; it never silently falls back. Trailing slashes are
removed. Both HTTP and HTTPS are accepted; configuration does not rewrite the scheme.

The root `.env.example` contains only this public URL setting. For a local
override, copy it to a root `.env.local` (already ignored by Git). Never copy
`backend/.env` or provider keys into frontend environment files: `EXPO_PUBLIC_`
values are embedded in the app and are not secrets.

### Physical iPhone with the backend on Windows

1. On Windows, start the backend with
   `uv run uvicorn main:app --host 0.0.0.0 --port 8000` from `backend/`.
2. In the **Mac checkout running Metro/building the iPhone app**, set this in
   the root `.env.local`, replacing the placeholder with the Windows LAN address:

   ```env
   EXPO_PUBLIC_API_BASE_URL=http://<reachable-Windows-LAN-IP>:8000
   ```

3. Ensure the phone can reach Windows on that network/port. The address must be
   the backend machine, not the Mac's Metro address, `0.0.0.0`, or the phone's
   loopback address. The local web example value is not suitable for a phone.
4. Start Metro with `npm start` on the Mac and fully reload the app after changing
   the variable. For an embedded/release bundle, set the variable in the build
   environment and rebuild/rebundle; changing Windows `backend/.env` cannot
   change the iPhone's frontend URL.

No ATS exceptions are added by this configuration. Check the actual native app's
ATS settings and Local Network permission if LAN access remains blocked.
For production, explicitly configure an HTTPS API URL such as
`https://api.example.com`; never rely on the development web fallback.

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
