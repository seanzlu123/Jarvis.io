import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FoundationController,
  type ControllerDependencies,
} from "./foundationController";
import {
  CaptureClock,
  hostTicksToSeconds,
  type CaptureFrame,
} from "./captureClock";
import { CAPTURE_PATCH } from "./foundationConfig";
import type { FoundationEvent } from "./foundationBackendClient";
import type { TurnIdentity } from "./foundationTrace";
import { ProductNavigation } from "../product/navigation";

function frame(position = 0, amplitude = 50, channels = 1): CaptureFrame {
  return {
    data: new Int16Array(1600 * channels).fill(amplitude).buffer,
    sampleRate: 16000,
    channels,
    timestamp: position / 16000,
    encoding: "int16",
    frameCount: 1600,
    framePosition: position,
    captureSessionId: "fixture-capture",
    clockPatch: CAPTURE_PATCH,
    clockDomain: "native_host_seconds",
  };
}
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}
function harness(overrides: Partial<ControllerDependencies> = {}) {
  let now = 100;
  let position = 0;
  let buffer!: (f: CaptureFrame) => void;
  const backends: Parameters<ControllerDependencies["backend"]>[0][] = [];
  const recognizers: Parameters<ControllerDependencies["recognizer"]>[0][] = [];
  let outputHandlers!: Parameters<ControllerDependencies["output"]>[0];
  const request = vi.fn(),
    cancel = vi.fn(),
    send = vi.fn(),
    commit = vi.fn();
  const contextResponse = vi.fn(), ackPlaces = vi.fn();
  const output = {
    begin: vi.fn(),
    enqueue: vi.fn(),
    done: vi.fn(),
    cancel: vi.fn(),
  };
  const capture = {
    start: vi.fn(async (cb: (f: CaptureFrame) => void) => {
      buffer = cb;
      buffer(frame(position));
      position += 1600;
    }),
    stop: vi.fn(async () => {}),
  };
  const controller = new FoundationController({
    now: () => now,
    capture,
    backend: (handlers) => {
      backends.push(handlers);
      return {
        connect: vi.fn(async () => {}),
        request,
        cancel,
        ack: vi.fn(),
        contextResponse,
        ackPlaces,
        close: vi.fn(),
      };
    },
    recognizer: (handlers) => {
      recognizers.push(handlers);
      return {
        connect: vi.fn(async () => {}),
        send,
        commit,
        close: vi.fn(),
        diagnostic: () => ({ ready: true }),
      };
    },
    output: (handlers) => {
      outputHandlers = handlers;
      return output;
    },
    ...overrides,
  });
  const emit = (
    fields: Record<string, unknown>,
    id = controller.snapshot().identity,
  ) => backends.at(-1)!.event({ ...id, ...fields } as FoundationEvent);
  return {
    controller,
    capture,
    request,
    cancel,
    send,
    commit,
    contextResponse,
    ackPlaces,
    output,
    backends,
    recognizers,
    emit,
    outputHandlers: () => outputHandlers,
    buffer: (f?: CaptureFrame) => {
      buffer(f ?? frame(position));
      position += 1600;
    },
    advance: (ms: number) => {
      now += ms;
    },
    partial: (text = "What is two plus two?") =>
      recognizers.at(-1)!.partial(text),
    final: (
      text = "What is two plus two?",
      manualSequence: number | null = null,
    ) =>
      recognizers
        .at(-1)!
        .final({ text, sequence: 1, manualSequence, lastWordEndSeconds: 0.1 }),
  };
}
afterEach(() => {
  vi.useRealTimers();
});
describe("foundation session integration with external resources replaced", () => {
  it.each(["text", "voice"])("requires explicit location approval for a %s turn and keeps GPS out of diagnostics", async (mode) => {
    const location = vi.fn(async () => ({ status: "granted" as const, fix: { latitude: 40.79, longitude: -77.86, accuracy: 80, timestamp: Date.now() }, location: null }));
    const h = harness({ location });
    const reply = h.contextResponse;
    if (mode === "voice") { await h.controller.start("nova"); h.final("What is the weather near me?"); }
    else await h.controller.sendText("What is the weather near me?", "nova");
    const id = h.controller.snapshot().identity;
    h.emit({ type: "context.request", request_id: "a".repeat(32), capability: "location" });
    expect(location).not.toHaveBeenCalled();
    expect(h.controller.snapshot().locationRequest).not.toBeNull();
    await h.controller.shareLocation();
    expect(location).toHaveBeenCalledOnce();
    expect(reply).toHaveBeenCalledWith(id, "a".repeat(32), expect.objectContaining({ status: "granted" }));
    expect(JSON.stringify(h.controller.snapshot().diagnostics)).not.toMatch(/40\.79|77\.86|latitude|longitude/);
    await h.controller.stop();
  });
  it("ignores late GPS and tool results after Stop and a new generation", async () => {
    let resolve!: (value: { status: "granted"; fix: { latitude: number; longitude: number; accuracy: number; timestamp: number }; location: null }) => void;
    const location = vi.fn(() => new Promise<value>((done) => { resolve = done; }));
    type value = { status: "granted"; fix: { latitude: number; longitude: number; accuracy: number; timestamp: number }; location: null };
    const h = harness({ location });
    const reply = h.contextResponse;
    await h.controller.sendText("Check weather near me", "nova");
    const old = h.controller.snapshot().identity;
    h.emit({ type: "context.request", request_id: "a".repeat(32), capability: "location" });
    const pending = h.controller.shareLocation();
    h.controller.interrupt();
    await h.controller.sendText("What is two plus two?", "nova");
    resolve({ status: "granted", fix: { latitude: 40.79, longitude: -77.86, accuracy: 80, timestamp: Date.now() }, location: null });
    await pending;
    h.emit({ type: "tool.result", name: "get_current_location", result: { kind: "location", status: "granted", location: null, message: "fixture", sources: [] } }, old);
    expect(reply).not.toHaveBeenCalled();
    expect(h.controller.snapshot().locationRequest).toBeNull();
    expect(h.controller.snapshot().toolResults[h.controller.snapshot().identity.utterance_id]).toEqual([]);
    await h.controller.stop();
  });
  it("uses an explicit city alternative without GPS and drives progress from actual tool events", async () => {
    const location = vi.fn();
    const h = harness({ location });
    const reply = h.contextResponse;
    await h.controller.sendText("Check the weather", "nova");
    h.emit({ type: "tool.status", name: "get_weather", phase: "started", duration_ms: 0 });
    expect(h.controller.snapshot().toolStatus).toBe("Checking weather…");
    h.emit({ type: "context.request", request_id: "b".repeat(32), capability: "location" });
    h.controller.locationPlace("Paris, France");
    expect(reply).toHaveBeenCalledWith(expect.any(Object), "b".repeat(32), { status: "named_location", location: "Paris, France", fix: null });
    location.mockClear();
    h.emit({ type: "tool.status", name: "get_weather", phase: "completed", duration_ms: 700 });
    expect(h.controller.snapshot().toolStatus).toBe("");
    expect(location).not.toHaveBeenCalled();
    await h.controller.stop();
  });
  it("clears abandoned voice partials when typing and assigns a fresh next voice identity", async () => {
    const h = harness();
    await h.controller.start("nova");
    h.partial("abandoned voice fragment");
    const abandonedId = h.controller.snapshot().identity.utterance_id;
    await h.controller.sendText("typed fixture", "nova");
    expect(h.controller.snapshot().partial).toBe("");
    h.emit({ type: "text.delta", delta: "Typed reply." });
    h.emit({ type: "done", audio_count: 0 });
    await Promise.resolve();
    h.partial("fresh voice fixture");
    h.final("fresh voice fixture");
    const turns = h.controller.snapshot().turns;
    expect(turns.map((t) => t.user)).toEqual(["typed fixture", "fresh voice fixture"]);
    expect(turns[1].id).toBeGreaterThan(turns[0].id);
    expect(turns[1].id).toBeGreaterThan(abandonedId);
    await h.controller.stop();
  });
  it("keeps Send now harmless while the provider final awaits timestamps", async () => {
    let pending = true;
    let handlers!: Parameters<ControllerDependencies["recognizer"]>[0];
    const commit = vi.fn();
    const h = harness({ recognizer: (value) => {
      handlers = value;
      return { connect: async () => {}, send: vi.fn(), close: vi.fn(), commit,
        commitPending: () => pending };
    }});
    await h.controller.start("nova");
    handlers.partial("voice fixture");
    h.controller.submit();
    h.controller.submit();
    expect(commit).not.toHaveBeenCalled();
    expect(h.controller.snapshot().phase).toBe("listening");
    pending = false;
    handlers.final({ text: "voice fixture", sequence: 1, manualSequence: null, lastWordEndSeconds: 0.1 });
    expect(h.request).toHaveBeenCalledTimes(1);
    expect(h.controller.snapshot().identity.commit_sequence).toBe(1);
    await h.controller.stop();
  });
  it("reports a missing native build patch for an actual legacy buffer shape", () => {
    const clock = new CaptureClock();
    expect(() => clock.observe({ data: new Int16Array(1600).buffer, sampleRate: 16000,
      channels: 1, timestamp: 0 })).toThrow("native_clock_patch_missing");
    expect(clock.summary.reason).toBe("native_clock_patch_missing");
  });
  it("retries only an explicitly failed typed reply without duplicating the accepted turn", async () => {
    const request = vi.fn();
    let connects = 0;
    const h = harness({
      backend: () => ({
        connect: async () => {
          if (++connects === 1) throw new Error("backend_connection_failed");
        },
        request,
        cancel: vi.fn(),
        ack: vi.fn(),
        close: vi.fn(),
      }),
    });
    await h.controller.sendText("Retry this message", "nova");
    await h.controller.retryText("nova");
    expect(h.controller.snapshot().turns).toHaveLength(1);
    expect(request).toHaveBeenCalledTimes(1);
    expect(h.controller.snapshot().turns[0].user).toBe("Retry this message");
    await h.controller.stop();
  });
  it("does not treat unchanged text during a healthy thinking pause as a provider failure", async () => {
    const h = harness();
    await h.controller.start("nova");
    h.partial("I am thinking");
    h.advance(6000);
    h.buffer();
    h.controller.tick();
    expect(h.controller.snapshot().phase).toBe("listening");
    expect(h.commit).not.toHaveBeenCalled();
    await h.controller.stop();
  });
  it("retains a typed message when backend preparation fails, without replay", async () => {
    const request = vi.fn();
    const h = harness({
      backend: () => ({
        connect: async () => {
          throw new Error("backend_connection_failed");
        },
        request,
        cancel: vi.fn(),
        ack: vi.fn(),
        close: vi.fn(),
      }),
    });
    await h.controller.sendText("Keep this accepted message", "nova");
    expect(h.controller.snapshot().turns).toEqual([
      expect.objectContaining({
        user: "Keep this accepted message",
        assistant: "",
        delivery: "failed",
        input: "text",
      }),
    ]);
    expect(h.controller.snapshot().error).toBe("backend_connection_failed");
    expect(request).not.toHaveBeenCalled();
    await h.controller.stop();
  });
  it("manual submit uses the same generation lifecycle and cannot double submit", async () => {
    const h = harness();
    await h.controller.start("nova");
    h.partial();
    h.controller.submit();
    h.controller.submit();
    expect(h.commit).toHaveBeenCalledTimes(1);
    expect(h.controller.snapshot().phase).toBe("committing");
    h.final(undefined, h.controller.snapshot().identity.commit_sequence);
    expect(h.controller.snapshot().phase).toBe("thinking");
    expect(h.request).toHaveBeenCalledTimes(1);
    await h.controller.stop();
  });
  it("rejects all recognizer callbacks from a stopped session after restart", async () => {
    const h = harness();
    await h.controller.start("nova");
    const old = h.recognizers[0];
    await h.controller.stop();
    await h.controller.start("nova");
    old.partial("old private transcript");
    old.final({
      text: "old private transcript",
      sequence: 1,
      manualSequence: null,
      lastWordEndSeconds: 0.1,
    });
    old.error("old_error");
    expect(h.request).not.toHaveBeenCalled();
    expect(h.controller.snapshot().phase).toBe("listening");
    await h.controller.stop();
  });
  it("stale generation errors cannot terminate a newer generation", async () => {
    const h = harness();
    await h.controller.start("nova");
    h.partial();
    h.final();
    const old = h.controller.snapshot().identity;
    h.controller.interrupt();
    await Promise.resolve();
    await Promise.resolve();
    h.partial("A new question?");
    h.final("A new question?");
    h.emit({ type: "error", code: "old_failure", message: "fixture" }, old);
    expect(h.controller.snapshot().phase).toBe("thinking");
    await h.controller.stop();
  });
  it("startup cancellation rejects late buffers without resurrecting Listening", async () => {
    const gate = deferred();
    let late!: (f: CaptureFrame) => void;
    const h = harness({
      capture: {
        start: async (cb) => {
          late = cb;
          await gate.promise;
        },
        stop: async () => {},
      },
    });
    const starting = h.controller.start("nova");
    await Promise.resolve();
    await h.controller.stop();
    gate.resolve();
    await starting;
    late(frame());
    expect(h.controller.snapshot().phase).toBe("idle");
    expect(h.controller.snapshot().diagnostics.capture_ready).toBe(false);
  });
  it("requires capture AND provider readiness before showing Listening", async () => {
    let cb!: (f: CaptureFrame) => void;
    const h = harness({
      capture: {
        start: async (callback) => {
          cb = callback;
        },
        stop: async () => {},
      },
    });
    await h.controller.start("nova");
    expect(h.controller.snapshot().phase).toBe("preparing");
    cb(frame());
    expect(h.controller.snapshot().phase).toBe("listening");
    await h.controller.stop();
  });
  it("forwards quiet input continuously and does not treat noise energy as endpoint evidence", async () => {
    const h = harness();
    await h.controller.start("nova");
    h.buffer(frame(1600, 10));
    h.buffer(frame(3200, 700));
    expect(h.send).toHaveBeenCalledTimes(2);
    expect(h.commit).not.toHaveBeenCalled();
    expect(h.request).not.toHaveBeenCalled();
    await h.controller.stop();
  });
  it("times out a missing final without erasing prior accepted input", async () => {
    const h = harness();
    await h.controller.start("nova");
    h.partial();
    h.controller.submit();
    h.advance(5100);
    h.buffer();
    h.controller.tick();
    expect(h.controller.snapshot().error).toBe("scribe_final_timeout");
    await h.controller.stop();
  });
  it("detects missing capture independently of a sample-rate label", async () => {
    const h = harness();
    await h.controller.start("nova");
    h.advance(2100);
    h.controller.tick();
    expect(h.controller.snapshot().error).toBe("capture_buffers_missing");
    await h.controller.stop();
  });
  it("bounds output preparation and preserves accepted input/generated response on failure", async () => {
    vi.useFakeTimers();
    const h = harness();
    h.output.enqueue.mockImplementation(() => new Promise<void>(() => {}));
    await h.controller.start("nova");
    h.partial();
    h.final();
    h.emit({ type: "text.delta", delta: "The answer is four." });
    h.emit({
      type: "audio",
      audio_sequence: 1,
      encoding: "mp3",
      sample_rate: 44100,
      channels: 1,
      frames: null,
      audio_base64: "SUQz",
      audio_bytes: 3,
    });
    const capture = setInterval(() => h.buffer(), 100);
    await vi.advanceTimersByTimeAsync(5100);
    clearInterval(capture);
    expect(h.controller.snapshot().phase).toBe("error");
    expect(h.controller.snapshot().error).toBe("audio_preparation_timeout");
    expect(h.controller.snapshot().turns[0]).toMatchObject({
      user: "What is two plus two?",
      assistant: "The answer is four.",
      delivery: "failed",
    });
    await h.controller.stop();
  });
  it("ten consecutive capture/playback cycles return to real readiness", async () => {
    const h = harness();
    await h.controller.start("nova");
    for (let cycle = 0; cycle < 10; cycle++) {
      h.partial(`Question ${cycle}?`);
      h.final(`Question ${cycle}?`);
      const id = h.controller.snapshot().identity;
      h.emit({ type: "text.delta", delta: `Answer ${cycle}.` });
      h.outputHandlers().started(id);
      h.buffer();
      h.outputHandlers().complete(id);
      await Promise.resolve();
      await Promise.resolve();
      expect(h.controller.snapshot().phase).toBe("listening");
    }
    expect(h.request).toHaveBeenCalledTimes(10);
    expect(h.controller.snapshot().turns).toHaveLength(6);
    await h.controller.stop();
  });
  it("typed and voice turns share accepted context; clear is explicit", async () => {
    const h = harness();
    await h.controller.sendText("Remember the blue notebook", "nova");
    h.emit({
      type: "text.delta",
      delta: "I will keep that in this conversation.",
    });
    h.emit({ type: "done", audio_count: 0 });
    await h.controller.start("nova");
    h.partial("Which notebook?");
    h.final("Which notebook?");
    expect(h.request.mock.calls.at(-1)![2][0]).toEqual({
      role: "user",
      content: "Remember the blue notebook",
    });
    h.controller.newConversation();
    expect(h.controller.snapshot().turns).toHaveLength(0);
    await h.controller.stop();
  });
  it("product conversation activation rejects late text, tool and error events from the old session", async () => {
    const h = harness();
    await h.controller.sendText("Conversation A", "nova");
    const old = h.backends.at(-1)!;
    const oldIdentity = h.controller.snapshot().identity;
    const navigation = new ProductNavigation("a", {
      start: () => h.controller.start("nova"), stop: () => h.controller.stop(),
      activate: async () => h.controller.newConversation(),
    });
    await navigation.activate({ id: "b", title: "B", updatedAt: 1 });
    await h.controller.sendText("Conversation B", "nova");
    old.event({ ...oldIdentity, type: "text.delta", delta: "Late A reply" });
    old.event({ ...oldIdentity, type: "tool.result", name: "get_current_location", result: { kind: "location", status: "granted", location: null, message: "Late A location", sources: [] } });
    old.event({ ...oldIdentity, type: "error", code: "turn_failed", message: "Late failure" });
    old.error("stale_backend_error");
    expect(h.controller.snapshot().turns.map(turn => turn.user)).toEqual(["Conversation B"]);
    expect(h.controller.snapshot().turns[0].assistant).toBe("");
    expect(h.controller.snapshot().error).toBe("");
    expect(Object.values(h.controller.snapshot().toolResults).flat()).toEqual([]);
    await h.controller.stop();
  });
  it("leaving product Voice mode invalidates recognizer callbacks before opening Brain", async () => {
    const h = harness();
    const navigation = new ProductNavigation("a", {
      start: () => h.controller.start("nova"), stop: () => h.controller.stop(), activate: async () => {},
    });
    await navigation.enterVoice();
    const old = h.recognizers.at(-1)!;
    h.partial("In progress");
    await navigation.open("brain");
    old.partial("Late speech");
    expect(navigation.snapshot().surface).toBe("brain");
    expect(h.controller.snapshot().partial).toBe("");
    expect(h.controller.snapshot().wanted).toBe(false);
    expect(h.controller.snapshot().turns).toEqual([]);
    await h.controller.stop();
  });
  it("manual interruption retains the accepted user and marks delivery conservatively", async () => {
    const h = harness();
    await h.controller.start("nova");
    h.partial();
    h.final();
    h.emit({ type: "text.delta", delta: "A longer answer" });
    const id = h.controller.snapshot().identity;
    h.outputHandlers().started(id);
    h.controller.interrupt();
    expect(h.controller.snapshot().turns[0]).toMatchObject({
      user: "What is two plus two?",
      delivery: "partial",
    });
    await h.controller.stop();
  });
  it("playback-time buffers and callbacks do not change user speech metrics", async () => {
    const h = harness();
    await h.controller.start("nova");
    h.partial();
    h.final();
    const id = h.controller.snapshot().identity;
    const old = h.recognizers[0];
    h.outputHandlers().started(id);
    const before = h.send.mock.calls.length;
    h.buffer();
    old.partial("assistant echo");
    expect(h.send).toHaveBeenCalledTimes(before);
    expect(h.controller.snapshot().partial).toBe("");
    expect(JSON.stringify(h.controller.snapshot().diagnostics)).not.toContain(
      "assistant echo",
    );
    await h.controller.stop();
  });
  it("does not automatically replay a request when a connection fails", async () => {
    const h = harness();
    await h.controller.start("nova");
    h.partial();
    h.final();
    h.backends[0].error("backend_disconnected");
    await h.controller.start("nova");
    expect(h.request).toHaveBeenCalledTimes(1);
    await h.controller.stop();
  });
});
describe("persistent conversation identity", () => {
  const chatA = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
  const chatB = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
  it("hydrates server history and passes independent conversation/turn keys", async () => {
    const h = harness();
    h.controller.newConversation([{ id: 8, user: "Persisted question", assistant: "Persisted answer", input: "text", delivery: "delivered" }], chatA);
    await h.controller.sendText("New question", "nova");
    const call = h.request.mock.calls.at(-1)!;
    expect(call[2]).toEqual([{ role: "user", content: "Persisted question" }, { role: "assistant", content: "Persisted answer" }]);
    expect(call[6]).toMatchObject({ conversation_id: chatA, turn_key: expect.any(String) });
    expect(call[6].turn_key).not.toContain(chatA);
    expect(h.controller.snapshot().turns.at(-1)!.id).toBeGreaterThan(8);
    await h.controller.stop();
  });
  it("reuses a logical turn key when retrying a failed typed reply", async () => {
    const h = harness(); h.controller.newConversation([], chatA);
    await h.controller.sendText("Retry a persistent question", "nova");
    const first = h.request.mock.calls.at(-1)![6];
    h.emit({ type: "error", code: "turn_failed", message: "Try again" });
    await h.controller.retryText("nova");
    expect(h.request.mock.calls.at(-1)![6]).toEqual(first);
    await h.controller.stop();
  });
  it("accepts only the current chat and turn's committed personal results", async () => {
    const h = harness(); h.controller.newConversation([], chatA);
    await h.controller.sendText("Remember that I graduate Spring 2027", "nova");
    const metadata = h.request.mock.calls.at(-1)![6];
    const event = { type: "personal.result", ...metadata, record_id: chatB, text: "Graduates Spring 2027", action: "remember_memory" };
    h.emit({ ...event, conversation_id: chatB });
    h.emit({ ...event, turn_key: "wrong-key" });
    expect(h.controller.snapshot().personalResults).toEqual([]);
    h.emit(event); h.emit(event);
    expect(h.controller.snapshot().personalResults).toHaveLength(1);
    const old = h.controller.snapshot().identity;
    await h.controller.stop(); h.controller.newConversation([], chatB);
    await h.controller.sendText("Chat B question", "nova");
    h.emit(event, old);
    expect(h.controller.snapshot().personalResults).toEqual([]);
    expect(h.controller.snapshot().turns.map(turn => turn.user)).toEqual(["Chat B question"]);
    await h.controller.stop();
  });
  it("clears persistence identity for an old/session-only client", async () => {
    const h = harness(); h.controller.newConversation([], chatA); h.controller.newConversation();
    await h.controller.sendText("Legacy question", "nova");
    expect(h.request.mock.calls.at(-1)!).toHaveLength(6);
    await h.controller.stop();
  });
});
describe("native clock/sample invariants", () => {
  it("converts a non-unit host timebase rather than applying a phone multiplier", () => {
    expect(hostTicksToSeconds(24_000_000, 125, 3)).toBe(1);
  });
  it("uses frames rather than interleaved sample count", () => {
    const c = new CaptureClock();
    c.observe(frame(0, 50, 2));
    c.observe(frame(1600, 50, 2));
    expect(c.summary.sampleDurationMs).toBe(200);
    expect(c.summary.nativeElapsedMs).toBe(100);
  });
  it("accepts the first delivered frame after native startup but still detects a gap", () => {
    const c = new CaptureClock();
    c.observe(frame(3200));
    expect(() => c.observe(frame(6400))).toThrow("capture_discontinuity");
  });
  it("detects format changes, time scaling and unpatched binaries", () => {
    const c = new CaptureClock();
    c.observe(frame());
    expect(() => c.observe({ ...frame(1600), sampleRate: 48000 })).toThrow(
      "capture_format_changed",
    );
    expect(() =>
      new CaptureClock().observe({ ...frame(), clockPatch: undefined }),
    ).toThrow("native_clock_patch_missing");
    const scaled = new CaptureClock();
    scaled.observe(frame());
    expect(() =>
      scaled.observe({
        ...frame(32000),
        frameCount: 32000,
        data: new Int16Array(32000).buffer,
        framePosition: 1600,
        timestamp: 0.048,
      }),
    ).not.toThrow();
    expect(() =>
      scaled.observe({ ...frame(33600), timestamp: 0.0504 }),
    ).toThrow("capture_clock_mismatch");
  });
});
