# Jarvis foundation technical notes

The foundation separates conversation decisions, native audio effects and provider transport. React renders controller snapshots. Adapters report observations; they do not own the conversational phase. Cancellation invalidates identity immediately, then releases native resources in order. This makes stale work harmless without pretending a JavaScript timeout can cancel an in-flight native call.

## Before and after architecture

```text
BEFORE
Expo capture -> RMS/noise activity -> PCM admission gate
  -> manual Scribe + local Turn Manager/PauseProfile/scoring
  -> hook phase + session machine + generation tracking
  -> /voice/v2 -> model -> phrase -> TTS socket per phrase
  -> complete MP3 -> base64 file or process-local HTTP fallback
  -> player per phrase -> audio-mode preparation -> rearm

AFTER FOUNDATION
Product UI -> one FoundationController -> delivery-aware conversation ledger
  | AudioSessionOwner -> patched Expo foreground capture -> validated sample clock
  | continuous 16 kHz mono S16LE -> temporary-token Scribe/provider VAD
  | timestamped final / serialized Send now -> accepted user input
  | authenticated /voice/v3 -> assistant_text -> existing model stream
  | bounded shared phrase chunker -> supervised TTS worker
  |   default: completed MP3 over socket -> retained Expo player/file sink
  |   experimental: one TTS socket/generation -> 40 ms PCM -> bounded native sink
  | sink observations -> delivery state -> fresh recognizer -> Listening
  ` End/Stop/error -> invalidate IDs -> cancel work -> ordered native release
