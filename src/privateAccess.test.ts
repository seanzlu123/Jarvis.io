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
  vi.stubGlobal("__DEV__", true);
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
    "https://jarvis-backend-cmyi.onrender.com",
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

  it.each([false, undefined])("blocks developer login in release/unknown builds (%s) even for loopback", async (development) => {
    vi.stubGlobal("__DEV__", development);
    const request = vi.fn().mockResolvedValue(Response.json({ developer_login: true }));
    vi.stubGlobal("fetch", request);
    const { privateAccess, supportsDeveloperLogin } = await import("./privateAccess");
    expect(await supportsDeveloperLogin()).toBe(false);
    await expect(privateAccess.developerSignIn("synthetic passphrase")).rejects.toThrow("developer_login_unavailable");
    expect(request).not.toHaveBeenCalled();
  });

  it.each(["http://localhost:8000", "http://[::1]:8000"])("discovers explicitly enabled local development at %s", async (api) => {
    native.api = api;
    const request = vi.fn().mockResolvedValue(Response.json({ developer_login: true }));
    vi.stubGlobal("fetch", request);
    expect(await (await import("./privateAccess")).supportsDeveloperLogin()).toBe(true);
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
  vi.restoreAllMocks();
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

describe("permanent private login and device refresh", () => {
  const passphrase = "  synthetic permanent passphrase  ";
  function reply(extra: Record<string, unknown> = {}) {
    return { access_token: "fixture-access", principal: "fixture-principal", expires_in_seconds: 1800,
      device_token: "fixture-device-secret", device_expires_in_seconds: 7776000, ...extra };
  }
  function stored(extra: Record<string, unknown> = {}) {
    return JSON.stringify({ token: "fixture-access", principal: "fixture-principal", expires: Date.now() + 1800_000,
      deviceToken: "fixture-device-secret", deviceExpires: Date.now() + 7776000_000,
      apiBase: native.api, ...extra });
  }

  it("uses the permanent login endpoint and persists both credentials only in SecureStore", async () => {
    const request = vi.fn().mockResolvedValue(Response.json(reply()));
    const storage = { setItem: vi.fn() };
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("sessionStorage", storage);
    vi.stubGlobal("fetch", request);
    const { privateAccess } = await import("./privateAccess");
    await privateAccess.signIn(passphrase);
    expect(request).toHaveBeenCalledWith("https://fixture.invalid/auth/private-login", expect.objectContaining({
      redirect: "error", cache: "no-store", body: JSON.stringify({ code: passphrase }),
    }));
    expect(privateAccess.token()).toBe("fixture-access");
    const [key, serialized] = native.set.mock.calls[0];
    expect(key).toBe("jarvis.private.access.v1");
    const value = JSON.parse(serialized);
    expect(value.deviceToken).toBe("fixture-device-secret");
    expect(value.deviceExpires - value.expires).toBe(7776000_000 - 1800_000);
    expect(value.apiBase).toBe(native.api);
    expect(serialized).not.toContain(passphrase);
    expect(storage.setItem).not.toHaveBeenCalled();
  });

  it("keeps browser access and device proofs in memory only", async () => {
    native.os = "web";
    vi.useFakeTimers();
    const request = vi.fn().mockResolvedValueOnce(Response.json(reply()))
      .mockResolvedValueOnce(Response.json(reply({ access_token: "renewed-browser" })));
    vi.stubGlobal("fetch", request);
    const { privateAccess } = await import("./privateAccess");
    await privateAccess.signIn(passphrase);
    await vi.advanceTimersByTimeAsync(1800_001);
    expect(await privateAccess.freshToken()).toBe("renewed-browser");
    expect(native.set).not.toHaveBeenCalled();
    expect(native.get).not.toHaveBeenCalled();
  });

  it("restores an unexpired stored device session without prompting or network work", async () => {
    native.get.mockResolvedValue(stored());
    const request = vi.fn();
    vi.stubGlobal("fetch", request);
    const { privateAccess } = await import("./privateAccess");
    await privateAccess.restore();
    expect(privateAccess.ready()).toBe(true);
    expect(privateAccess.principal()).toBe("fixture-principal");
    expect(privateAccess.restoring()).toBe(false);
    expect(request).not.toHaveBeenCalled();
  });

  it.each([null, "expired-access"])("launch refreshes a valid device session with absent/expired access (%s)", async (token) => {
    native.get.mockResolvedValue(stored({ token, expires: Date.now() - 1 }));
    const request = vi.fn().mockResolvedValue(Response.json(reply({ access_token: "restored-access" })));
    vi.stubGlobal("fetch", request);
    const { privateAccess } = await import("./privateAccess");
    await privateAccess.restore();
    expect(privateAccess.ready()).toBe(true);
    expect(privateAccess.token()).toBe("restored-access");
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0][0]).toBe("https://fixture.invalid/auth/refresh");
    expect(JSON.parse(request.mock.calls[0][1].body)).toEqual({ device_token: "fixture-device-secret" });
    expect(JSON.parse(native.set.mock.calls[0][1]).deviceToken).toBe("fixture-device-secret");
  });

  it("logs out by removing both proofs, identity and SecureStore session", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(reply())));
    const { privateAccess } = await import("./privateAccess");
    await privateAccess.signIn(passphrase);
    await privateAccess.signOut();
    expect(native.remove).toHaveBeenCalledWith("jarvis.private.access.v1");
    expect(privateAccess.ready()).toBe(false);
    expect(privateAccess.principal()).toBeNull();
    await expect(privateAccess.freshToken()).rejects.toThrow("private_access_required");
  });

  it.each([401, 403, 200])("invalid refresh removes device proof and returns to login (%s)", async (status) => {
    native.get.mockResolvedValue(stored({ expires: Date.now() - 1 }));
    const request = vi.fn().mockResolvedValue(status === 200 ? Response.json({ ...reply(), principal: "unexpected-principal" })
      : new Response("private response must be hidden", { status }));
    vi.stubGlobal("fetch", request);
    const { privateAccess } = await import("./privateAccess");
    await privateAccess.restore();
    expect(privateAccess.ready()).toBe(false);
    expect(privateAccess.principal()).toBeNull();
    expect(native.remove).toHaveBeenCalled();
    expect(privateAccess.restoring()).toBe(false);
  });

  it.each(["expired-device", "other-backend"])("does not send unusable stored credentials (%s)", async (kind) => {
    const request = vi.fn();
    vi.stubGlobal("fetch", request);
    const { privateAccess } = await import("./privateAccess");
    native.get.mockResolvedValue(kind === "expired-device"
      ? stored({ token: null, expires: 0, deviceExpires: Date.now() - 1 })
      : stored({ apiBase: "https://other-fixture.invalid" }));
    await privateAccess.restore();
    expect(privateAccess.ready()).toBe(false);
    expect(request).not.toHaveBeenCalled();
  });

  it("refreshes proactively before expiry and before opening a long voice session", async () => {
    vi.useFakeTimers();
    const request = vi.fn().mockResolvedValueOnce(Response.json(reply()))
      .mockResolvedValue(Response.json(reply({ access_token: "renewed-access" })));
    vi.stubGlobal("fetch", request);
    const { privateAccess } = await import("./privateAccess");
    await privateAccess.signIn(passphrase);
    await vi.advanceTimersByTimeAsync(11 * 60_000);
    expect(await privateAccess.freshToken(21 * 60_000)).toBe("renewed-access");
    await vi.advanceTimersByTimeAsync(29 * 60_000 + 1000);
    privateAccess.expire();
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(3));
    expect(privateAccess.ready()).toBe(true);
  });

  it("shares one refresh among concurrent expired-access requests", async () => {
    vi.useFakeTimers();
    const request = vi.fn().mockResolvedValueOnce(Response.json(reply()));
    vi.stubGlobal("fetch", request);
    const { privateAccess, authenticatedFetch } = await import("./privateAccess");
    await privateAccess.signIn(passphrase);
    await vi.advanceTimersByTimeAsync(1800_001);
    let finish!: (value: Response) => void;
    request.mockImplementation((url) => url.endsWith("/auth/refresh")
      ? new Promise<Response>((resolve) => { finish = resolve; }) : Promise.resolve(new Response("ok")));
    const first = authenticatedFetch("https://fixture.invalid/chat");
    const second = authenticatedFetch("https://fixture.invalid/tts");
    expect(request.mock.calls.filter(([url]) => url.endsWith("/auth/refresh"))).toHaveLength(1);
    finish(Response.json(reply({ access_token: "shared-refreshed-access" })));
    await Promise.all([first, second]);
    for (const [url, init] of request.mock.calls.slice(2)) {
      expect(url).not.toContain("fixture-device-secret");
      expect(init.headers.get("Authorization")).toBe("Bearer shared-refreshed-access");
    }
  });

  it("does not resurrect a device session when refresh completes after logout", async () => {
    vi.useFakeTimers();
    const request = vi.fn().mockResolvedValueOnce(Response.json(reply()));
    vi.stubGlobal("fetch", request);
    const { privateAccess } = await import("./privateAccess");
    await privateAccess.signIn(passphrase);
    await vi.advanceTimersByTimeAsync(1800_001);
    let finish!: (value: Response) => void;
    request.mockImplementation(() => new Promise<Response>((resolve) => { finish = resolve; }));
    const refresh = privateAccess.freshToken();
    const failed = expect(refresh).rejects.toThrow("private_access_required");
    await privateAccess.signOut();
    finish(Response.json(reply({ access_token: "stale-refresh" })));
    await failed;
    expect(privateAccess.principal()).toBeNull();
    expect(privateAccess.ready()).toBe(false);
    expect(native.set).toHaveBeenCalledTimes(1);
  });

  it("a newer login wins over a stale refresh response", async () => {
    vi.useFakeTimers();
    const request = vi.fn().mockResolvedValueOnce(Response.json(reply()));
    vi.stubGlobal("fetch", request);
    const { privateAccess } = await import("./privateAccess");
    await privateAccess.signIn(passphrase);
    await vi.advanceTimersByTimeAsync(1800_001);
    let finish!: (value: Response) => void;
    request.mockImplementationOnce(() => new Promise<Response>((resolve) => { finish = resolve; }));
    const refresh = privateAccess.freshToken();
    const failed = expect(refresh).rejects.toThrow("private_access_required");
    request.mockResolvedValue(Response.json(reply({ access_token: "new-login", device_token: "new-device", principal: "new-principal" })));
    await privateAccess.signIn("new synthetic passphrase");
    finish(Response.json(reply({ access_token: "stale-refresh" })));
    await failed;
    expect(privateAccess.token()).toBe("new-login");
    expect(privateAccess.principal()).toBe("new-principal");
  });

  it("preserves the stored device proof after transient refresh failure and retries on next launch", async () => {
    native.get.mockResolvedValue(stored({ expires: Date.now() - 1 }));
    const request = vi.fn().mockRejectedValueOnce(new Error("raw-network-secret"));
    vi.stubGlobal("fetch", request);
    const { privateAccess } = await import("./privateAccess");
    await privateAccess.restore();
    expect(privateAccess.ready()).toBe(false);
    expect(native.remove).not.toHaveBeenCalled();
    request.mockResolvedValue(Response.json(reply({ access_token: "recovered-access" })));
    await privateAccess.restore();
    expect(privateAccess.token()).toBe("recovered-access");
  });

  it("refreshes future access after a 401 without replaying paid requests", async () => {
    const request = vi.fn().mockResolvedValueOnce(Response.json(reply()))
      .mockResolvedValueOnce(new Response("unauthorized", { status: 401 }))
      .mockResolvedValueOnce(Response.json(reply({ access_token: "after-401" })));
    vi.stubGlobal("fetch", request);
    const { privateAccess, authenticatedFetch } = await import("./privateAccess");
    await privateAccess.signIn(passphrase);
    await expect(authenticatedFetch("https://fixture.invalid/chat", { method: "POST" })).rejects.toThrow("private_access_required");
    expect(privateAccess.token()).toBe("after-401");
    expect(request.mock.calls.filter(([url]) => url.endsWith("/chat"))).toHaveLength(1);
  });

  it("serializes logout deletion after a pending SecureStore write", async () => {
    const events: string[] = [];
    let finish!: () => void;
    native.set.mockImplementation(() => new Promise<void>((resolve) => { events.push("write-start"); finish = resolve; }));
    native.remove.mockImplementation(async () => { events.push("delete"); });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(reply())));
    const { privateAccess } = await import("./privateAccess");
    const signingIn = privateAccess.signIn(passphrase);
    const failed = expect(signingIn).rejects.toThrow("enrollment_cancelled");
    await vi.waitFor(() => expect(events).toEqual(["write-start"]));
    const signingOut = privateAccess.signOut();
    expect(privateAccess.ready()).toBe(false);
    finish();
    await Promise.all([failed, signingOut]);
    expect(events).toEqual(["write-start", "delete"]);
  });

  it("fails a permanent login safely if SecureStore cannot save the device proof", async () => {
    native.set.mockRejectedValue(new Error("raw-keychain-credential"));
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(reply())));
    const { privateAccess } = await import("./privateAccess");
    await expect(privateAccess.signIn(passphrase)).rejects.toThrow("secure_storage_unavailable");
    expect(privateAccess.ready()).toBe(false);
    expect(privateAccess.principal()).toBeNull();
    expect(native.remove).toHaveBeenCalled();
  });

  it("reports throttling and redacts raw server/network details", async () => {
    const request = vi.fn().mockResolvedValueOnce(new Response("private verifier and supplied passphrase", { status: 429 }))
      .mockRejectedValueOnce(new Error("raw private verifier and passphrase"));
    vi.stubGlobal("fetch", request);
    const { privateAccess } = await import("./privateAccess");
    await expect(privateAccess.signIn(passphrase)).rejects.toThrow("private_login_limited");
    await expect(privateAccess.signIn(passphrase)).rejects.toThrow(/^enrollment_failed$/);
    expect(privateAccess.ready()).toBe(false);
  });

  it("does not expose credentials through diagnostics or console output", async () => {
    const logs = [vi.spyOn(console, "log"), vi.spyOn(console, "warn"), vi.spyOn(console, "error")];
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(reply())));
    const { privateAccess } = await import("./privateAccess");
    const { FoundationTrace } = await import("./voiceV2/foundationTrace");
    await privateAccess.signIn(passphrase);
    const diagnostic = JSON.stringify(new FoundationTrace({ session_epoch: 1, utterance_id: 1,
      commit_sequence: 1, generation_id: 1 }).snapshot());
    for (const secret of [passphrase, "fixture-access", "fixture-device-secret"]) {
      expect(diagnostic).not.toContain(secret);
      expect(JSON.stringify(privateAccess)).not.toContain(secret);
    }
    for (const log of logs) expect(log).not.toHaveBeenCalled();
  });

  it("cannot restore a logged-out session before queued keychain deletion finishes", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(reply())));
    const { privateAccess } = await import("./privateAccess");
    await privateAccess.signIn(passphrase);
    native.get.mockResolvedValue(stored());
    let finish!: () => void;
    native.remove.mockImplementation(() => new Promise<void>((resolve) => { finish = resolve; }));
    const logout = privateAccess.signOut();
    await privateAccess.restore();
    expect(native.get).not.toHaveBeenCalled();
    expect(privateAccess.ready()).toBe(false);
    expect(privateAccess.principal()).toBeNull();
    await vi.waitFor(() => expect(finish).toBeDefined());
    finish();
    await logout;
  });

  it("does not let a late restore overwrite logout", async () => {
    let finish!: (value: string) => void;
    native.get.mockImplementation(() => new Promise<string>((resolve) => { finish = resolve; }));
    const { privateAccess } = await import("./privateAccess");
    const restoring = privateAccess.restore();
    await privateAccess.signOut();
    finish(stored());
    await restoring;
    expect(privateAccess.ready()).toBe(false);
    expect(privateAccess.principal()).toBeNull();
  });

  it("rejects an obsolete refresh after its SecureStore write overlaps a newer login", async () => {
    vi.useFakeTimers();
    const request = vi.fn().mockResolvedValueOnce(Response.json(reply()));
    vi.stubGlobal("fetch", request);
    const { privateAccess } = await import("./privateAccess");
    await privateAccess.signIn(passphrase);
    await vi.advanceTimersByTimeAsync(1800_001);
    let finish!: () => void;
    native.set.mockClear();
    native.set.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
    request.mockResolvedValueOnce(Response.json(reply({ access_token: "refreshed-old-session" })));
    const obsolete = privateAccess.freshToken().then(() => "unexpected-success", (error) => error.message);
    await vi.waitFor(() => expect(finish).toBeDefined());
    request.mockResolvedValueOnce(Response.json(reply({ access_token: "replacement-access",
      device_token: "replacement-device", principal: "replacement-principal" })));
    const signingIn = privateAccess.signIn("replacement synthetic passphrase");
    await vi.waitFor(() => expect(privateAccess.principal()).toBe("replacement-principal"));
    finish();
    await signingIn;
    expect(await obsolete).toBe("private_access_required");
    expect(privateAccess.token()).toBe("replacement-access");
  });

  it("reports failed SecureStore logout deletion without exposing its error and allows retry", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(reply())));
    const { privateAccess } = await import("./privateAccess");
    await privateAccess.signIn(passphrase);
    native.remove.mockRejectedValueOnce(new Error("raw private keychain details"));
    const result = await privateAccess.signOut().then(() => "unexpected-success", (error) => error.message);
    expect(result).toBe("secure_storage_unavailable");
    expect(privateAccess.ready()).toBe(false);
    expect(privateAccess.principal()).toBeNull();
    await privateAccess.restore();
    expect(native.get).not.toHaveBeenCalled();
    await privateAccess.signOut();
    expect(native.remove).toHaveBeenCalledTimes(2);
  });
});
