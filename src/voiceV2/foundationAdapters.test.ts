import { afterEach, describe, expect, it, vi } from "vitest";
const auth = vi.hoisted(() => ({ fresh: vi.fn(async () => "fixture-short-lived-access") }));
vi.mock("../apiConfig", () => ({
  API_BASE_URL: "http://fixture.invalid:8000",
}));
vi.mock("../privateAccess", () => ({
  privateAccess: { token: () => "fixture-short-lived-access", freshToken: auth.fresh },
  authenticatedFetch: () =>
    Promise.resolve(Response.json({ token: "fixture-provider-token" })),
}));
import {
  FoundationScribeClient,
  validateRecognitionFinal,
} from "./foundationScribeClient";
import {
  FoundationBackendClient,
  validateFoundationEvent,
} from "./foundationBackendClient";
import { runAudioIsolation } from "./audioIsolation";
class Socket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static instances: Socket[] = [];
  static created: (() => void) | null = null;
  readyState = 0;
  bufferedAmount = 0;
  sent: Record<string, unknown>[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((message: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public url: string) {
    Socket.instances.push(this);
    Socket.created?.();
  }
  send(raw: string) {
    this.sent.push(JSON.parse(raw));
  }
  close() {
    this.readyState = 3;
    this.onclose?.();
  }
  emit(event: object) {
    this.onmessage?.({ data: JSON.stringify(event) });
  }
}
async function readyScribe() {
  vi.stubGlobal("WebSocket", Socket);
  const handlers = { partial: vi.fn(), final: vi.fn(), error: vi.fn() };
  const created = new Promise<void>((resolve) => {
    Socket.created = resolve;
  });
  const client = new FoundationScribeClient(16000, handlers);
  const ready = client.connect();
  await created;
  const socket = Socket.instances.at(-1)!;
  socket.readyState = 1;
  socket.emit({
    message_type: "session_started",
    config: { commit_strategy: "vad", sample_rate: 16000 },
  });
  await ready;
  return { client, socket, handlers };
}
afterEach(() => {
  Socket.instances = [];
  Socket.created = null;
  auth.fresh.mockReset().mockResolvedValue("fixture-short-lived-access");
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
describe("real provider adapters at mocked network boundary", () => {
  it("exposes a provisional automatic final as pending until timestamp validation", async () => {
    const h = await readyScribe();
    h.client.send(new Uint8Array(new Int16Array(1600).fill(5).buffer));
    h.socket.emit({ message_type: "committed_transcript", text: "hello" });
    expect(h.client.commitPending()).toBe(true);
    expect(h.client.diagnostic().commit_pending).toBe(true);
    h.socket.emit({ message_type: "committed_transcript_with_timestamps", text: "hello",
      words: [{ type: "word", text: "hello", start: 0, end: 0.1 }] });
    expect(h.client.commitPending()).toBe(false);
    expect(h.handlers.final).toHaveBeenCalledTimes(1);
    h.client.close();
  });
  it("redacts private native exception text from offline diagnostic failures", async () => {
    const failure = await runAudioIsolation("mic_off", {
      preparePlayback: async () => { throw new Error("file:///private/user/token-secret.wav response text"); },
      capture: { start: async () => {}, stop: async () => {} },
      player: () => { throw new Error("unused"); },
    }, new AbortController().signal).catch((error) => error);
    expect(failure.message).toBe("harness_failed");
    expect(JSON.stringify({ reason: failure.message, ...failure.metadata })).not.toMatch(/private|token-secret|response text|file:/);
  });
  it("keeps a healthy repeated partial during a thinking pause, and detects missing keepalives", async () => {
    vi.useFakeTimers();
    const h = await readyScribe();
    for (let i = 0; i < 12; i++) {
      h.socket.emit({
        message_type: "partial_transcript",
        text: "I am thinking",
      });
      await vi.advanceTimersByTimeAsync(1000);
    }
    expect(h.handlers.error).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(11000);
    expect(h.handlers.error).toHaveBeenCalledWith("scribe_progress_timeout");
    h.client.close();
  });
  it("ignores empty automatic silence finals, but fails an empty final after meaningful speech", async () => {
    const h = await readyScribe();
    h.socket.emit({ message_type: "committed_transcript", text: "" });
    h.socket.emit({
      message_type: "committed_transcript_with_timestamps",
      text: "",
      words: [],
    });
    expect(h.handlers.error).not.toHaveBeenCalled();
    h.socket.emit({
      message_type: "partial_transcript",
      text: "I am thinking",
    });
    h.socket.emit({ message_type: "committed_transcript", text: "" });
    expect(h.handlers.error).toHaveBeenCalledWith("recognition_uncertain");
    h.client.close();
  });
  it("attributes a changed partial after plain final to continuation while timestamps lag", async () => {
    const h = await readyScribe();
    h.client.send(new Uint8Array(new Int16Array(1600).fill(5).buffer));
    h.socket.emit({ message_type: "committed_transcript", text: "hello" });
    h.socket.emit({
      message_type: "partial_transcript",
      text: "and one more thing",
    });
    h.socket.emit({
      message_type: "committed_transcript_with_timestamps",
      text: "hello",
      words: [{ type: "word", text: "hello", start: 0, end: 0.1 }],
    });
    expect(h.handlers.final).toHaveBeenCalledWith(
      expect.objectContaining({
        text: "hello",
        nextPartial: "and one more thing",
      }),
    );
    h.client.close();
  });
  it("continuous audio has a required sample rate and uses one VAD authority", async () => {
    const h = await readyScribe();
    h.client.send(new Uint8Array(new Int16Array(1600).fill(5).buffer));
    expect(h.socket.url).toContain("commit_strategy=vad");
    expect(h.socket.url).toContain("include_timestamps=true");
    expect(h.socket.sent[0]).toMatchObject({
      message_type: "input_audio_chunk",
      sample_rate: 16000,
      commit: false,
    });
    h.client.close();
  });
  it("maps one manual commit to its timestamped final and rejects ambiguous overlapping finals", async () => {
    const h = await readyScribe();
    h.client.send(new Uint8Array(new Int16Array(1600).fill(5).buffer));
    h.client.commit(7);
    expect(() => h.client.commit(8)).toThrow("scribe_commit_pending");
    h.socket.emit({ message_type: "committed_transcript", text: "hello" });
    h.socket.emit({
      message_type: "committed_transcript_with_timestamps",
      text: "hello",
      words: [{ type: "word", text: "hello", start: 0, end: 0.1 }],
    });
    expect(h.handlers.final).toHaveBeenCalledWith(
      expect.objectContaining({ text: "hello", manualSequence: 7 }),
    );
    h.socket.emit({ message_type: "committed_transcript", text: "next" });
    h.socket.emit({ message_type: "committed_transcript", text: "ambiguous" });
    expect(h.handlers.error).toHaveBeenCalledWith("scribe_protocol_invalid");
    h.client.close();
  });
  it("deadlines missing final/timestamps and ignores all events after close", async () => {
    vi.useFakeTimers();
    const h = await readyScribe();
    h.client.commit(1);
    await vi.advanceTimersByTimeAsync(5001);
    expect(h.handlers.error).toHaveBeenCalledWith("scribe_final_timeout");
    h.client.close();
    h.handlers.error.mockClear();
    h.socket.emit({ message_type: "partial_transcript", text: "late" });
    h.socket.onerror?.();
    expect(h.handlers.partial).not.toHaveBeenCalled();
    expect(h.handlers.error).not.toHaveBeenCalled();
  });
  it("reports backlog rather than dropping/replaying stale microphone data", async () => {
    const h = await readyScribe();
    h.socket.bufferedAmount = 20000;
    expect(() => h.client.send(new Uint8Array(3200))).toThrow(
      "scribe_audio_backlog",
    );
    h.client.close();
  });
  it("backend readiness authenticates outside the URL and validates full events", async () => {
    vi.stubGlobal("WebSocket", Socket);
    const event = vi.fn(),
      error = vi.fn();
    const client = new FoundationBackendClient(event, error);
    const pending = client.connect("nova", "completed_mp3");
    await Promise.resolve();
    const socket = Socket.instances.at(-1)!;
    socket.readyState = 1;
    socket.onopen?.();
    expect(socket.url).not.toContain("fixture-short-lived-access");
    expect(socket.sent[0]).toMatchObject({ type: "authenticate" });
    socket.emit({
      type: "session.ready",
      protocol_version: 3,
      output: "completed_mp3",
    });
    await pending;
    expect(auth.fresh).toHaveBeenCalledWith(21 * 60_000);
    socket.emit({ type: "audio", generation_id: 1 });
    expect(error).toHaveBeenCalledWith("backend_protocol_invalid");
    expect(event).not.toHaveBeenCalled();
    client.close();
  });
  it("a normal unexpected backend close is a failure; intentional close detaches callbacks", async () => {
    vi.stubGlobal("WebSocket", Socket);
    const error = vi.fn();
    const client = new FoundationBackendClient(() => {}, error);
    const pending = client.connect("nova", "completed_mp3");
    await Promise.resolve();
    const socket = Socket.instances.at(-1)!;
    socket.readyState = 1;
    socket.emit({
      type: "session.ready",
      protocol_version: 3,
      output: "completed_mp3",
    });
    await pending;
    socket.onclose?.();
    expect(error).toHaveBeenCalledWith("backend_disconnected");
    client.close();
    error.mockClear();
    socket.onerror?.();
    expect(error).not.toHaveBeenCalled();
  });
  it("does not open a socket if cancelled while renewing access", async () => {
    vi.stubGlobal("WebSocket", Socket);
    let finish!: (token: string) => void;
    auth.fresh.mockImplementationOnce(() => new Promise<string>((resolve) => { finish = resolve; }));
    const client = new FoundationBackendClient(() => {}, () => {});
    const connecting = client.connect("nova", "completed_mp3");
    const failure = expect(connecting).rejects.toThrow("backend_cancelled");
    client.close();
    finish("fresh-fixture-access");
    await failure;
    expect(Socket.instances).toHaveLength(0);
  });
});
describe("recognition fixture acceptance (provider timing evidence, not acoustic accuracy)", () => {
  it.each([
    "quiet speech",
    "normal speech",
    "one two three four five six seven eight nine ten",
    "um I think tomorrow",
    "a thinking pause",
  ])("accepts supported complete %s without amplitude thresholds", (text) => {
    const words = text
      .split(" ")
      .map((word, i) => ({
        type: "word",
        text: word,
        start: i * 0.1,
        end: (i + 1) * 0.1,
      }));
    expect(validateRecognitionFinal(text, words, 5, true)).not.toBeNull();
  });
  it("rejects empty, zero-only, unsupported additions and invalid timing without truncation", () => {
    const words = [{ type: "word", text: "ten", start: 0, end: 0.1 }];
    expect(validateRecognitionFinal("", [], 1, true)).toBeNull();
    expect(validateRecognitionFinal("ten", words, 1, false)).toBeNull();
    expect(
      validateRecognitionFinal("ten eleven twelve", words, 1, true),
    ).toBeNull();
    expect(
      validateRecognitionFinal("ten", [{ ...words[0], end: 4 }], 1, true),
    ).toBeNull();
  });
  it("strict event schemas reject invalid formats, payloads and identities", () => {
    const id = {
      session_epoch: 1,
      utterance_id: 1,
      commit_sequence: 1,
      generation_id: 1,
    };
    expect(
      validateFoundationEvent({
        ...id,
        type: "audio",
        audio_sequence: 1,
        encoding: "pcm_s16le",
        sample_rate: 24000,
        channels: 1,
        frames: 960,
        audio_bytes: 1920,
        audio_base64: Buffer.from(new Uint8Array(1920)).toString("base64"),
      }),
    ).toBe(true);
    expect(
      validateFoundationEvent({
        ...id,
        type: "audio",
        audio_sequence: 1,
        encoding: "pcm_s16le",
        sample_rate: 24000,
        channels: 1,
        frames: 960,
        audio_bytes: 1920,
        audio_base64: "AAAA",
      }),
    ).toBe(false);
    expect(
      validateFoundationEvent({
        ...id,
        type: "progress",
        stage: "private transcript",
        server_elapsed_ms: 5,
      }),
    ).toBe(false);
    expect(
      validateFoundationEvent({ ...id, type: "text.delta", delta: 4 }),
    ).toBe(false);
  });
});
describe("offline isolation harness orchestration", () => {
  it("fails if capture stops at completion, even after healthy buffers during playback", async () => {
    vi.useFakeTimers();
    let timer: ReturnType<typeof setInterval>;
    const resources = {
      capture: {
        start: async (cb: () => void) => {
          timer = setInterval(cb, 100);
        },
        stop: async () => clearInterval(timer),
      },
      player: () => {
        let status: (s: {
          playing: boolean;
          didJustFinish: boolean;
        }) => void = () => {};
        return {
          onStatus: (cb: typeof status) => {
            status = cb;
          },
          play: () => {
            status({ playing: true, didJustFinish: false });
            setTimeout(() => {
              clearInterval(timer);
              status({ playing: false, didJustFinish: true });
            }, 1000);
          },
          dispose: vi.fn(),
        };
      },
    };
    const running = runAudioIsolation(
      "capture_retained_player",
      resources,
      new AbortController().signal,
      1,
    );
    const failure = expect(running).rejects.toThrow("harness_capture_missing");
    await vi.advanceTimersByTimeAsync(4000);
    await failure;
  });
  it("ten retained-session cycles require capture continuity as well as completion", async () => {
    vi.useFakeTimers();
    let buffer = () => {};
    let captureTimer: ReturnType<typeof setInterval> | null = null;
    const resources = {
      capture: {
        start: async (cb: () => void) => {
          buffer = cb;
          captureTimer = setInterval(buffer, 100);
        },
        stop: async () => {
          if (captureTimer) clearInterval(captureTimer);
        },
      },
      player: () => {
        let status: (s: {
          playing: boolean;
          didJustFinish: boolean;
        }) => void = () => {};
        return {
          onStatus: (cb: typeof status) => {
            status = cb;
          },
          play: () => {
            status({ playing: true, didJustFinish: false });
            setTimeout(
              () => status({ playing: false, didJustFinish: true }),
              1000,
            );
          },
          dispose: vi.fn(),
        };
      },
    };
    const running = runAudioIsolation(
      "capture_retained_player",
      resources,
      new AbortController().signal,
    );
    await vi.advanceTimersByTimeAsync(16000);
    const result = await running;
    expect(result.cycles).toHaveLength(10);
    expect(result.cycles.every((c) => c.capture_continuous)).toBe(true);
    expect(result.physical_sound_verified).toBe(false);
  });
});
