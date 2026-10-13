import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const native = vi.hoisted(() => ({
  os: "ios",
  get: vi.fn(),
  set: vi.fn(),
  remove: vi.fn(),
  api: "https://fixture.invalid",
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
vi.mock("./apiConfig", () => ({ get API_BASE_URL() { return native.api; } }));
beforeEach(() => {
  vi.resetModules();
  native.os = "ios";
  native.api = "https://fixture.invalid";
  native.get.mockReset();
  native.set.mockReset();
  native.remove.mockReset();
});

describe("local developer sign in", () => {
  beforeEach(() => {
    native.os = "web";
    native.api = "http://127.0.0.1:8000";
  });

  it.each([
    "https://ja-dff288fe08874c83bdcb2697e3694404.ecs.us-east-1.on.aws",
    "https://public.example", "http://192.168.1.10:8000",
    "http://127.0.0.1.public.example:8000", "https://user:private@127.0.0.1:8000",
  ])("does not discover or send developer credentials to %s", async (api) => {
    native.api = api;
    const request = vi.fn().mockResolvedValue(Response.json({ developer_login: true }));
    vi.stubGlobal("fetch", request);
    const { privateAccess, supportsDeveloperLogin } = await import("./privateAccess");
    expect(await supportsDeveloperLogin()).toBe(false);
    await expect(privateAccess.developerSignIn("synthetic passphrase")).rejects.toThrow("developer_login_unavailable");
    expect(request).not.toHaveBeenCalled();
  });

  it.each(["ios", "android"])("does not expose local login on a physical %s client", async (os) => {
    native.os = os;
    const request = vi.fn();
    vi.stubGlobal("fetch", request);
    expect(await (await import("./privateAccess")).supportsDeveloperLogin()).toBe(false);
    expect(request).not.toHaveBeenCalled();
  });

  it.each([false, true])("requires the local backend to explicitly advertise support (%s)", async (supported) => {
    const request = vi.fn().mockResolvedValue(Response.json({ developer_login: supported }));
    vi.stubGlobal("fetch", request);
    const { supportsDeveloperLogin } = await import("./privateAccess");
    expect(await supportsDeveloperLogin()).toBe(supported);
    expect(request).toHaveBeenCalledWith("http://127.0.0.1:8000/auth/capabilities", expect.objectContaining({ redirect: "error", cache: "no-store" }));
  });

  it("fails closed on errors, malformed capability responses and a stalled request", async () => {
    const { supportsDeveloperLogin } = await import("./privateAccess");
    const request = vi.fn().mockRejectedValueOnce(new Error("network"))
      .mockResolvedValueOnce(Response.json({ developer_login: "true" }))
      .mockResolvedValueOnce(Response.json({ developer_login: true }, { status: 503 }));
    vi.stubGlobal("fetch", request);
    for (let i = 0; i < 3; i++) expect(await supportsDeveloperLogin()).toBe(false);
    vi.useFakeTimers();
    let signal!: AbortSignal;
    request.mockImplementation((_url, init) => { signal = init.signal; return new Promise(() => {}); });
    const result = supportsDeveloperLogin();
    await vi.advanceTimersByTimeAsync(2001);
    expect(await result).toBe(false);
    expect(signal.aborted).toBe(true);
  });

  it("exchanges a passcode for the usual in-memory browser token without retaining the passcode", async () => {
    const request = vi.fn().mockResolvedValue(Response.json({ access_token: "developer-fixture-token", principal: "developer-fixture", expires_in_seconds: 1800 }));
    const logger = vi.spyOn(console, "log");
    const storage = { setItem: vi.fn() };
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("fetch", request);
    const { privateAccess, authenticatedFetch } = await import("./privateAccess");
    await privateAccess.developerSignIn("  synthetic passphrase  ");
    const [url, init] = request.mock.calls[0];
    expect(url).toBe("http://127.0.0.1:8000/auth/developer");
    expect(JSON.parse(init.body)).toEqual({ passcode: "  synthetic passphrase  " });
    expect(init.redirect).toBe("error");
    expect(privateAccess.token()).toBe("developer-fixture-token");
    expect(privateAccess.principal()).toBe("developer-fixture");
    request.mockResolvedValue(new Response("ok"));
    await authenticatedFetch("http://127.0.0.1:8000/chat");
    expect(request.mock.calls[1][1].headers.get("Authorization")).toBe("Bearer developer-fixture-token");
    expect(storage.setItem).not.toHaveBeenCalled();
    expect(native.set).not.toHaveBeenCalled();
    expect(logger).not.toHaveBeenCalled();
    logger.mockRestore();
  });

  it("rate limiting is distinguishable and a rejected passcode grants no access", async () => {
    const request = vi.fn().mockResolvedValueOnce(new Response("private response omitted", { status: 429 }))
      .mockResolvedValueOnce(new Response("private response omitted", { status: 401 }));
    vi.stubGlobal("fetch", request);
    const { privateAccess } = await import("./privateAccess");
    await expect(privateAccess.developerSignIn("synthetic passphrase")).rejects.toThrow("developer_login_limited");
    await expect(privateAccess.developerSignIn("synthetic passphrase")).rejects.toThrow("enrollment_failed");
    expect(privateAccess.ready()).toBe(false);
  });

  it("sign out cancels an in-flight developer login", async () => {
    let resolve!: (response: Response) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((done) => { resolve = done; })));
    const { privateAccess } = await import("./privateAccess");
    const pending = privateAccess.developerSignIn("synthetic passphrase");
    const rejected = expect(pending).rejects.toThrow("enrollment_cancelled");
    await privateAccess.signOut();
    resolve(Response.json({ access_token: "stale-fixture", principal: "fixture", expires_in_seconds: 1800 }));
    await rejected;
    expect(privateAccess.ready()).toBe(false);
  });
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
