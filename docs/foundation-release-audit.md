# Jarvis foundation final checkpoint audit

Reviewed 2026-10-12 in `C:/Users/seanl/OneDrive/Documents/VS Code/Jarvis.io`.
Branch `main`, origin `https://github.com/seanzlu123/Jarvis.io.git`, starting
local and remote commit `4fba3537212902330a7240e0d1abd9d0e35929b7`.
The other checkout was not accessed. The four foundation reports were read
before source review. This audit supersedes the implementation snapshot's test
counts, fingerprint, advisory count and pre-checkpoint Git status.

## Findings and evidence

| Area / reviewed files | Assessment and limits | Evidence status |
|---|---|---|
| Native repair: patch, manifest, installer, capture clock, experiment configuration and Swift module | Exactly expo-audio 57.0.5; two whitelisted files, normalized SHA256 checks before writes, strict version/tamper failure, postinstall and idempotent checks. Registry tarball SHA512 matched the lockfile, and its two pristine Swift SHA256 values matched the manifest independently. Fresh `npm ci` applied the final Swift repair. Whitespace-safe standard unified context preserves the same Swift hashes and passes standard `git apply --check`, a real registry-source install, repeat install/check and version/tamper tests. Apple host-time conversion, native capture UUID, frame continuity and emitted format are present. Missing markers now fail before legacy-format validation. Partial engine startup is cleaned, and planar/packed mismatch forces conversion. | VERIFIED BY CODE; VERIFIED BY AUTOMATED TEST; NATIVE COMPILATION PENDING |
| Audio ownership: owner, output manager, file output, hook | One serialized foundation owner with immediate lease invalidation and per-hook ownership. Permissions/startup are bounded; stale native effects are ordered before a newer lease. MP3 goes to a cache file and a fresh player with `keepAudioSessionActive: true`. Completion does not intentionally deactivate capture; End releases resources. Preparation, playback start, playback progress and missing buffers have distinct deadlines. A permanently hung raw native operation remains quarantined and may require app restart. | VERIFIED BY CODE; VERIFIED BY AUTOMATED TEST; PHYSICAL DEVICE VALIDATION PENDING |
| Controller and trace | Epoch, recognizer serial and four turn IDs reject stale capture/recognition/backend/output work. Audio sequence/count/size are checked. Stop during permission, restart with old callbacks, old generation errors, double submit, pending preparation cancellation, recognizer loss and sibling provider failures have coverage. React renders controller snapshots; drawer state adds no conversation authority. Same-task audio/done ordering was reproduced as a false delivery and corrected by registering output synchronously. | VERIFIED BY CODE; VERIFIED BY AUTOMATED TEST |
| Scribe client and PCM forwarding | Readiness requires provider session start plus validated capture and backend readiness. Continuous 100 ms mono S16 input, including quiet samples/silence, uses provider VAD and requested keepalives. Plain finals await matching validated word timestamps; manual commits are serialized. Send now is harmless while a provisional automatic final is pending. Empty healthy silence and uncertain speech finals are distinct. Recognition closes before playback, with manual interruption only. Legacy detector/gate/PauseProfile/Turn Manager are outside this path; only their audio-mode constant is reused. | VERIFIED BY CODE; VERIFIED BY AUTOMATED TEST; PHYSICAL DEVICE VALIDATION PENDING |
| V3 frontend/backend, assistant service, progressive TTS | Real loopback HTTP and sockets exercise frontend enrollment, BackendClient, ScribeClient, Controller, CompletedFileOutput, ledger, actual Python middleware/router and assistant service. Paid-provider and native file/player boundaries are fixtures. Version 3, event schemas, identities, history, cancellation, inline MP3/base64 lengths, safe errors and rearm agree. An audio-only retry retained its reply and did not call the model again. PCM remains optional: 40 ms chunks, native-consumed acknowledgments, bounded outstanding audio and queues; no HTTP fallback in V3. | VERIFIED BY CODE; VERIFIED BY AUTOMATED TEST; NATIVE COMPILATION PENDING |
| Auth: middleware, both routers, main routes, privateAccess, operator script | Every paid HTTP route, STT/TTS/chat, token issuance and legacy audio retrieval is protected; both sockets authenticate before provider work. HS256 only, issuer/audience/expiry/iat/jti/sub enforcement; malformed claims/frames fail closed. Offline ten-minute single-use enrollment produces thirty-minute access. CORS allowlist, HTTP/WS byte bounds, quotas, shared work limits, session/turn deadlines and principal-owned V2 audio are implemented. No unauthenticated minting or legacy bypass. Native credentials use SecureStore; browser credentials remain in memory. Stale restore/enroll/401 operations cannot revoke newer credentials. Native Release requires HTTPS; browser Release permits only explicit loopback HTTP for local checks. | VERIFIED BY CODE; VERIFIED BY AUTOMATED TEST |
| Auth deployment boundary | Replay, quotas and active counts are process-local and reset on restart. HTTP/voice share the principal counter; the notes now describe this accurately. Use one worker/process for private testing until distributed controls exist. Logout is local removal, not JWT revocation. A copied access token remains valid until expiry/key rotation. Operator workflow keeps the new key/proofs outside the repository and public bundle; Windows ACL protection is a separate operator obligation. No production key was generated here. | VERIFIED BY CODE; UNRESOLVED for multi-process deployment |
| Product home, gate, DiagnosticsPanel and offline harness | Existing planet, Start, dialogue, typed composer, readiness states, Send now, Stop speaking, End, explicit New conversation and saved-persona Voice Lab are present. Right-side entry and controls have 44-point targets/accessibility labels; keyboard avoidance, safe areas and reduced motion are implemented. Chrome renders at 390x844 pass; native keyboard/VoiceOver/layout remain pending. Voice Lab ends resources while preserving dialogue. Opening Diagnostics creates no provider connection or controller reset. | VERIFIED BY CODE; VERIFIED BY AUTOMATED TEST; PHYSICAL DEVICE VALIDATION PENDING |
| Diagnostic visibility/privacy | Distribution export hides the entry; explicit internal production export enables it with `__DEV__` false. Actual copied JSON is checked for dialogue, response, credential/principal/audio fields and URLs. Offline native exception messages are replaced by a local safe-code allowlist. Screenshot capture waits for the drawer and disables animations; its original premature screenshot was corrected. Reports contain metadata only. Offline pre-login playback uses no providers, and Chrome ran ten real bundled-WAV cycles. Native capture continuity/sound are not inferred from those callbacks. | VERIFIED BY CODE; VERIFIED BY AUTOMATED TEST; PHYSICAL DEVICE VALIDATION PENDING |
| Conversation ledger and retry | Accepted user input, generated content and delivery are separate. Failure keeps accepted input and generated reply; failed/partial output is excluded from heard-reply context. Explicit typed retry reuses one entry. Audio retry reruns only TTS. Text/voice share context; abandoned voice partial/utterance identity is cleared when typing. Diagnostics/Voice Lab preserve context, New conversation clears it, and a principal change clears prior context. Six turns/12,000 characters; ephemeral only. Delivered means sink completion, not proof the person heard audio. | VERIFIED BY CODE; VERIFIED BY AUTOMATED TEST; PHYSICAL DEVICE VALIDATION PENDING |

