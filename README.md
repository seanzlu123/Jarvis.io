# Jarvis.io

## Foundation implementation

The opt-in `EXPO_PUBLIC_VOICE_ENGINE=v2` now opens the product conversation UI and
uses the repaired foundation controller with protocol `/voice/v3`. V1 remains the
default rollback until physical acceptance. All paid routes require private
testing authentication. Follow the [final checkpoint audit](docs/foundation-release-audit.md),
[implementation report](docs/foundation-implementation.md),
[operator and architecture notes](docs/foundation-technical-notes.md), and
[device acceptance checklist](docs/foundation-acceptance.md) for setup and rollout.
The native capture patch requires a rebuilt app; the progressive Swift output
experiment is excluded from normal builds and has not been compiled here.

Jarvis.io is an Expo/React Native client with a FastAPI backend. A typed or
transcribed prompt flows through the backend's configurable LLM boundary, then
through the TTS route to generate and play Jarvis speech.

## Run locally

For hosted backend setup, see [Render deployment](docs/render-deployment.md).

### Prerequisites

- Node.js 22.13.x or newer and npm (Expo SDK 57)
- Python 3.12+
- [uv](https://docs.astral.sh/uv/)
- Gemini or OpenAI credentials, plus ElevenLabs API credentials

### 1. Install dependencies

From the repository root:

```powershell
npm.cmd ci
```

In a second terminal, install the backend environment:

```powershell
cd backend
uv sync --frozen
```

### 2. Configure backend secrets

Create `backend/.env` with the private variables below. This file is ignored by
Git; never put these values in `App.tsx` or commit them.

```env
GEMINI_API_KEY=your-gemini-api-key
# Optional; these are the defaults.
JARVIS_LLM_PROVIDER=gemini
GEMINI_MODEL=gemini-3.8-flash
# Required only when JARVIS_LLM_PROVIDER=openai.
OPENAI_API_KEY=your-openai-api-key
OPENAI_MODEL=gpt-5.6-luna
# Voice V2 defaults. Model choice remains server-owned and allowlisted.
JARVIS_V2_OPENAI_MODEL=gpt-6-luna
ELEVENLABS_V2_TTS_MODEL=eleven_flash_v2_5
ELEVENLABS_API_KEY=your-elevenlabs-api-key
ELEVENLABS_VOICE_ID=your-saved-jarvis-voice-id
# Optional. The backend defaults to eleven_multilingual_v2.
ELEVENLABS_MODEL_ID=eleven_multilingual_v2
```

Use a saved/design voice you control. Jarvis does not require voice cloning.

### 3. Start the backend

First configure a new private-testing signing key and enroll the device using the
[offline operator procedure](docs/foundation-technical-notes.md#private-access-setup).
Missing auth configuration fails closed; anonymous `/health` remains available.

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
removed. Development accepts HTTP and HTTPS without rewriting the scheme.
Release requires HTTPS outside local loopback browser checks.

Set the public URL and foundation flags using the [operator notes](docs/foundation-technical-notes.md#installation-and-rollout).
Local overrides belong in a root `.env.local` (already ignored by Git). Never copy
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

## Verify V1 rollback text-to-speech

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
uv run python -m pytest -q
```

Run the small live LLM-stage benchmark from `backend/` with:

```powershell
uv run python scripts/benchmark_llm.py
```

It performs five low-cost calls per GPT model with the same prompt, history,
voice policy, and `reasoning.effort=none`. It reports text TTFT, full response
time, and character counts, plus a non-streaming Gemini reference when configured.
It does not measure full voice TTFA.

## Private sign in

For hosted/iPhone use, [permanent private login](docs/permanent-private-login.md)
uses one privately chosen passphrase and SecureStore session renewal for up to
90 days. Render stores only the password verifier. Enrollment remains available
for operator recovery; see the guide for setup and migration.

## Reusable local developer sign in

For daily Mac/Windows browser development, use the optional loopback-only backend
launcher and reusable passphrase described in
[Local developer login](docs/local-developer-login.md). Normal hosted private
enrollment remains available. Developer login never activates through an
environment variable or the production Docker entrypoint.

## Current architecture

Read-only [Tools V0](docs/tools-v0.md) adds optional weather, approved foreground
location, Google Maps MCP search/routes and bounded place follow-ups to the
shared text/voice foundation. See its setup, licensing, validation and limits.

```text
Expo app
  -> POST /chat + bounded prior turns
  -> backend LLM boundary -> Gemini (default) or OpenAI -> JSON text
  -> POST /tts  -> ElevenLabs -> MP3 bytes
  -> Expo audio player -> device playback
```

Conversation Memory V0 is a maximum of 12 recent user/assistant messages held
only in the active app process. It is shared by typed and voice turns, is never
persisted, and can be cleared by an app reload or restart. This short-lived
dialogue context is not the future Personal Brain, which would be a separate
long-term user-memory system.

The ElevenLabs-specific HTTP request and credentials live in `backend/tts.py`.
The FastAPI route and Expo playback flow only depend on the general contract:
text in, MP3 bytes out.

## Voice Session V2

The following describes the historical compatibility path. The current foundation
uses continuous provider VAD and `/voice/v3`; see the final audit linked above.

V1 remains the default and is selected independently from V2:

```env
EXPO_PUBLIC_VOICE_ENGINE=v2
```

V2 requires an Expo SDK 57 native development build; the SDK's web implementation
does not expose `useAudioStream` PCM capture. V2 requests mono int16 at 16 kHz,
uses the actual rate/channel count returned by Expo, downmixes if necessary, and
connects the phone directly to Scribe v2 Realtime with a backend-minted 15-minute
single-use token. The permanent ElevenLabs key never enters the app bundle.
Local audio activity now gates that PCM transport: confirmed silence receives a
240 ms tail and then stops reaching Scribe, while a bounded 200 ms pre-roll
protects resumed speech. Transcript revisions get a finite refinement window,
so speculative append-growth during confirmed silence cannot postpone the
audio-authoritative endpoint indefinitely.

The backend `/voice/v2` WebSocket streams GPT-6 Luna text deltas, chunks them into
speech phrases, and starts ElevenLabs Flash v2.5 WebSocket synthesis while later
text is still arriving. Because incremental native PCM playback has not been
validated, the current `completed_phrase_segments` strategy queues small completed
MP3 phrases through Expo Audio. Each completed phrase travels on the existing V2
WebSocket as base64, is written to a short-lived local cache file, and is deleted
after playback; the process-local HTTPS segment URL remains a compatibility
fallback for older clients. On iOS, V2 restores the shared audio session to
record-and-play speaker mode after Expo starts persistent PCM capture and before
every completed phrase is handed to a fresh native player. The manager awaits
that preparation and rechecks the existing turn/generation lifecycle before it
constructs or plays anything. Stop or supersession during preparation therefore
cannot start stale audio, while the persistent microphone remains active. A
bounded playback-start timeout still prevents silent stalls.

Automatic activity-based interruption during assistant playback is deliberately
off because activity detection is not speaker verification. An explicit
development-only switch exists for infrastructure testing:

```env
EXPO_PUBLIC_V2_ALLOW_UNVERIFIED_BARGE_IN=false
```

The full architecture, exact Turn Manager formulas, benchmark snapshot, physical
iPhone/AirPods acceptance procedure, risks, and teaching handoff are in
[VOICE_SESSION_V2.md](VOICE_SESSION_V2.md).