```

The new runtime no longer imports the legacy PCM gate, activity detector, completion scorer, PauseProfile, Turn Manager, session machine, old orchestration hook or URL audio fallback. Their source/tests remain for rollback. The new path reuses PCM conversion, saved personas, response policy, the existing model stream and one backend speech chunker. No calendar/payment/action execution was added. Future action results must have their own execution identities; cancelling speech must never imply an executed action was reversed.

## Ownership and cancellation

`FoundationController` owns the phase, desired session state and `(session_epoch, utterance_id, commit_sequence, generation_id)`. Backend audio adds a strictly increasing `audio_sequence`. Every recognizer closure also captures a recognizer serial; capture callbacks capture the epoch. Permission and native effects use an independent serialized audio lease plus a hook-instance ownership token. A closing offline screen cannot release a newer screen's lease, and a different holder cannot take over active resources. The patched native stream returns a random capture-session ID; old buffers cannot enter a newer lease merely because a React callback was reused.

Manual submit changes Listening to committing before sending one commit. One outstanding manual operation maps to the provider's ordered plain-final/timestamped-final pair. Ambiguous overlapping finals fail safely. A changed partial after the plain final is attributed to the next provider segment while timing arrives; the controller retains an explicit utterance/prefix/recognizer identity and delays the request. Continuation can replace a generation only before audio is enqueued. Once assistant delivery begins, recognition is closed. Capture remains observable for continuity, but its samples are not sent back as user speech. Stop speaking cancels queued output immediately and rearms a recognizer; End closes both sockets and releases capture.

Native effects cannot be forcibly cancelled by Promise rejection. A late output/native operation remains on its serial tail; a newer lease waits for cleanup. A permanently hung native API can therefore require app restart, which is safer than allowing overlapping owners. Permission completion after cancellation cannot configure/start a newer session. Backgrounding ends capture and network work; no background-recording or wake-word capability was enabled. Default Expo builds cannot report actual port/category changes: missing buffers stop the controller. The optional module observes routes/interruption/reset notifications and stops established sessions on external changes; its own category-change notifications are excluded. That behavior is uncompiled and requires device acceptance.

## Clocks and trustworthy tracing

The original iOS source divided host ticks by `NSEC_PER_SEC`. The patch instead calls `AVAudioTime.seconds(forHostTime:)`, subtracts the capture origin, and reports relative seconds in `native_host_seconds`. It attaches actual converted rate/channels/encoding, `frameCount`, monotonic `framePosition`, capture ID and patch marker. Frame count divides bytes by bytes per sample and channel count. Invalid conversion, format changes, backward time, gaps and capture ID changes are errors rather than JS-arrival-time substitutes.

Diagnostics compares buffer-start elapsed time to frame-position elapsed time, using the same origin. Total captured duration includes the latest buffer; it therefore normally differs from buffer-start elapsed time by one buffer. The displayed difference uses matching start positions. After one second, drift beyond the larger of 200 ms or 8% fails. This is a coarse consistency guard, not device calibration. Timing remains **unverified**, even when the comparison passes. JS arrival time is only the separate missing-buffer watchdog.

Trace clock domains remain `client_monotonic`, `capture_samples`, `provider_audio_seconds`, `server_elapsed` and `native_host_seconds`. Reported provider durations have their separate `provider_duration` measurement domain. Values are never subtracted across domains. First milestones are preserved, events and terminal summaries are bounded, and negative/out-of-order durations return null with a reason. A random server trace ID links a diagnostic export to a content-free server terminal log without a principal ID. Failures/cancellations emit terminal summaries too.

The timeline distinguishes STT commit/final, request receipt, model request/first delta, speakable text, provider connection/usable audio, socket delivery, file write, player construction/load/playing status, and optional native scheduling/render. Provider-reported first-byte duration is a duration, not a server timestamp. Capture timestamps are relative to the stream origin; native render host timestamps use the absolute system host clock and are not subtracted from that relative origin. Last voiced sample and silence confirmation are unavailable through the selected provider contract; no amplitude or text-growth substitute is invented. Player playing status is not proof of acoustic sound. Native render time also excludes Bluetooth/acoustic delay; acoustic TTFA is always null until an external physical measurement exists.

## Deadlines and resource limits

Defaults are explicit source configuration. Frontend values live in `foundationConfig.ts`; backend model limits in `assistant_service.py`, turn/session limits in `voice_v3.py`, and TTS progress limits in `progressive_tts.py`. Change these together with tests; they are not auth or diagnostics bypass switches.

| Boundary | Default |
|---|---|
| Token body and backend/Scribe readiness | 10 s each |
| Permission/capture startup | 15 s |
| Missing capture buffers | 2 s |
| Manual final/timestamp companion | 5 s |
| Scribe processing keepalive missing | 10 s; healthy empty/repeated partials count |
| Model first output/stall | 12 s / 12 s; output <=10,000 chars |
| Client generation progress | 15 s |
| PCM TTS connect/progress/close | 5 s / 8 s after text submission / 1 s |
| Completed-file TTS phrase | 12 s |
| Output preparation/start/progress | 5 s / 4 s / 5 s; native experiment progress 8 s |
| Client inactivity/session/utterance | 90 s / 20 min / 30 s |
| Backend turn/session/socket receive | 90 s / 20 min / 100 s, also capped by credential expiry |

Provider keepalives require continuous audio, including silence. They do not reset the user's inactivity budget. The backend heartbeat is transport liveness, not proof of useful model progress. Sessions do not auto-reconnect or replay old requests. Retry connection starts fresh resources. Play reply again sends retained generated text to `audio_retry`, without rerunning the model. Retry reply explicitly retries a failed typed request in its existing dialogue entry; completed requests are never retried automatically.

Input: 2,000 characters, 12 history messages/12,000 characters, <=64 KiB inbound socket event, <=3 MiB HTTP body, and <=500 ms microphone socket backlog. Audio input is sent in 100 ms chunks. Backend phrases queue at eight entries; output is <=4 MiB/turn. PCM chunks are <=960 frames (40 ms), server outstanding duration <=1.5 s, native buffers <=2 s, and acknowledgments mean native buffers consumed. An 8 s acknowledgment stall terminates the turn. MP3 queue duration is an estimate at the negotiated 128 kbps, capped at 45 s. Browser/network/native progress are separate observations.

The ledger retains at most six turns and 12,000 total characters, including assistant growth. Failed or interrupted output retains accepted user input and generated text, with conservative delivery status. Only replies completed according to sink callbacks are included as assistant context; that label does not prove the person heard them. Memory is ephemeral and not written to disk. Diagnostics/Voice Lab inspection does not clear it; New conversation does. Changing login principal clears foundation memory.

## Private access setup

For normal hosted/iPhone use, follow [permanent private login](permanent-private-login.md):
one private passphrase, a backend-only PBKDF2 verifier, and a SecureStore device
credential that renews 30-minute access automatically for up to 90 days. The
enrollment instructions below remain available for operator recovery.

For daily same-computer browser development, see
[reusable local developer login](local-developer-login.md). Its explicit launcher
reuses the access JWT and resource controls described here. The instructions
below remain the operator enrollment workflow for hosted or LAN private testing.

All paid HTTP routes, token issuance, both voice sockets and retained legacy audio retrieval require JWT access. JWT verification uses PyJWT, pinned issuer/audience and HS256 only, with mandatory expiry/issued-at/nonce/principal claims. Missing or short signing keys fail closed. Browser origins are an exact allowlist; CORS does not authorize requests. Release credentials require HTTPS outside loopback web validation.

No new production key was generated or installed during this task. Preserve any existing signing key. The Windows key file is `%LOCALAPPDATA%\JarvisPrivate\auth.private.json`, outside the OneDrive checkout. Only a new environment without a key needs initial key creation. Do not put that folder in a synchronized/public location, frontend env, bundle or Git. On Windows, restrict its ACL to the operator; the script's `0600` mode alone does not establish Windows ACL protection.

From `backend`, using an already existing, ACL-protected private directory:

```powershell
$taskPrivateDirectory = Join-Path $env:LOCALAPPDATA 'JarvisPrivate'
$taskSigningKeyFile = Join-Path $taskPrivateDirectory 'auth.private.json'
if (-not (Test-Path -LiteralPath $taskSigningKeyFile)) {
    uv run python scripts/private_access.py --setup --out $taskSigningKeyFile
}
```

Set the new key in the backend process without printing it:

```powershell
$taskSigningKeyFile = Join-Path $env:LOCALAPPDATA 'JarvisPrivate\auth.private.json'
$taskAuth = Get-Content -Raw -LiteralPath $taskSigningKeyFile | ConvertFrom-Json
$env:JARVIS_AUTH_SIGNING_KEY = $taskAuth.JARVIS_AUTH_SIGNING_KEY
$env:JARVIS_BROWSER_ORIGINS = 'http://localhost:8081,http://127.0.0.1:8081'
uv run uvicorn main:app --host 0.0.0.0 --port 8000 --no-access-log
```

In a separate operator terminal, issue a ten-minute proof for a private test principal:

```powershell
$taskPrivateDirectory = Join-Path $env:LOCALAPPDATA 'JarvisPrivate'
$taskSigningKeyFile = Join-Path $taskPrivateDirectory 'auth.private.json'
$taskEnrollmentFile = Join-Path $taskPrivateDirectory 'enrollment.private.txt'
uv run python scripts/private_access.py --key-file $taskSigningKeyFile --principal private-test-user --out $taskEnrollmentFile
```

Open that file privately and enter its contents in Jarvis's Private access code field. The backend validates the signed proof before issuing 30-minute access. There is no unauthenticated privileged-token minting endpoint. Delete the enrollment file after use; renew with a fresh proof after access expiry. No passwords/provider keys belong in that field. Proof files are not diagnostic exports. The script refuses overwrites and never prints credentials. Native access uses SecureStore; browser access remains memory-only. Expiry stops foundation work and returns to login while preserving the same principal's conversation. Credential restoration/enrollment/401 callbacks reject stale revisions, and persistent writes/deletes are serialized.

For private testing use **one backend worker/process** until shared controls exist. Limits are 60 requests/work starts per principal/minute and 32 active operations total **per process**. HTTP and voice share the same principal work counter: at most two HTTP operations without voice, or one voice socket plus one HTTP operation. A voice socket can start only when that principal has no active operation; a second socket is rejected. Enrollment is capped at ten attempts/IP/minute and 1,000 live proof nonces; request buckets are capped at 1,000. Enrollment single use, rate limits and session counts are not shared across processes/tasks and reset on restart. Client logout removes its credential; it is not server-side JWT revocation. A copied access credential stays valid until its short expiry unless the new signing key is rotated by a future operator action.

## Installation and rollout

Use the lockfiles:

```powershell
npm.cmd ci
npm.cmd run check:native:patch
npm.cmd run build:foundation:metadata
```

From `backend`, `uv sync --frozen` installs PyJWT 2.15.1 without changing model configuration. Postinstall verifies expo-audio is exactly 57.0.5 and the original/patched SHA256 of both `AudioStream.swift` and `AudioModule.swift` before writing either. Unknown source versions fail installation; do not bypass this with `--ignore-scripts`. Tests apply the patch to reconstructed original files, verify both hashes, idempotence and tamper/version rejection. This is reproducible dependency source repair; installed node_modules edits alone are not the deliverable.

For the normal foundation build set public process/build values:

```env
EXPO_PUBLIC_API_BASE_URL=https://your-authenticated-backend.example
EXPO_PUBLIC_VOICE_ENGINE=v2
EXPO_PUBLIC_DIAGNOSTICS=true
EXPO_PUBLIC_EXPERIMENTAL_PCM_OUTPUT=false
```

Use Diagnostics false for distribution. Leave `jarvis-audio` in `package.json` autolinking exclusions. Build a new iOS binary on the authorized Mac with the patched dependency and SecureStore plugin. Expo Go or an old native binary cannot acquire the patch from a JS update. Signing, builds on the Mac, deployment and phone installation are future operator actions, not performed here.

Roll out an authenticated v3-capable backend first with the new server key and exact browser origins, then the matching enrolled frontend/native binary. `/voice/v2` schemas/storage remain, and current V1 source sends Authorization. **Older deployed binaries without auth are not transparently compatible with a protected backend.** Use a coordinated private-test target/migration rather than deploying the auth boundary underneath those binaries without preparation. No public unauthenticated compatibility bypass is supplied. The live AWS target remains unchanged.

Rollback selects `EXPO_PUBLIC_VOICE_ENGINE=v1` and rebuilds/rebundles with matching auth-aware source/backend. V1 remains the source default. The default foundation MP3 sink is the other rollback boundary. Reverting a future backend deployment requires its previously deployed image/configuration; this task did not change it. Keep the new progressive sink out of normal builds until its isolated native tests pass.

To compile the optional experiment deliberately, run `node scripts/configure-native-experiment.cjs enable`, install native dependencies on the Mac, compile the iOS target, and validate capture/output coexistence, cancel, buffer consumption, stalls and routes. Only then set `EXPO_PUBLIC_EXPERIMENTAL_PCM_OUTPUT=true`. Its S16LE-to-Float32 conversion, AVAudioEngine/AVAudioPlayerNode buffering, completion accounting and first-render observations are implemented but uncompiled. It never sets AVAudioSession category/activation; the JS owner retains that responsibility. Disable it with the corresponding `disable` command and runtime flag, then rebuild as needed. Runtime flags alone cannot link Swift.

## Revision verification and reproducible checks

Run the metadata generator after final source changes, before the native/bundle build. Match Diagnostics `source_fingerprint`, `foundation-1`, exact dependency versions, and the observed capture marker `jarvis-capture-clock-1` to the reviewed checkout. The fingerprint covers app/source/backend/modules/patches/scripts and lock/config files, excluding secrets and the generated metadata itself. It is a source identity, not a signing attestation. The observed capture marker plus actual capture ID/frame fields distinguishes the patched binary from a JS bundle on an old binary. A missing marker makes voice fail with an update-build message; text remains usable.

```powershell
npx.cmd tsc --noEmit
npm.cmd test
npm.cmd run check:foundation:web
docker build --tag jarvis-foundation:local --file backend/Dockerfile .
uv run --project backend python scripts/check-foundation-docker.py
```

From `backend`, run `uv run python -m pytest -q`; using `python -m` preserves the project import path. Before the frontend suite, run `uv sync --frozen` in `backend` so its real socket integration fixture can use that private virtual environment. The fixture does not load `.env`, binds only loopback, replaces paid providers, generates ephemeral test credentials and stops its process tree after the suite. The web command regenerates metadata and makes two clean local-loopback exports with process-only flags, then renders Chrome. It does not edit `.env.local`. Docker validation starts a transient loopback-only container, supplies a newly generated ephemeral fixture key, mounts no provider secrets, makes no paid requests and removes the container in `finally`. If Windows Docker context metadata is temporarily locked, an explicit `DOCKER_HOST=npipe:////./pipe/dockerDesktopLinuxEngine` selects the same local engine without changing context configuration. The optional live smoke helper uses Python 3.12's `audioop`; pin Python 3.12 for that helper, and do not run repeated paid benchmark loops.

