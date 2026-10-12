# Jarvis Voice Session V2

> Historical compatibility design. The `v2` feature flag now selects the foundation
> product UI, continuous provider-VAD input, one controller, and `/voice/v3`.
> The local gate/Turn Manager described below remains in source for rollback tests
> and is not on the new runtime path. Use the [foundation notes](docs/foundation-technical-notes.md)
> and [implementation report](docs/foundation-implementation.md) for current behavior.
> Authentication is required on retained routes; older unauthenticated binaries
> require a coordinated client/server migration. Native/physical acceptance is pending.

Voice Session V2 is an opt-in, realtime voice path. V1 remains the default and
its whole-recording pipeline is unchanged.

## Implemented architecture

```text
Expo SDK 57 useAudioStream (persistent mono/int16 request)
  -> actual PCM rate/channel inspection + mono downmix/resample fallback
  -> local RMS/noise-floor activity detector
  -> direct ElevenLabs Scribe v2 Realtime WebSocket
     (backend-minted single-use token, English, manual commit)
  -> local adaptive Turn Manager
  -> committed transcript + bounded Conversation Memory V0
  -> Jarvis /voice/v2 WebSocket
  -> OpenAI Responses stream (gpt-6-luna, effort none, store false)
  -> incremental phrase chunker
  -> concurrent ElevenLabs Flash WebSocket phrase synthesis
  -> completed MP3 phrase queue in Expo Audio
  -> persistent microphone remains armed for the next turn
```

The V2 protocol is provider-neutral at the UI boundary. Provider-specific
events are translated into `session.ready`, `assistant.text.delta`,
`assistant.audio_stream_ready`, `assistant.done`, `turn.cancelled`, and `error`.

## Configuration

Frontend public configuration:

```env
EXPO_PUBLIC_API_BASE_URL=https://your-reachable-backend.example
EXPO_PUBLIC_VOICE_ENGINE=v2
EXPO_PUBLIC_V2_ALLOW_UNVERIFIED_BARGE_IN=false
```

Only the exact value `v2` selects V2. Missing, invalid, or `v1` values select
V1. The unverified barge-in switch works only in a development bundle and is
off by default.

Backend private configuration:

```env
OPENAI_API_KEY=...
ELEVENLABS_API_KEY=...
JARVIS_V2_OPENAI_MODEL=gpt-6-luna
ELEVENLABS_V2_TTS_MODEL=eleven_flash_v2_5
```

`JARVIS_V2_OPENAI_MODEL` is server-owned and allowlisted to `gpt-6-luna` or
`gpt-5.6-luna`. Permanent provider credentials never enter an
`EXPO_PUBLIC_*` value or the app bundle.

## Component map

- `src/voiceEngine.ts`: safe V1/V2 feature boundary.
- `src/voiceV2/useRealtimeMicrophone.ts`: Expo 57 stream lifecycle and actual
  PCM format tracking.
- `src/voiceV2/pcm.ts`: downmixing, Scribe rate selection, resampling, and
  browser-independent base64.
- `src/voiceV2/activityDetector.ts`: pure PCM speech activity detector.
- `src/voiceV2/pauseProfile.ts`: bounded session-local pause learning.
- `src/voiceV2/completionScorer.ts`: replaceable deterministic linguistic
  classifier.
- `src/voiceV2/turnManager.ts`: pure adaptive endpointing and recovery policy.
- `src/voiceV2/sessionMachine.ts`: pure assistant/session lifecycle.
- `src/voiceV2/scribeRealtimeClient.ts`: direct realtime Scribe transport.
- `src/voiceV2/backendVoiceClient.ts`: stable Jarvis V2 WebSocket client.
- `src/voiceV2/audioOutputManager.ts`: stale-safe completed-segment queue.
- `src/voiceV2/metrics.ts`: metadata-only latency and quality diagnostics.
- `src/voiceV2/useVoiceSessionV2.ts`: orchestration; policy remains in the pure
  modules above.
- `src/voiceV2/VoiceV2App.tsx`: isolated V2 UI.
- `backend/llm.py`: provider-neutral V1.5 boundary plus allowlisted V2 OpenAI
  streaming.
