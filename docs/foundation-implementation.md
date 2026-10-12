# Jarvis foundation implementation

This is the implementation snapshot before the final checkpoint review. The
[final audit](foundation-release-audit.md) supersedes its test totals, source
fingerprint, advisory count and Git checkpoint status; the native/physical limits remain.

The foundation repair is implemented locally, with a conversation home, one controller, continuous recognition input, authenticated protocol v3, bounded work, and a reproducible iOS capture patch. Automated validation passes. Native compilation and physical iPhone/AirPods acceptance remain outstanding. The default output is the completed-file rollback; the progressive Swift sink is an excluded, uncompiled experiment.

| Completion category | Result |
|---|---|
| CODE IMPLEMENTED | Local source, tests, locks, native patch, UX, diagnostics and offline harness |
| AUTOMATED TESTS PASSED | 300 frontend tests across 39 files; 105 backend tests; TypeScript; clean web exports and rendered smoke; local Docker checks |
| NATIVE COMPILED | No. Windows has no Xcode/iOS simulator toolchain |
| PHYSICAL IPHONE/AIRPODS VERIFIED | No |
| NOT YET VERIFIED | Native patch compilation/calibration, repeated native playback, actual routes, acoustic latency, echo behavior, large text/VoiceOver and account retention controls |

This is a local implementation handoff, not a production-ready claim. **Backend redeploy required: yes. Native rebuild required: yes**, including the normal capture repair and SecureStore integration. No AWS configuration, live deployment, signing identity or phone installation was changed. The existing live deployment is not protected by this local authentication implementation.

Reviewed source fingerprint: `75fdd73d96c57c12` (`foundation-1`). Regenerate it before building after any source changes; compare it with Diagnostics alongside the observed native capture patch marker.

## Workspace and preserved baseline

The active root is `C:/Users/seanl/OneDrive/Documents/VS Code/Jarvis.io`, `main`, commit `4fba3537212902330a7240e0d1abd9d0e35929b7`, origin `seanzlu123/Jarvis.io`. The other checkout was not opened or merged. The existing deletion of `backend/.env.example`, `.claude/`, `AGENTS.md`, `CLAUDE.md`, `artifacts/`, old orb assets, `backend/.dockerignore` and temporary AWS JSON remain intact. No files were staged, committed, pushed, stashed or reset. Existing secret files were not edited or printed.

## What changed

The opt-in `v2` app now uses `VoiceV2App -> useFoundationSession -> FoundationController`, rather than the old session machine, RMS admission gate, adaptive Turn Manager and PauseProfile stack. Provider VAD owns automatic endpointing; Send now is a serialized override. Recognition closes before assistant audio is enqueued. Interruption is explicitly manual until echo control is physically validated.

`AudioSessionOwner` serializes native effects and invalidates leases immediately. The pinned Expo patch converts host ticks with Apple's API, includes frame position and capture-session identity, and refuses unsafe converter fallback. Output keeps the shared session active across phrase completion; End releases capture and activation. A missing-buffer watchdog checks live delivery, not a stale format label.

`/voice/v3` authenticates before paid work, carries coherent turn identities, supervises model/TTS tasks together and delivers audio inline over the same socket. It has no process-local HTTP audio lookup. The assistant service accepts text/context separately from audio delivery. Accepted input, generated text and delivery status stay separate; typed and spoken turns share bounded ephemeral memory.

The main screen has a clear Start control, readable dialogue, text composer, Send now, Stop speaking, End conversation, New conversation and saved-persona Voice Lab. Diagnostics is a secondary right-side drawer, enabled in development or explicitly opted-in internal Release builds. Inspection preserves the live controller. Invasive audio tests explicitly end the session. An offline diagnostic entry before login can run the bundled audio harness without provider access.

The complete [finding-by-finding tracker](foundation-findings.md) records evidence, changed files, tests and remaining risk. [Technical notes](foundation-technical-notes.md) explain ownership, timing, auth and rollout. [Acceptance instructions](foundation-acceptance.md) are the next physical validation step.

## Rendered screenshots

These are actual Chrome renders at 390 × 844, with mocked enrollment/provider responses. They are not native-device screenshots. The normal distribution export has Diagnostics disabled; the internal export shows its side entry and sheet.