## Privacy controls

New diagnostics export metadata only: no dialogue, response, raw audio, tokens, principal identifiers or private URLs. New terminal logs contain random trace/turn identity, elapsed duration and byte counts. Uvicorn access logs are disabled in the image to avoid retained audio-route URLs. Reverse-proxy/cloud logging and provider account controls require separate operator verification; no AWS logging settings changed.

Existing OpenAI calls keep `store=False`. Response storage and abuse-monitoring controls are separate in the [official OpenAI documentation](https://developers.openai.com/api/docs/guides/your-data); this does not establish universal zero retention or approved account controls. The account's eligibility/settings were not accessible and were not asserted. ElevenLabs describes optional Zero Retention Mode for eligible enterprise accounts; its default retention is separate from app logging. Check the provider account/contract and eligible endpoint controls before making a privacy guarantee. No unsupported `enable_logging=false` promise or account setting was introduced. See [ElevenLabs retention documentation](https://elevenlabs.io/docs/eleven-api/resources/zero-retention-mode).

The contracts used here were checked against [Expo SDK 57 audio](https://docs.expo.dev/versions/v57.0.0/sdk/audio/), installed 57.0.5 Swift/TypeScript sources, [Apple AVAudioTime](https://developer.apple.com/documentation/avfaudio/avaudiotime), [Scribe commit and silence semantics](https://elevenlabs.io/docs/eleven-api/guides/how-to/speech-to-text/realtime/transcripts-and-commit-strategies) and [streaming TTS](https://elevenlabs.io/docs/eleven-api/guides/how-to/websockets/realtime-tts). Expo's documented `keepAudioSessionActive` is the supported baseline repair; it does not prove AirPods routing or physical output.