- `backend/speech_chunker.py`: incremental speech phrase boundaries.
- `backend/streaming_tts.py`: low-latency ElevenLabs WebSocket synthesis.
- `backend/voice_v2.py`: token endpoint, typed WebSocket protocol, cancellation,
  concurrent LLM/TTS work, audio segment endpoint, and server metrics.
- `backend/scripts/benchmark_llm.py`: equal-condition GPT-5.6/GPT-6 benchmark.
- `backend/scripts/smoke_voice_v2.py`: file-based/synthetic provider chain.
- `backend/scripts/smoke_backend_voice_ws.py`: live Jarvis protocol smoke.
- `scripts/check-voice-v2-web.cjs`: exported-web feature-boundary and cleanup
  smoke. It deliberately does not claim native PCM validation.

## Turn Manager specification

### PCM activity detector

For normalized int16 samples, the frame energy is:

```text
rms = sqrt(mean((sample / 32768)^2))
```

The initial noise floor is `0.004`. Quiet, non-speech frames update it with:

```text
noiseFloor = 0.92 * oldNoiseFloor + 0.08 * frameRms
```

Thresholds are:

```text
speechOn  = max(0.018, noiseFloor * 3.2)
speechOff = max(0.011, noiseFloor * 1.8, speechOn * 0.75)
```

The different on/off thresholds provide hysteresis. A voice candidate must last
120 ms; silence must last 180 ms. This rejects short spikes and prevents rapid
flapping around a single threshold. The off-to-on floor also prevents steady
near-threshold room noise from latching the detector in the speaking state.
Confirmed silence returns the detector to a non-speaking state so a later
utterance produces a fresh `SPEECH_STARTED`.

This is speech activity, not identity. It cannot tell Sean from another person,
the television, or Jarvis's own voice.

### PauseProfile

When speech resumes before commit, the preceding silence is a genuine
intra-turn pause. V2 retains the most recent 12 such pauses for this session
only. The neutral threshold is:

```text
if no samples: 900 ms
else: clamp(nearest-rank p90(recent pauses) + 250 ms, 650 ms, 1600 ms)
```

The profile survives normal turns in one active session, but is reset on Stop,
unmount, error cleanup, or app restart. It is never persisted.

### Linguistic completion and commit policy

`TurnCompletionScorer` is a replaceable interface. V0 is deterministic and
classifies a partial as `COMPLETE`, `NEUTRAL`, or `LIKELY_INCOMPLETE`. It uses
terminal punctuation, question/imperative structure, trailing conjunctions,
prepositions and auxiliaries, fillers, ellipses, dashes, and repeated final
tokens. It makes no remote model call.

The exact initial policy is:

```text
COMPLETE              480 ms
NEUTRAL               PauseProfile threshold (cold 900; range 650..1600 ms)
LIKELY_INCOMPLETE     1500 ms
no partial transcript 1100 ms
transcript stability   250 ms
transcript revision veto 900 ms maximum after confirmed silence
hard maximum          2800 ms
```

Normal commit requires both the class-specific silence threshold and a stable
partial transcript during the first 900 ms of confirmed silence. After that
finite refinement window, transcript changes alone cannot override the audio
endpoint. The 2800 ms hard maximum remains authoritative in all cases. A local
delta classifier labels `NO_CHANGE`, `REVISION`, `SMALL_EXTENSION`, and
`LARGE_EXTENSION`; cumulative large append-growth relative to the transcript at
last real speech is counted as suspicious, but V2 does not truncate or rewrite
the committed transcript. An empty partial has its own fallback so a short
utterance cannot hang forever.

### False-commit recovery

There are two recoverable races before meaningful assistant playback:

1. Speech resumes while the first manual Scribe commit is still finalizing.
   V2 keeps listening; the arriving committed transcript becomes a prefix and
   no LLM request starts yet.
2. Speech resumes after the committed transcript started generation but before
   playback. V2 increments monotonic IDs, cancels the active backend task/TTS
   socket and audio queue, cancels pending memory, preserves the committed
   prefix, appends the next committed continuation, and starts a new generation.

Every incoming server event and queued audio segment is checked against the
active turn and generation IDs. A stale completion therefore cannot mutate the
UI, memory, or playback.

### Turn Manager pseudocode

