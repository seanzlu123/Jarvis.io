/// <reference types="node" />
import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
const fixture = vi.hoisted(() => ({ base: "", files: new Map<string, string>(), players: [] as any[] }));
vi.mock("../apiConfig", () => ({ API_BASE_URL: fixture.base }));
vi.mock("react-native", () => ({ Platform: { OS: "web" } }));
vi.mock("expo-secure-store", () => ({}));
vi.mock("expo-file-system", () => ({ Paths: { cache: "file:///fixture-cache" }, File: class {
  uri: string;
  constructor(base: string, name: string) { this.uri = `${base}/${name}`; }
  write(value: string, options: any) { expect(options.encoding).toBe("base64"); fixture.files.set(this.uri, value); }
  delete() { fixture.files.delete(this.uri); }
} }));
vi.mock("expo-audio", () => ({ createAudioPlayer: (uri: string, options: any) => {
  expect(options.keepAudioSessionActive).toBe(true);
  expect(Buffer.from(fixture.files.get(uri)!, "base64").length).toBeGreaterThan(100);
  let callback: (status: any) => void = () => {};
  const player = { removed: false, addListener: (_: string, cb: typeof callback) => { callback = cb; },
    play: () => { callback({ playing: true, isLoaded: true, currentTime: 0 });
      setTimeout(() => callback({ playing: false, didJustFinish: true, currentTime: 1 }), 30); },
    pause: () => {}, removeAllListeners: () => { callback = () => {}; }, remove: () => { player.removed = true; } };
  fixture.players.push(player);
  return player;
} }));
let server: ChildProcess;
let proof = "";
let timer: ReturnType<typeof setInterval> | undefined;
let controller: import("./foundationController").FoundationController;
async function until(check: () => boolean | Promise<boolean>, timeout = 5000) {
  const end = performance.now() + timeout;
  while (performance.now() < end) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("network_fixture_deadline");
}
beforeAll(async () => {
  const python = path.resolve("backend/.venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
  server = spawn(python, ["backend/tests/foundation_network_fixture.py"],
    { cwd: process.cwd(), stdio: ["ignore", "pipe", "pipe"] });
  await new Promise<void>((resolve, reject) => {
    let output = "";
    const deadline = setTimeout(() => reject(new Error("fixture_start_timeout")), 15000);
    server.on("error", () => { clearTimeout(deadline); reject(new Error("fixture_start_failed")); });
    server.stdout!.on("data", (data) => {
      output += String(data);
      if (output.includes("\n")) {
        const ready = JSON.parse(output.split("\n")[0]);
        fixture.base = ready.base;
        proof = ready.proof;
        clearTimeout(deadline);
        resolve();
      }
    });
    // No credential-bearing subprocess output is included in test reports.
    server.stderr!.on("data", () => {});
  });
  await until(async () => { try { return (await fetch(`${fixture.base}/health`)).ok; } catch { return false; } });
  const RealSocket = globalThis.WebSocket;
  class RoutedSocket extends RealSocket {
    constructor(url: string | URL, protocols?: string | string[]) {
      super(String(url).startsWith("wss://api.elevenlabs.io/")
        ? fixture.base.replace("http:", "ws:") + "/fixture/scribe" : url, protocols);
    }
  }
  vi.stubGlobal("WebSocket", RoutedSocket);
}, 20000);
afterAll(async () => {
  await controller?.stop();
  if (timer) clearInterval(timer);
  if (server?.exitCode === null) {
    const closed = new Promise<void>((resolve) => server.once("exit", () => resolve()));
    if (process.platform === "win32") {
      // Windows virtualenv launchers create a child interpreter; stop this
      // fixture's process tree so no loopback test server survives the suite.
      const cleanup = spawn("taskkill", ["/PID", String(server.pid), "/T", "/F"], { stdio: "ignore" });
      await new Promise<void>((resolve) => cleanup.once("exit", () => resolve()));
    } else server.kill();
    await closed;
  }
  vi.unstubAllGlobals();
});
it("enrolls and carries real V3 text, Scribe voice, retained MP3, retry and cancellation across the network", async () => {
  const { privateAccess, authenticatedFetch } = await import("../privateAccess");
  const { FoundationBackendClient } = await import("./foundationBackendClient");
  const { FoundationScribeClient } = await import("./foundationScribeClient");
  const { FoundationController } = await import("./foundationController");
  const { CompletedFileOutput } = await import("./foundationOutput");
  const { CAPTURE_PATCH } = await import("./foundationConfig");
  expect((await fetch(`${fixture.base}/chat`, { method: "POST", body: "{}" })).status).toBe(401);
  await privateAccess.enroll(proof);
  expect(privateAccess.ready()).toBe(true);
  expect((await fetch(`${fixture.base}/auth/enroll`, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code: proof }) })).status).toBe(401);
  const stats = async () => (await authenticatedFetch(`${fixture.base}/fixture/stats`)).json();
  const control = async (body: object) => {
    expect((await authenticatedFetch(`${fixture.base}/fixture/control`, { method: "POST",
      headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).ok).toBe(true);
  };
  let scribe: InstanceType<typeof FoundationScribeClient>;
  controller = new FoundationController({
    capture: { start: async (callback) => {
      let position = 0;
      const send = () => { callback({ data: new Int16Array(1600).fill(5).buffer, sampleRate: 16000, channels: 1,
        timestamp: position / 16000, frameCount: 1600, framePosition: position, encoding: "int16",
        captureSessionId: "network-fixture-capture", clockDomain: "native_host_seconds", clockPatch: CAPTURE_PATCH });
        position += 1600; };
      send(); timer = setInterval(send, 100);
    }, stop: async () => { clearInterval(timer); timer = undefined; } },
    backend: (h) => new FoundationBackendClient(h.event, h.error),
    recognizer: (h) => { scribe = new FoundationScribeClient(16000, h); return scribe; },
    output: (h) => new CompletedFileOutput(h),
  });
  await controller.sendText("typed fixture", "nova");
  await until(() => controller.snapshot().phase === "idle");
  expect(controller.snapshot().turns[0].delivery).toBe("delivered");
  await controller.start("nova"); // Immediately replaces a real previous socket.
  expect(controller.snapshot().phase).toBe("listening");
  await control({ fail_tts_once: true, recognize_text: "voice fixture" });
  await until(() => scribe.commitPending());
  controller.submit(); controller.submit(); // Automatic plain final is in flight.
  await until(() => controller.snapshot().phase === "error");
  expect(controller.snapshot().error).toBe("turn_failed");
  expect(controller.snapshot().turns.at(-1)).toMatchObject({ user: "voice fixture", assistant: "Retained fixture reply.", delivery: "failed" });
  const beforeRetry = await stats();
  expect(beforeRetry.model_calls).toBe(2);
  expect(beforeRetry.history).toEqual([
    { role: "user", content: "typed fixture" }, { role: "assistant", content: "Retained fixture reply." },
    { role: "user", content: "voice fixture" },
  ]);
  await controller.start("nova");
  expect(controller.snapshot().phase).toBe("listening");
  controller.retryDelivery();
  await until(() => controller.snapshot().phase === "listening" && controller.snapshot().turns.at(-1)?.delivery === "delivered");
  expect((await stats()).model_calls).toBe(beforeRetry.model_calls);
  expect(controller.snapshot().turns).toHaveLength(2);
  expect(fixture.players).toHaveLength(1);
  expect(fixture.players[0].removed).toBe(true);
  expect(fixture.files.size).toBe(0);
  await control({ recognize_text: "stall fixture" });
  await until(() => controller.snapshot().phase === "speaking");
  controller.interrupt();
  await until(async () => controller.snapshot().phase === "listening" && (await stats()).cancelled_models === 1);
  expect(controller.snapshot().turns.at(-1)?.delivery).toBe("partial");
  expect(controller.snapshot().error).toBe("");
  const diagnostics = JSON.stringify(controller.snapshot().diagnostics);
  expect(diagnostics).not.toMatch(/typed fixture|voice fixture|Retained fixture reply|network-fixture|file:\/\/|access_token/);
  await controller.stop();
  await privateAccess.signOut();
}, 20000);