The [Expo SDK 57 documentation](https://docs.expo.dev/versions/v57.0.0/) and
[versioned audio contract](https://docs.expo.dev/versions/v57.0.0/sdk/audio/)
were consulted before code changes. Installed versions remain Expo 57.0.22,
expo-audio 57.0.5, React Native 0.86.3 and expo-secure-store 57.0.4.
Read-only iOS autolinking search confirms the progressive module remains excluded by autolinking and disabled at runtime.
No Xcode/Swift compilation, iOS build/install, signing change or physical-device
acceptance occurred on Windows.

## Narrow audit repairs

1. Register audio before same-task `done`, preventing premature delivery and dropped playback.
2. Wait for a provisional Scribe final instead of failing Send now; clear abandoned listening text/IDs when typing.
3. Give legacy native buffers the actionable missing-patch error; repair failed native startup cleanup, interleaving conversion and emitted format reporting in the reproducible patch.
4. Sanitize offline/native failure messages before diagnostic export; test the copied report and correct its screenshot timing.
5. Validate auth claim/frame types and UTF-8 byte size; require strict positive safe-integer V3 control identities; restrict the Release HTTP exception to browser loopback.
6. Update three compatible transitive dependencies, add real socket/file-sink integration coverage, and correct documentation/prerequisites/shared-limit descriptions.

## Dependency advisories

Fresh `npm audit --json`: **23 affected-package entries: 7 moderate, 16 high,
0 critical**, reduced from 26/7/18/1. Three underlying advisory families remain;
the count includes propagation through parent packages. The affected leaf packages
are transitive; direct Expo is also reported because it contains them. npm's
production classification includes build tooling below Expo; it does not prove
that those modules execute in the shipped client or Python image.

| Package / dependency path | Assessment / remediation |
|---|---|
| shell-quote 1.10.0 -> **1.12.0**, RN -> React DevTools | Compatible minor update removes the critical command-quoting advisory. React Native loads DevTools under `__DEV__`; its presence alone was not a Release exposure. [Advisory](https://github.com/advisories/GHSA-pqg4-j6r4-53mv). |
| source-map-js 1.2.1 -> **1.2.2**, Expo Metro -> PostCSS | Compatible patch removes indexed-map denial-of-service finding. Build-time map processing is outside product input. [Advisory](https://github.com/advisories/GHSA-68fv-2mgg-jv7q). |
| brace-expansion 5.0.9 -> **5.0.12**, Expo fingerprint -> minimatch | Compatible patch clears three expansion advisories. No major SDK/RN change or forced audit fix. |
| braces 3.0.3, Expo CLI -> Metro file map -> micromatch | UNRESOLVED high nested-pattern stack exhaustion; upstream reports no patched version. Source use is file-watcher/configured glob matching. No Jarvis dialogue/API input reaches it. Development-host risk remains for untrusted tool inputs. [Advisory](https://github.com/advisories/GHSA-vfj7-8cjw-p6xm). |
| node-forge 1.4.0, Expo CLI / code-signing certificates | UNRESOLVED high RSA verification flaw; upstream reports no patched version. Actual certificate verification exists in development code-signing utilities, so this is not dismissed as harmless. No OTA/code-signing certificate configuration is enabled in this app. Jarvis server auth uses PyJWT HS256, not forge. Reassess before using untrusted certificates or signed updates. [Advisory](https://github.com/advisories/GHSA-86w9-cpqp-85rv). |
| uuid 7.0.3, Expo config plugins -> xcode | UNRESOLVED moderate v3/v5/v6 caller-buffer bounds issue; patched 11.1.1 requires a major change. The installed xcode caller uses v4 without a supplied buffer, outside the affected API. [Advisory](https://github.com/advisories/GHSA-w5hq-g745-h8pq). |

Inference from the installed import/caller graph and exported bundle inspection:
the unresolved leaf tooling is outside deployed Jarvis iOS/web runtime and the
Python backend. It remains a maintenance/developer-host risk for trusted-checkout
native compilation. No reachable critical finding remains. The suggested Expo
44/RN 0.72 downgrade was rejected as incompatible. This is not a claim that the
dependency tree is vulnerability-free or that arbitrary tool inputs are safe.

## Final validation

| Gate | Result |
|---|---|
| Full frontend suite after final code/clean install | **310/310**, 40 files |
| Full backend suite | **118/118**; one inherited AnyIO/Starlette deprecation warning |
| TypeScript `--noEmit` | PASS |
| Registry integrity + pristine native hashes | PASS, independently fetched exact lockfile tarball |
| Fresh `npm ci`, postinstall, repeated apply/check, version/tamper tests | PASS |
| Metadata generation | PASS: `foundation-1`, fingerprint **`a777bea451b9dbd3`** |
| Clean production web exports, normal and internal | PASS; PCM false in both |
| Rendered Chrome smoke and screenshot inspection | PASS; login, text/retry, privacy export, Voice Lab retention, readiness failure, ten offline playback cycles |
| Local Docker image build | PASS; no registry push |
| Isolated Docker check | PASS: anonymous health, unauthorized paid routes, configured auth with absent provider keys, no baked `.env`; zero paid calls |
| Working/staged whitespace and secret/file-scope review | PASS |

Native marker **`jarvis-capture-clock-1`**; timing remains unverified until device
calibration. Metadata `baseline_commit` describes generation time and is excluded
from the fingerprint; regenerating after the checkpoint changes that field only
when sources are unchanged. The fingerprint covers the documented source/config
set, not secret files, docs/screenshots, generated native projects or metadata
itself. Mac prebuild may update generated configuration; review those changes and
regenerate metadata before compiling the resulting build.

Historical live-provider smoke files were reviewed, not rerun. Initial strict
counting mismatches remain retained; their cause is UNRESOLVED. Two follow-up
normal/quiet samples matched ten tokens. Those samples do not establish reliability,
speaker identity or absence of plausible hallucinations. Independent model calls
cannot establish an MP3/PCM latency improvement. No acoustic TTFA or p50/p95 claim.

## Remaining release requirements

**NATIVE COMPILATION PENDING:** compile the pinned capture repair and SecureStore
integration on the Mac. The experimental sink stays excluded. This checkpoint is
for that compilation attempt, not distribution/deployment approval.

**PHYSICAL DEVICE VALIDATION PENDING:** complete [foundation acceptance](foundation-acceptance.md):
permission cancellation, speaker/AirPods ten-cycle capture/playback and repeated
conversation turns, clock/sample calibration, quiet/counting/pause/noise tests,
stop/restart/network/expiry/principal-switch tests, route/interruption/background,
keyboard/large text/VoiceOver, real audible output and externally measured latency.

Backend auth/V3 must be configured and deployed to a coordinated private target
before matching-device end-to-end use. Keep keys/proofs outside Git/public env,
restrict origins and initially use one worker/process. Live AWS remains unchanged
and should still be regarded as unprotected by these local changes. No AWS API,
ECR push, Secrets Manager mutation or live configuration change occurred.
Protected backend first, matching enrolled client second; old unauthenticated
binaries are not transparently compatible. V1 remains the source default and
auth-aware rollback. The completed-MP3 sink remains the foundation default.
Do not introduce an anonymous compatibility bypass or enable PCM for this build.

## Checkpoint scope and receipt

The explicit manifest below contains all intended checkpoint files. Credentials,
actual environment files **and the two changed/new environment templates** are
excluded under the task's no-environment-file commit instruction. Setup values
are documented in prose instead. No generated web/native build, cache, private
proof, captured dialogue/audio, private URL or generated AWS JSON is included.
The added WAV is a procedural non-speech chime; screenshots contain synthetic
smoke dialogue only. Tests use clearly non-secret fixtures or ephemeral credentials.

The existing deletion of `backend/.env.example`, `.claude/`, `AGENTS.md`,
`CLAUDE.md`, `artifacts/`, three old orb PNGs, `backend/.dockerignore` and
`ecs-primary-container-audio-fix.json` remain unstaged/untouched. Existing real env
files are ignored and unchanged. The earlier line-ending-only statuses on four
unchanged backend tests are outside the manifest. This is a clean foundation
checkpoint; unrelated local dirt is deliberately retained.

Commit title: `Rebuild Jarvis voice foundation and product UX`. Commit/push happen
after this report's staged review; the final task response provides the actual
commit hash, remote verification and final status. The report cannot embed the
hash of its own commit. Its exact committed file manifest follows.

```text
.dockerignore
.gitignore
App.tsx
README.md
VOICE_SESSION_V2.md
app.json
assets/audio/README.md
assets/audio/isolation-chime.wav
backend/Dockerfile
backend/assistant_service.py
backend/auth.py
backend/llm.py
backend/main.py
backend/progressive_tts.py
backend/pyproject.toml
backend/scripts/foundation_live_smoke.py
backend/scripts/private_access.py
backend/speech_chunker.py
backend/tests/conftest.py
backend/tests/foundation_network_fixture.py
backend/tests/test_audio_fixture.py
backend/tests/test_foundation_protocol.py
backend/tests/test_llm.py
backend/tests/test_main.py
backend/tests/test_private_access.py
backend/tests/test_progressive_tts.py
backend/tests/test_support.py
backend/tests/test_voice_v2.py
backend/uv.lock
backend/voice_v2.py
backend/voice_v3.py
docs/foundation-acceptance.md
docs/foundation-docker-check.json
docs/foundation-findings.md
docs/foundation-implementation.md
docs/foundation-provider-smoke.json
docs/foundation-recognition-followup.json
docs/foundation-release-audit.md
docs/foundation-screenshots/internal-home.png
docs/foundation-screenshots/product-home.png
docs/foundation-screenshots/side-diagnostics.png
docs/foundation-technical-notes.md
modules/jarvis-audio/expo-module.config.json
modules/jarvis-audio/ios/JarvisAudio.podspec
modules/jarvis-audio/ios/JarvisAudioModule.swift
package-lock.json
package.json
patches/expo-audio+57.0.5.patch
patches/expo-audio-57.0.5-manifest.json
scripts/apply-native-patch.cjs
scripts/check-foundation-docker.py
scripts/check-foundation-web.cjs
scripts/configure-native-experiment.cjs
scripts/export-foundation-web.cjs
scripts/write-foundation-build-info.cjs
src/PrivateAccessGate.tsx
src/apiConfig.test.ts
src/apiConfig.ts
src/assistantConversation.test.ts
src/assistantConversation.ts
src/foundationBuildInfo.ts
src/privateAccess.test.ts
src/privateAccess.ts
src/sttClient.ts
src/voiceV2/DiagnosticsPanel.tsx
src/voiceV2/VoiceV2App.tsx
src/voiceV2/audioIsolation.ts
src/voiceV2/audioOutputManager.test.ts
src/voiceV2/audioOutputManager.ts
src/voiceV2/audioSessionOwner.test.ts
src/voiceV2/audioSessionOwner.ts
src/voiceV2/captureClock.ts
src/voiceV2/diagnosticFailure.ts
src/voiceV2/foundationAdapters.test.ts
src/voiceV2/foundationBackendClient.ts
src/voiceV2/foundationConfig.ts
src/voiceV2/foundationController.test.ts
src/voiceV2/foundationController.ts
src/voiceV2/foundationNetwork.test.ts
src/voiceV2/foundationOutput.ts
src/voiceV2/foundationScribeClient.ts
src/voiceV2/foundationTrace.test.ts
src/voiceV2/foundationTrace.ts
src/voiceV2/nativePatch.test.ts
src/voiceV2/nativePcmOutput.ts
src/voiceV2/speechEndBenchmark.test.ts
src/voiceV2/speechEndBenchmark.ts
src/voiceV2/useFoundationSession.ts
tsconfig.json
```

**READY FOR MAC NATIVE COMPILATION**
