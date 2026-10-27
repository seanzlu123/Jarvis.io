import { afterEach, beforeEach, expect, it, vi } from "vitest";
const native = vi.hoisted(() => ({ os: "web", permission: vi.fn(), cached: vi.fn(), watch: vi.fn() }));
vi.mock("react-native", () => ({ Platform: { get OS() { return native.os; } } }));
vi.mock("expo-location", () => ({ requestForegroundPermissionsAsync: native.permission, getLastKnownPositionAsync: native.cached, watchPositionAsync: native.watch, Accuracy: { Balanced: 3 } }));
import { getCurrentLocation, validFix } from "./location";
const position = () => ({ coords: { latitude: 40.79, longitude: -77.86, accuracy: 80 }, timestamp: Date.now() });
beforeEach(() => { native.os = "web"; vi.clearAllMocks(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it("does not obtain location on module import", () => {
  expect(native.permission).not.toHaveBeenCalled();
  expect(native.cached).not.toHaveBeenCalled();
  expect(native.watch).not.toHaveBeenCalled();
});
it("uses browser foreground permission and clears the watch after a fresh fix", async () => {
  const clearWatch = vi.fn();
  const watchPosition = vi.fn((success) => { queueMicrotask(() => success(position())); return 12; });
  vi.stubGlobal("navigator", { geolocation: { watchPosition, clearWatch } });
  const result = await getCurrentLocation(new AbortController().signal);
  expect(result.status).toBe("granted");
  expect(watchPosition).toHaveBeenCalledWith(expect.any(Function), expect.any(Function), { enableHighAccuracy: false, maximumAge: 60000, timeout: 12000 });
  expect(clearWatch).toHaveBeenCalledWith(12);
  expect(native.permission).not.toHaveBeenCalled();
});
it.each([[1, "denied"], [2, "unavailable"], [3, "timeout"]])("handles browser geolocation failure %s", async (code, status) => {
  const clearWatch = vi.fn();
  vi.stubGlobal("navigator", { geolocation: { watchPosition: (_: unknown, fail: (e: unknown) => void) => { queueMicrotask(() => fail({ code })); return 3; }, clearWatch } });
  expect(await getCurrentLocation(new AbortController().signal)).toEqual({ status, fix: null, location: null });
  expect(clearWatch).toHaveBeenCalledWith(3);
});
it("rejects stale or inaccurate fixes and reports timeout", async () => {
  vi.useFakeTimers();
  const clearWatch = vi.fn();
  vi.stubGlobal("navigator", { geolocation: { watchPosition: (success: (p: unknown) => void) => { success({ ...position(), timestamp: Date.now() - 61000 }); return 4; }, clearWatch } });
  const pending = getCurrentLocation(new AbortController().signal);
  await vi.advanceTimersByTimeAsync(15001);
  expect((await pending).status).toBe("timeout");
  expect(clearWatch).toHaveBeenCalledWith(4);
  expect(validFix({ ...position().coords, timestamp: Date.now(), accuracy: 1001 })).toBe(false);
  expect(validFix({ ...position().coords, timestamp: Date.now(), latitude: 91 })).toBe(false);
  expect(validFix({ ...position().coords, timestamp: Date.now(), longitude: NaN })).toBe(false);
});
it("stops browser location observation immediately on Stop", async () => {
  const clearWatch = vi.fn();
  vi.stubGlobal("navigator", { geolocation: { watchPosition: () => 5, clearWatch } });
  const abort = new AbortController();
  const pending = getCurrentLocation(abort.signal);
  abort.abort();
  expect((await pending).fix).toBeNull();
  expect(clearWatch).toHaveBeenCalledWith(5);
});
it("handles browser geolocation absence", async () => {
  vi.stubGlobal("navigator", {});
  expect((await getCurrentLocation(new AbortController().signal)).status).toBe("unavailable");
});
it("cleans up the deadline when browser geolocation throws synchronously", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("navigator", { geolocation: { watchPosition: () => { throw new Error("API disabled"); } } });
  expect((await getCurrentLocation(new AbortController().signal)).status).toBe("unavailable");
  expect(vi.getTimerCount()).toBe(0);
});
it("native denial performs no location lookup", async () => {
  native.os = "ios";
  native.permission.mockResolvedValue({ granted: false });
  expect((await getCurrentLocation(new AbortController().signal)).status).toBe("denied");
  expect(native.cached).not.toHaveBeenCalled();
  expect(native.watch).not.toHaveBeenCalled();
});
it("native foreground permission can reuse a fresh bounded cached fix", async () => {
  native.os = "ios";
  native.permission.mockResolvedValue({ granted: true });
  native.cached.mockResolvedValue(position());
  expect((await getCurrentLocation(new AbortController().signal)).status).toBe("granted");
  expect(native.cached).toHaveBeenCalledWith({ maxAge: 60000, requiredAccuracy: 1000 });
  expect(native.watch).not.toHaveBeenCalled();
});
it("a native watch created after cancellation is removed and grants no fix", async () => {
  native.os = "ios";
  native.permission.mockResolvedValue({ granted: true });
  native.cached.mockResolvedValue(null);
  let resolve!: (subscription: { remove: () => void }) => void;
  native.watch.mockImplementation(() => new Promise(done => { resolve = done; }));
  const abort = new AbortController();
  const pending = getCurrentLocation(abort.signal);
  await vi.waitFor(() => expect(native.watch).toHaveBeenCalled());
  abort.abort();
  const remove = vi.fn();
  resolve({ remove });
  await Promise.resolve();
  expect((await pending).fix).toBeNull();
  expect(remove).toHaveBeenCalledOnce();
});