```text
on observation(audio, time, partial, assistantAudioStarted):
    classify partial delta and update lastPartialChangeTime when it changes
    remember lastRealSpeechTime and transcriptAtLastRealSpeech from audio

    if phase == COMMITTING and speech and not assistantAudioStarted:
        phase = USER_SPEAKING
        return REOPEN_COMMITTING_TURN

    if phase == TURN_COMMITTED and speech and not assistantAudioStarted:
        phase = USER_SPEAKING
        return REOPEN_COMMITTED_TURN

    if phase == ARMED and speech:
        phase = USER_SPEAKING
        return WAIT

    if phase == USER_SPEAKING and confirmedSilence:
        phase = POSSIBLE_END
        remember silenceStart
        return ENTER_POSSIBLE_END

    if phase == POSSIBLE_END and speech:
        pause = time - silenceStart
        PauseProfile.record(pause)
        phase = USER_SPEAKING
        return RESUME_SPEAKING

    if phase == POSSIBLE_END and silence:
        class = completionScorer.score(partial)
        threshold = computeCommitThreshold(class, PauseProfile, hasPartial)
        stable = emptyPartial or time - lastPartialChange >= 250 ms
                 or silence >= 900 ms
        if silence >= 2800 ms or (silence >= threshold and stable):
            phase = COMMITTING
            return COMMIT_TURN(class, threshold, reason)

    return WAIT
```

## Streaming and playback details

The app resamples/downmixes PCM before a local activity-controlled transport
gate. `SPEECH_STARTED` flushes bounded pre-roll and the current frame;
`SPEECH_CONTINUES` sends normally; `SILENCE_STARTED` opens a 240 ms trailing
tail; later `SILENCE_CONTINUES` frames are withheld; and `NO_ACTIVITY` is never
sent. While gated, only the newest 200 ms of PCM is retained in memory for
resume pre-roll. No recording file is created. Scribe batches the PCM it does
receive into 160 ms chunks, inside ElevenLabs' documented 0.1–1 second
recommendation. It requests 16 kHz mono int16 but trusts Expo's actual
`sampleRate` and `channels`. Supported actual rates are advertised directly to
Scribe; an unsupported actual rate is linearly resampled to 16 kHz. Language is
locked to English (`eng`) and commit strategy is manual.

After a committed transcript, the backend immediately starts the OpenAI
Responses stream using `gpt-6-luna`, `reasoning={"effort":"none"}` and
`store=False`. Text deltas go to the frontend and the Python phrase chunker at
the same time. The first target is 36 characters, later targets are 72, and 140
is the hard maximum. Sentence and clause punctuation is preferred; decimals,
common abbreviations, and initials avoid unsafe period splits.

Each emitted phrase starts an ElevenLabs `eleven_flash_v2_5` WebSocket while
later Luna text can still arrive. The provider audio arrives incrementally, but
the current Expo-safe output abstraction completes each small MP3 phrase before
queueing it. This is the documented fallback, not a claim that unbounded
progressive HTTP playback works on iOS. Multi-context TTS and true progressive
playback remain possible future replacements behind the existing boundaries.

During production playback, mic PCM is not sent to Scribe. Activity may be
surfaced as probable speech, but it does not interrupt because there is no V2
speaker-verification result. A development-only escape hatch can exercise
cancellation plumbing. After playback drains, the activity detector is reset
while retaining its learned noise floor, and the persistent mic returns to
`ARMED` without rebuilding a recorded-file pipeline.

## Conversation Memory V0

The committed transcript starts a pending memory turn. Only after the backend
finishes and all queued audio plays does the assistant response complete that
exchange. Failure, Stop, stale output, and false-commit cancellation remove the
pending exchange. An interrupted assistant reply is conservatively omitted in
full; V2 never claims unheard generated text was heard. Memory is bounded to 12
messages / 12,000 characters and is process-local, ephemeral context—not a
Personal Brain.

## Metrics and privacy

Client traces cover microphone start, speech start/last speech, first and last
partial changes, commit decision/send/finalization, LLM request/delta/completion,
first audio availability, and playback start. Derived fields include commit
delay, Scribe latencies, LLM timings, post-commit TTFA, and overall TTFA. Server
metrics include LLM TTFT/total, first text-to-TTS time, first completed audio
availability, and provider TTS first byte.

