import { expect, it } from "vitest";
import { voiceErrorCopy, voiceStateLabels, voiceVisualState } from "./presentation";
it.each(Object.entries(voiceStateLabels))("maps Foundation %s to friendly product copy", (phase, label) => {
  expect(label).not.toMatch(/scribe|generation|ack|buffer|commit|pcm/i);
  expect(voiceVisualState(phase as keyof typeof voiceStateLabels, true)).toMatch(/Idle|Listening|Processing|Speaking/);
});
it("keeps provider/internal errors out of the product", () => {
  expect(voiceErrorCopy("scribe_connection_failed")).toBe("Couldn’t hear that. Try again.");
  expect(voiceErrorCopy("generation_id_invalid")).not.toContain("generation");
  expect(voiceErrorCopy("native_capture_required")).toContain("iPhone app");
  expect(voiceErrorCopy("microphone_permission_denied")).toContain("Microphone access");
});
