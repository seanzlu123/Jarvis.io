# Jarvis physical acceptance

Use a newly compiled foundation binary and matching authenticated backend. Start with the completed-file sink, Diagnostics enabled internally, and the progressive experiment disabled. Match the build fingerprint and observed capture patch in the report. Native compilation, speaker/AirPods behavior and acoustic timing have not been verified by this implementation.

## First seven checks

1. Open normal Jarvis UX and enroll with the private ten-minute code. The home should show the planet, Start conversation, message composer and voice choice.
2. Tap Start and grant microphone permission. Getting ready must remain until backend, capture and Scribe are ready. Verify Listening, live transcript and changing capture-frame counts.
3. Ask three short questions consecutively. Hear each complete answer and verify rearming to Listening. Do not infer audible sound from Speaking or player callbacks alone.
4. Count only to ten and stop. Check the accepted transcript and reply for invented continuation. Save the failure as a recognition failure even if timing looks good.
5. Test a natural thinking pause, fillers and a changed thought. Check premature finalization and late continuation before playback. Automatic barge-in is unavailable; use Stop speaking during replies.
6. Open and close the right-side Diagnostics drawer during the same conversation. It must preserve the controller, microphone and memory. Voice Lab deliberately ends voice resources, but returning should preserve dialogue.
7. If anything stalls, copy/share one metadata report before New conversation. Record separately whether sound was heard, the output device, network condition and observed action. Do not attach private enrollment codes.

## Ten cycle audio and route checks

Run each offline Diagnostics mode for ten cycles: microphone off, capture plus default player, capture plus retained-session player. The test confirmation ends a live session. Repeat all modes on iPhone speaker and AirPods. Hear the actual bundled chime on every cycle; require fresh capture buffers after each completion in the two capture modes. A callbacks pass is not physical sound verification. Review failed partial-cycle results as well as successful runs. The harness can also run before sign-in with no AWS/provider connection.

Then run ten ordinary voice questions on each route, recording first-session preparation separately from warm turns. Include quiet speech, counting followed by silence, room/fan noise, fillers, 0.9–2 second thinking pauses and revisions. Check capture time versus sample-position time over at least 30 seconds. Timing must remain labelled unverified until this calibration is independently assessed.

During replies, repeatedly tap Stop speaking, End and Start; confirm prompt silence, no duplicate request, no stale reply/final/error and eventual real readiness. End while a permission/startup operation is pending, then grant permission; no old start may resurrect capture. Deny permission, grant it through Settings, and recover. End must release the microphone and sockets; background/lock must stop foreground capture.

Switch speaker/AirPods, disconnect/reconnect Bluetooth, interrupt with a phone call and background/foreground the app. The safe result is an ended/error session followed by an explicit fresh Start, without old speech replay. Actual route/category values may be unavailable in the baseline build; do not treat requested routing as observed routing. Compile and test the optional observer/PCM module separately before depending on its route events.

Disable networking during token setup, listening, model generation and playback; restore it and explicitly retry. Confirm accepted text remains visible, stale microphone audio is not replayed, TTS failure does not erase the request, and Play reply again synthesizes the retained answer without a second model call. Test access expiry, a fresh same-principal enrollment and a different principal; the latter must clear prior dialogue.

Use a small iPhone, keyboard open, maximum supported text size, reduced motion and VoiceOver. Check all controls remain reachable and distinctly labelled, including Send now versus Stop speaking. Inspect Diagnostics while audio runs and check that its one-second refresh does not materially change timing. Distribution builds should hide its entry by default.

## Progressive experiment and latency

Only after successful native compilation, validate PCM format, ten repeated turns, bounded queue duration/consumed acknowledgments, underrun/stall failure, generation cancellation, first syllables, phrase gaps and route changes. Compare it to the MP3 sink using the same prerecorded request/response audio and matched schedules. Do not enable continuous recognition during playback without proven echo control.

For acoustic latency, externally record the last real user speech and first audible output on speaker and AirPods. Keep these separate from STT final, server audio availability, player status and native render timing. Include failures and cold setup; report a median/p95 only after enough valid, representative samples. The initial 1.5–2 second warm-turn median is a planning goal, not an observed result. Any native failure, ghost transcription or missed audible cycle keeps physical acceptance pending.
