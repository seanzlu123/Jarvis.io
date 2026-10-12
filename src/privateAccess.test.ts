import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const native = vi.hoisted(() => ({
  os: "ios",
  get: vi.fn(),
  set: vi.fn(),
  remove: vi.fn(),
}));
vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return native.os;
    },
  },
}));
vi.mock("expo-secure-store", () => ({
  getItemAsync: native.get,
  setItemAsync: native.set,
  deleteItemAsync: native.remove,
}));
vi.mock("./apiConfig", () => ({ API_BASE_URL: "https://fixture.invalid" }));
beforeEach(() => {
  vi.resetModules();
  native.os = "ios";
  native.get.mockReset();
  native.set.mockReset();
  native.remove.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
describe("private testing credential lifecycle", () => {
  it("ignores restored credentials that arrive after a newer enrollment", async () => {
    const { privateAccess } = await import("./privateAccess");
    let resolve!: (stored: string) => void;
    native.get.mockImplementation(
      () => new Promise<string>((r) => (resolve = r)),
    );
    const restoring = privateAccess.restore();
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          Response.json({
            access_token: "new-access",
            principal: "new-principal",
            expires_in_seconds: 1800,
          }),
        ),
    );
    await privateAccess.enroll("fixture-code");
    resolve(
      JSON.stringify({
        token: "old-access",
        principal: "old-principal",
        expires: Date.now() + 5000,
      }),
    );
    await restoring;
    expect(privateAccess.token()).toBe("new-access");
    expect(privateAccess.principal()).toBe("new-principal");
  });
  it("a stale HTTP 401 cannot revoke newer credentials", async () => {
    const { privateAccess, authenticatedFetch } = await import(
      "./privateAccess"
    );
    native.get.mockResolvedValue(
      JSON.stringify({
        token: "old-access",
        principal: "fixture-principal",
        expires: Date.now() + 5000,
      }),
    );
    await privateAccess.restore();
    let resolve!: (result: { status: number }) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) =>
        url.endsWith("/auth/enroll")
          ? Promise.resolve(
              Response.json({
                access_token: "new-access",
                principal: "fixture-principal",
                expires_in_seconds: 1800,
              }),
            )
          : new Promise((r) => (resolve = r)),
      ),
    );
    const old = authenticatedFetch("https://fixture.invalid/chat");
    const failure = expect(old).rejects.toThrow("private_access_required");
    await privateAccess.enroll("fixture-code");
    resolve({ status: 401 });
    await failure;
    expect(privateAccess.token()).toBe("new-access");
  });
  it("publishes restored identity atomically and stores no browser credential", async () => {
    const { privateAccess } = await import("./privateAccess");
    native.get.mockResolvedValue(
      JSON.stringify({
        token: "fixture-access",
        principal: "fixture-principal",
        expires: Date.now() + 5000,
      }),
    );
    const observed: string[] = [];
    privateAccess.subscribe(() => observed.push(privateAccess.principal()!));
    await privateAccess.restore();
    expect(observed).toEqual(["fixture-principal"]);
    await privateAccess.signOut();
    native.os = "web";
    native.get.mockClear();
    await privateAccess.restore();
    expect(native.get).not.toHaveBeenCalled();
  });
  it("bounds the enrollment response body and aborts a hanging network request", async () => {
    vi.useFakeTimers();
    const { privateAccess } = await import("./privateAccess");
    let signal: AbortSignal;
    vi.stubGlobal(
      "fetch",
      vi.fn((_url, init) => {
        signal = init.signal;
        return Promise.resolve({ ok: true, json: () => new Promise(() => {}) });
      }),
    );
    const enrollment = privateAccess.enroll("fixture-code");
    const failure = expect(enrollment).rejects.toThrow("enrollment_timeout");
    await vi.advanceTimersByTimeAsync(10001);
    await failure;
    expect(signal!.aborted).toBe(true);
    expect(privateAccess.ready()).toBe(false);
  });
  it("expires credentials and stops observers before secure storage cleanup completes", async () => {
    vi.useFakeTimers();
    const { privateAccess } = await import("./privateAccess");
    native.get.mockResolvedValue(
      JSON.stringify({
        token: "fixture-access",
        principal: "fixture-principal",
        expires: Date.now() + 1000,
      }),
    );
    await privateAccess.restore();
    native.remove.mockImplementation(() => new Promise(() => {}));
    const observer = vi.fn();
    privateAccess.subscribe(observer);
    await vi.advanceTimersByTimeAsync(1001);
    privateAccess.expire();
    expect(observer).toHaveBeenCalledOnce();
    expect(() => privateAccess.token()).toThrow("private_access_required");
  });
  it("authenticated HTTP failure revokes access without exposing token in the URL", async () => {
    const { privateAccess, authenticatedFetch } = await import(
      "./privateAccess"
    );
    native.get.mockResolvedValue(
      JSON.stringify({
        token: "fixture-access",
        principal: "fixture-principal",
        expires: Date.now() + 5000,
      }),
    );
    await privateAccess.restore();
    const request = vi.fn().mockResolvedValue({ status: 401 });
    vi.stubGlobal("fetch", request);
    await expect(
      authenticatedFetch("https://fixture.invalid/chat"),
    ).rejects.toThrow("private_access_required");
    expect(request.mock.calls[0][0]).not.toContain("fixture-access");
    expect(request.mock.calls[0][1].headers.get("Authorization")).toBe(
      "Bearer fixture-access",
    );
    expect(privateAccess.ready()).toBe(false);
  });
});