Turn-quality diagnostics include premature commits, late continuations,
resume-after-commit, average observed commit delay, false speech starts,
reopened turns, interruptions, last-real-speech timing, post-speech transcript
change timing, suspicious silence revisions, and transcript-delta class. PCM
transport diagnostics add frames received/sent/gated, pre-roll frames flushed,
the first silence-gating timestamp, and resumed-speech count. Development-only,
throttled `[voice-v2:activity]` summaries include RMS, noise floor, on/off
thresholds, activity class, and speaking state. Logs contain numbers, enum
labels, IDs, and reasons only—never transcripts, prompts, replies, audio, or
credentials.

Playback failure snapshots are emitted on timeout, player error, provider error,
Stop, and cancellation. Development-only `[voice-v2:audio]` stages cover phrase
chunking, TTS first byte/completion, WebSocket audio delivery, HTTPS fallback,
queueing, player construction, playback status, and timeout without logging text
or audio content.

## iOS playback transport

Expo SDK 57's native `AudioStream.start()` changes the shared iOS audio session
to record-only after the app has configured recording. V2 therefore reapplies
`allowsRecording: true`, `playsInSilentMode: true`,
`interruptionMode: 'doNotMix'`, and `shouldRouteThroughEarpiece: false` after
PCM capture starts. This preserves the persistent microphone while restoring
record-and-play speaker output.

V2 also awaits that supported duplex mode immediately before every completed
phrase segment creates a fresh native player. Per-segment preparation is
intentional: each phrase has a separate player lifecycle, and physical-iPhone
reliability is more important than avoiding a small mode-setting call. After the
await, the output manager rechecks its existing lifecycle, turn, and generation
ownership. A Stop, cancellation, or supersession therefore makes a stale
completion a no-op without introducing another cancellation system.

Completed phrase MP3s now travel as phrase-bounded base64 payloads on the existing Voice
V2 WebSocket and are written to temporary local MP3 files before `AudioPlayer`
starts. This matches V1's proven local-file playback semantics and removes the
new client's dependency on a later HTTP request reaching the same ECS process.
The HTTPS URL and process-memory segment map remain temporarily for compatibility
with the already-deployed client and should not be treated as durable storage.

## Validation snapshots (2026-10-10 through 2026-10-11, one development machine/network)

These small samples are engineering smokes, not statistically meaningful UX
measurements.

### Live GPT benchmark: five identical calls per model

| Model | First delta min / median / max | Full min / median / max | Response chars |
|---|---:|---:|---|
| gpt-5.6-luna | 722.7 / 848.9 / 1946.1 ms | 871.6 / 982.7 / 2098.8 ms | 25, 25, 25, 25, 25 |
| gpt-6-luna | 636.2 / 646.4 / 889.6 ms | 766.4 / 797.1 / 1026.7 ms | 21, 21, 21, 25, 21 |

GPT-6 was faster in this five-call sample; it is not evidence of a population
latency distribution.

### SYNTHETIC BENCHMARK: fixed 1200 ms vs adaptive endpointing

| Scenario | Fixed delay/outcome | Adaptive delay/outcome |
|---|---|---|
| Completed arithmetic | 1200 ms | 480 ms |
| Timer command | 1200 ms | 480 ms |
| RDJ, 1300 ms mid-turn pause | premature | 480 ms after final, not premature |
| Stutter/false start | 1200 ms | 480 ms after final |
| Neutral, learned 900 ms pause | 1200 ms | 1150 ms |
| “chicken and…”, 1400 ms pause | premature | 1600 ms, not premature |
| Speech before first partial | 1200 ms | 1100 ms |
| Unfinished with no continuation | 1200 ms | 2800 ms hard max, labeled late |

Summary: fixed average 1200 ms, 2 premature, 0 late; adaptive average
1071.25 ms, 0 premature, 1 late. These are scripted expected outcomes, not
real-user rates.

### SYNTHETIC SPEECH-END BENCHMARK: ungated vs audio-gated Scribe input

| Scenario | Old commit / sent / gated | New commit / sent / gated | Premature |
|---|---:|---:|---:|
| Clean question | 500 ms / 8 / 0 | 500 ms / 5 / 3 | no |
| Counting then silence | 2800 ms / 31 / 0 | 900 ms / 5 / 7 | no |
| Stutter and filler | 500 ms / 16 / 0 | 500 ms / 12 / 6 | no |
| 900 ms thinking pause | 500 ms / 19 / 0 | 500 ms / 12 / 9 | no |
| Stable ambient noise | 500 ms / 8 / 0 | 500 ms / 5 / 3 | no |