it("waits for real file-sink callbacks when audio and done arrive in one JavaScript task", async () => {
  const { FoundationController } = await import("./foundationController");
  const { CompletedFileOutput } = await import("./foundationOutput");
  let events!: Parameters<import("./foundationController").ControllerDependencies["backend"]>[0];
  let recognition!: Parameters<import("./foundationController").ControllerDependencies["recognizer"]>[0];
  const c = new FoundationController({
    capture: { start: async (callback) => callback({ data: new Int16Array(1600).buffer,
      sampleRate: 16000, channels: 1, timestamp: 0, frameCount: 1600, framePosition: 0,
      encoding: "int16", captureSessionId: "fixture", clockDomain: "native_host_seconds",
      clockPatch: "jarvis-capture-clock-1" }), stop: async () => {} },
    backend: (h) => { events = h; return { connect: async () => {}, request: () => {},
      cancel: () => {}, ack: () => {}, close: () => {} }; },
    recognizer: (h) => { recognition = h; return { connect: async () => {}, send: () => {}, commit: () => {}, close: () => {} }; },
    output: (h) => new CompletedFileOutput(h),
  });
  try {
    await c.start("nova");
    recognition.final({ text: "voice fixture", sequence: 1, manualSequence: null, lastWordEndSeconds: 0.1 });
    const id = c.snapshot().identity;
    const audio = readFileSync("assets/voice-previews/nova.mp3");
    events.event({ ...id, type: "text.delta", delta: "Retained fixture reply." });
    events.event({ ...id, type: "audio", audio_sequence: 1, encoding: "mp3", sample_rate: 44100,
      channels: 1, frames: null, audio_base64: audio.toString("base64"), audio_bytes: audio.length });
    events.event({ ...id, type: "done", audio_count: 1 });
    expect(c.snapshot().turns[0].delivery).not.toBe("delivered");
    await until(() => c.snapshot().turns[0].delivery === "delivered");
    expect(c.snapshot().error).toBe("");
  } finally { await c.stop(); }
});
