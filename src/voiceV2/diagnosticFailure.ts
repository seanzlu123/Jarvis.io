// Diagnostics never carry exception messages from native code or providers.
// Only these local, content-free failure codes are permitted.
const codes = new Set([
  "harness_cancelled", "harness_failed", "harness_playback_error",
  "harness_playback_timeout", "harness_capture_missing", "harness_start_not_observed",
  "harness_preparation_timeout", "harness_cleanup_timeout", "harness_cleanup_failed",
  "native_capture_required", "native_clock_patch_missing", "capture_format_invalid",
  "capture_identity_missing", "capture_discontinuity", "capture_format_changed",
  "capture_clock_mismatch", "clock_comparison_unavailable", "microphone_permission_denied",
  "microphone_permission_timeout", "audio_owner_busy", "audio_start_timeout",
  "audio_start_cancelled", "capture_start_timeout", "capture_start_cancelled",
]);
export function diagnosticFailure(error: unknown, fallback = "harness_failed") {
  const reason = error instanceof Error ? error.message : "";
  const ownerCodes: Record<string, string> = {
    permission_denied: "microphone_permission_denied",
    permission_timeout: "microphone_permission_timeout",
    audio_session_owned: "audio_owner_busy",
    audio_cancelled: "audio_start_cancelled",
  };
  if (Object.hasOwn(ownerCodes, reason)) return ownerCodes[reason];
  return codes.has(reason) ? reason : fallback;
}
