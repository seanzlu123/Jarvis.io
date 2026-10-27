import { expect, it } from "vitest";
import { safeSource, validToolDisplay } from "./types";
import { validateFoundationEvent } from "../voiceV2/foundationBackendClient";
import { vi } from "vitest";
vi.mock("../apiConfig", () => ({ API_BASE_URL: "http://127.0.0.1:8000" }));
vi.mock("react-native", () => ({ Platform: { OS: "web" } }));
vi.mock("expo-secure-store", () => ({}));
const id = { session_epoch: 1, utterance_id: 2, commit_sequence: 3, generation_id: 4 };
it.each(["https://attacker.invalid/", "javascript:alert(1)", "https://www.google.com.evil.test/maps", "https://www.google.com/maps?key=private", "https://user:private@www.google.com/maps"])("rejects unsafe provider source %s", url => {
  expect(safeSource({ title: "source", url })).toBe(false);
});
it("validates bounded source/type/turn identity before exposing a tool result", () => {
  const result = { kind: "route", destination_ref: "place_" + "a".repeat(16), travel_mode: "WALK", duration_seconds: 720, distance_meters: 900, estimated: true, walking_warning: "Paths may be missing", sources: [{ title: "Google Maps", url: "https://www.google.com/maps/dir/fixture" }] };
  expect(validToolDisplay(result)).toBe(true);
  expect(validateFoundationEvent({ ...id, type: "tool.result", name: "compute_routes", result })).toBe(true);
  expect(validateFoundationEvent({ ...id, type: "tool.result", name: "get_weather", result })).toBe(false);
  expect(validateFoundationEvent({ ...id, generation_id: 0, type: "tool.result", name: "compute_routes", result })).toBe(false);
  expect(validToolDisplay({ ...result, duration_seconds: -1 })).toBe(false);
  expect(validToolDisplay({ ...result, sources: [{ title: "source", url: "https://attacker.invalid" }] })).toBe(false);
});
it("validates the one-location request identity without accepting other capabilities", () => {
  expect(validateFoundationEvent({ ...id, type: "context.request", request_id: "a".repeat(32), capability: "location" })).toBe(true);
  expect(validateFoundationEvent({ ...id, type: "context.request", request_id: "a".repeat(32), capability: "shell" })).toBe(false);
  expect(validateFoundationEvent({ ...id, type: "context.request", request_id: "arbitrary", capability: "location" })).toBe(false);
});