Commit delay is measured from the final confirmed silence boundary. Frame counts
are deterministic 100 ms synthetic observations, not device measurements. In
the counting case, the old model receives changing synthetic partials through
hard max; the new model stops feeding silence and commits after the bounded
revision window.

### Live provider/protocol smokes

- File-based/synthetic chain: 104,026 fixture PCM bytes; Scribe first partial
  2610.0 ms while real-time pacing a generated fixture; commit finalize 67.1
  ms; GPT-6 first delta 1091.7 ms and total 1233.2 ms; Flash first byte 300.4
  ms; 25,122 output bytes; total 6838.4 ms including fixture creation and about
  3.25 seconds of paced source audio. No physical mic or playback was involved.
- Final live Jarvis `/voice/v2` smoke: generation start, six text deltas, text
  done, audio ready, and assistant done; one 29,720-byte segment; LLM TTFT
  1197.8 ms, LLM total 1328.9 ms, provider TTS first byte 343.0 ms,
  post-commit completed audio ready 1715.8 ms, 1739.2 ms wall time. This is one
  run, not TTFA p50/p95,
  and it did not play on a device.
- Exported Expo web smoke: V2 boundary rendered, one backend WebSocket opened,
  native-only PCM failure was explicit, Stop cleanup ran, and no reconnect loop
  or page error occurred.
- Current local regression gate: TypeScript passed; frontend 32 files / 243
  tests passed; backend 78 tests passed; exported-web smoke passed; and the
  Docker image built successfully. Earlier isolated container health validation
  returned `{"status":"ok"}`.

The target is p50 TTFA below 1.5 seconds and p95 below 2.5 seconds. The available
single final backend result is above the p50 target for completed-audio
availability, and no percentile or physical playback claim can be made.

## Physical iPhone and AirPods validation procedure

1. On Windows, set backend-only keys in `backend/.env` and run:
   `uv run uvicorn main:app --host 0.0.0.0 --port 8000` from `backend/`.
2. Use a backend URL the iPhone can actually reach. Prefer an HTTPS development
   endpoint. The current app config has no iOS ATS exception, so plain LAN HTTP
   may require an explicit development-only native networking configuration and
   a rebuild. Never use `127.0.0.1` or `localhost` for the phone.
3. In the Mac checkout used to build/run iOS, create root `.env.local` with the
   reachable URL, `EXPO_PUBLIC_VOICE_ENGINE=v2`, and unverified barge-in false.
4. Install dependencies, make a native iOS development build with the project's
   normal Expo/Xcode signing workflow, install it on the iPhone, start Metro, and
   fully reload after environment changes. Expo web does not validate this path.
5. Start without AirPods. Grant microphone permission. Confirm the UI reports an
   actual PCM rate/channel count, starts once, and stays armed across at least
   five turns without reopening the permission prompt or rebuilding recordings.
6. Speak the A–P matrix: completed question; timer command; RDJ prefix + 1.3 s
   pause + completion; fillers; repeated “I”; 900 ms thinking pause; trailing
   conjunction; dash correction; ambient noise; brief cough; clear question;
   immediate late continuation; unfinished phrase + long silence; speech before
   partial; changing partial during silence; several long mid-turn pauses.
   Record the displayed state and metadata timings, not transcript content.
7. Force a late continuation just after commit but before sound. Confirm the old
   reply never plays, the original words remain in the combined transcript, and
   only the regenerated answer enters memory.
8. Press Stop separately during listening, Scribe finalization, Luna generation,
   buffering, first phrase playback, and between phrases. Confirm no stale text
   or audio appears afterward, then start a fresh session.
9. Exercise each persona selected before session start. Confirm no audio from a
   prior persona survives a change and that each mapping sounds correct.
10. Play responses over the iPhone speaker in a quiet room and with background
    speech. Confirm Jarvis does not answer itself. Probable speech may surface;
    production playback must not auto-interrupt.
11. Connect AirPods before session start. In iOS Control Center confirm the input
    and output route, repeat the matrix, and record actual PCM format plus
    commit-to-audible timing. Test disconnect/reconnect and switching output
    routes; Expo documents that audio stops when headphones disconnect, so verify
    the app recovers cleanly.
