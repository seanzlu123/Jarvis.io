import type { FoundationPhase } from "../voiceV2/foundationController";
export const voiceStateLabels: Record<FoundationPhase, string> = {
  idle: "Ready when you are", preparing: "Getting ready…", listening: "Listening…",
  committing: "Thinking…", thinking: "Thinking…", buffering: "Thinking…",
  speaking: "Speaking…", error: "Let’s try again",
};
export function voiceVisualState(phase: FoundationPhase, wanted: boolean) {
  return phase === "speaking" ? "Speaking" : ["thinking", "buffering", "committing"].includes(phase) ? "Processing" : wanted ? "Listening" : "Idle";
}
export function voiceErrorCopy(reason: string) {
  if (reason.includes("permission")) return "Microphone access is needed. Allow it in Settings, then try again.";
  if (reason === "native_capture_required") return "Voice is available in the iPhone app. You can type here.";
  if (reason === "native_clock_patch_missing") return "Voice needs the updated app build. You can still type.";
  if (reason.includes("recognition") || reason.includes("scribe")) return "Couldn’t hear that. Try again.";
  if (reason.includes("audio") || reason.includes("playback") || reason.includes("capture")) return "Audio couldn’t start. Tap to retry.";
  return "The connection was interrupted. Try again when you’re ready.";
}