![Distribution conversation home](foundation-screenshots/product-home.png)

![Internal home with side Diagnostics](foundation-screenshots/internal-home.png)

![Internal Diagnostics drawer](foundation-screenshots/side-diagnostics.png)

## Validation and benchmark limits

The baseline suites passed 243 frontend and 78 backend tests. New tests exercise controller transitions, actual network adapters with only their external sockets mocked, stale callbacks, delayed native startup/permissions, native capture IDs, preparation hangs, post-start playback stalls, ten capture/playback cycles, schema validation, backpressure and authentication. The bundled MIT chime is a real decodable 24 kHz mono WAV. Chrome additionally completed ten playback cycles before sign-in; native capture continuity still requires the device harness.

Two clean exports prove the public presentation flag works independently of `__DEV__`. The rendered smoke covers login, typed generation, explicit retry without duplicate dialogue entries, web voice readiness failure, Voice Lab return and non-invasive diagnostics. iOS permission dialogs, native speaking state, software keyboard, routes and accessibility require physical checks. Docker built locally and passed anonymous health, unauthorized paid-route rejection, authenticated missing-provider failure and `.env` exclusion. A transient Docker context lock was avoided with an explicit local engine endpoint; the first validation helper used system Python instead of the image virtual environment and was corrected before the successful check.

| Small live smoke | Observed result | Interpretation |
|---|---|---|
| Initial counting, normal / 0.12 volume | One timestamped final each; strict matcher failed both | Retained failures. The old matcher flag cannot distinguish formatting from recognition error; the original cause remains unresolved |
| Bounded recognition follow-up | Ten expected tokens at both levels; no nonempty partials after the final | Two samples on a newly generated fixture; not a reliability estimate |
| Server completed MP3 | First text 2453.9 ms; first audio available 2905.2 ms; one segment | Server availability, simulated sink |
| Server PCM | First text 1159.7 ms; first audio available 1402.9 ms; 43 chunks | Progressive provider/protocol proof, simulated acknowledgments |

The server calls used the same question but independent model generations. Their difference cannot be attributed entirely to the output transport. Within each recognition run the quiet case scaled the same generated fixture; fixtures differed between runs. Recognition first partials were approximately 2.5–2.7 seconds after connection/start, consistent with a substantial initial processing buffer. No warm-turn distribution, native render benchmark, physical acoustic TTFA, median or p95 was established. The 1.5–2 second warm acoustic goal remains a goal. Raw metadata results are retained in [initial smoke](foundation-provider-smoke.json), [recognition follow-up](foundation-recognition-followup.json) and [Docker check](foundation-docker-check.json).

The retained legacy synthetic admission comparison now uses identical transcripts and policy schedules for both variants. Counting commits at 900 ms in both; gated input sends fewer frames. That result does not prove improved transcription or validate the new provider-VAD policy. Legacy heuristic tests remain rollback coverage and are not physical evidence.

## Dependencies and remaining risks

Installed versions: Expo 57.0.22, expo-audio 57.0.5, React Native 0.86.3, React 19.2.3. Added expo-secure-store 57.0.4 and PyJWT 2.15.1; expo-audio is pinned exactly. The two-file, hash-checked patch runs during installation and has clean-install/idempotence tests. No major provider/model upgrade was made. Normal autolinking excludes `jarvis-audio`; enabling it requires a deliberate build-time action, compilation and separate runtime opt-in.

The current npm audit still reports 26 inherited advisories: 7 moderate, 18 high and 1 critical. They were not hidden or addressed with an unrelated major SDK downgrade. Provider VAD and word timestamps are provider evidence, not independent hallucination detection or speaker authorization. Plausible false transcripts from noise can still pass structural validation. The default MP3 sink still creates completed phrase files/players and can have inter-phrase gaps. Progressive native code may fail compilation or device behavior; it must remain disabled until tested. Quotas and enrollment replay protection are per process, not shared across AWS tasks. [Operator notes](foundation-technical-notes.md#private-access-setup) describe that boundary and the coordinated migration required for older unauthenticated binaries.