12. Compare phone-speaker and AirPods behavior for echo, clipped first syllables,
    gaps between phrase segments, routing, subjective cadence, stuttering, and
    interruption feel. These observations are the physical acceptance test.
13. Only in a development build, optionally set unverified barge-in true to test
    cancellation plumbing. Do not ship it enabled and do not describe activity
    as verified identity.

## TEACHING HANDOFF FOR SEAN

1. **PCM capture:** PCM is the raw sequence of microphone sample amplitudes. Expo
   delivers small buffers continuously, so V2 can transcribe and detect activity
   without waiting to finalize a file.
2. **RMS and noise floor:** RMS compresses a frame into an energy value. The
   noise floor is a slowly updated estimate of normal room energy; speech
   thresholds move with it.
3. **Hysteresis:** starting speech requires a higher threshold than continuing
   it. Two thresholds prevent rapid on/off oscillation around one boundary.
4. **Activity versus verification:** activity answers “does this resemble
   speech?” Verification answers “is this Sean?” V2 has the first, not the
   second, so production auto-barge-in stays off.
5. **Pause learning:** a silence followed by resumed speech was not an endpoint.
   PauseProfile records it and becomes more patient during the current session.
6. **Adaptive formula:** neutral speech uses `clamp(p90 + 250, 650, 1600)` or
   900 ms cold. Complete and unfinished language use 480 and 1500 ms instead.
7. **Completion scorer:** local rules estimate whether the words sound complete.
   Its interface—not the rules—is the long-term contract.
8. **Transcript stability:** silence alone is insufficient while Scribe is still
   revising words. Normal commit waits 250 ms after the last partial change.
9. **False-commit recovery:** resumed speech either captures the pending Scribe
   prefix or cancels pre-playback generation, then recombines prefix + continuation.
10. **Manual Scribe commit:** Scribe supplies changing partials continuously, but
    Jarvis—not provider VAD—decides when to ask for a stable committed transcript.
11. **Streaming Luna:** the first useful text can arrive before the full answer,
    removing full-generation time from the critical speech path.
12. **Phrase chunking:** punctuation and size rules make speakable phrases—larger
    than tokens but smaller than the full response—while protecting names,
    initials, abbreviations, and decimals.
13. **Streaming TTS:** the first phrase is synthesized while Luna writes later
    phrases. Current playback waits only for that small MP3 phrase, not the full
    answer.
14. **Cancellation IDs:** monotonic turn/generation IDs turn late asynchronous
    callbacks into harmless no-ops after Stop, retry, or continuation.
15. **Memory:** a user turn is pending until successfully heard-through playback.
    Cancelled or interrupted work never becomes a fictional completed exchange.
16. **Deterministic today:** RMS, EWMA, hysteresis, pause percentiles, completion
    rules, thresholds, state machines, chunking, IDs, and memory policy are
    explainable/testable engineering.
17. **Future ML seam:** `TurnCompletionScorer` can later be replaced by a small
    local model without changing PCM, Scribe, playback, protocol, or cancellation.
18. **Future training data:** collect consented, content-minimized examples with
    partial-token features, pause duration, revision timing, whether the user
    resumed, final endpoint label, false-commit label, and device/noise metadata.
    Split by speaker/session, label “wait/commit” at candidate moments, measure
    calibration and subgroup error, and never silently retain raw private audio.

## Known risks and next work

- The restored duplex audio session and same-WebSocket local-file playback still
  require physical-iPhone validation; this document does not claim audible native
  playback until that test passes.
- Completed phrase MP3s may have small inter-segment gaps. True progressive
  native playback is not claimed; evaluate it on iOS before replacing the queue.
- Standard per-phrase TTS WebSockets are used, not ElevenLabs multi-context.
  Multi-context may reduce setup overhead and improve cancellation after native
  playback behavior is proven.
- The Scribe token route, audio URL, permissive development CORS, and V2
  WebSocket need application authentication/rate limiting before internet
  exposure. No deployment was performed.
- Production interruption still needs a real `SpeakerVerifier` result. Activity
  and AirPods are not biometric evidence.
- Linear resampling is a compatibility fallback, not a studio-quality sample
  rate converter.
- Real-user p50/p95, stutter performance, echo, AirPods routing, Bluetooth
  switching, cadence, and subjective feel remain unmeasured.
