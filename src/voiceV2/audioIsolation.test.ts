import { afterEach, describe, expect, it, vi } from "vitest";
import { IsolationFailure, runAudioIsolation, type IsolationResources, type IsolationPlayer } from "./audioIsolation";

afterEach(() => vi.useRealTimers());

function fixture() {
  const abort = new AbortController();
  const resources: IsolationResources = {
    preparePlayback: vi.fn(async () => {}),
    capture: { start: vi.fn(async () => {}), stop: vi.fn(async () => {}) },
    player: vi.fn(() => ({
      play: vi.fn(), dispose: vi.fn(), onStatus: vi.fn(),
    })),
  };
  return { abort, resources };
}

describe("offline audio cancellation and failure evidence", () => {
  it.each([
    ["permission_denied", "microphone_permission_denied"],
    ["permission_timeout", "microphone_permission_timeout"],
    ["audio_session_owned", "audio_owner_busy"],
    ["audio_cancelled", "audio_start_cancelled"],
  ])("reports the safe owner failure %s as %s", async (reason, expected) => {
    const { abort, resources } = fixture();
    resources.capture.start = async () => { throw new Error(reason); };
    await expect(runAudioIsolation("capture_retained_player", resources, abort.signal)).rejects.toThrow(expected);
    expect(resources.player).not.toHaveBeenCalled();
  });
  it("does not acquire or release resources for an already cancelled run", async () => {
    const { abort, resources } = fixture();
    abort.abort();
    await expect(runAudioIsolation("mic_off", resources, abort.signal)).rejects.toThrow("harness_cancelled");
    expect(resources.preparePlayback).not.toHaveBeenCalled();
    expect(resources.capture.stop).not.toHaveBeenCalled();
    expect(resources.player).not.toHaveBeenCalled();
  });

  it.each(["mic_off", "capture_retained_player"] as const)(
    "Stop interrupts pending preparation in %s and requests ordered cleanup", async (mode) => {
      vi.useFakeTimers();
      const { abort, resources } = fixture();
      resources.preparePlayback = vi.fn(() => new Promise<void>(() => {}));
      resources.capture.start = vi.fn(() => new Promise<void>(() => {}));
      let failure: Error | undefined;
      const running = runAudioIsolation(mode, resources, abort.signal).catch((e) => { failure = e; });
      await vi.advanceTimersByTimeAsync(1);
      abort.abort();
      await vi.advanceTimersByTimeAsync(1);
      expect(failure?.message).toBe("harness_cancelled");
      expect(resources.capture.stop).toHaveBeenCalledOnce();
      expect(resources.player).not.toHaveBeenCalled();
      await running;
    },
  );

  it("bounds a playback preparation that never resolves", async () => {
    vi.useFakeTimers();
    const { abort, resources } = fixture();
    resources.preparePlayback = () => new Promise(() => {});
    let failure: Error | undefined;
    const running = runAudioIsolation("mic_off", resources, abort.signal).catch((e) => { failure = e; });
    await vi.advanceTimersByTimeAsync(5001);
    expect(failure?.message).toBe("harness_preparation_timeout");
    expect(resources.capture.stop).toHaveBeenCalledOnce();
    await running;
  });

  it("preserves sanitized playback failure evidence when cleanup also fails", async () => {
    const { abort, resources } = fixture();
    resources.preparePlayback = async () => { throw new Error("harness_playback_error"); };
    resources.capture.stop = async () => { throw new Error("file:///private/credential.wav"); };
    const error = await runAudioIsolation("mic_off", resources, abort.signal).catch((e) => e);
    expect(error).toBeInstanceOf(IsolationFailure);
    expect(error.message).toBe("harness_playback_error");
    expect(error.metadata.cleanup_failure).toBe("harness_cleanup_failed");
    expect(JSON.stringify(error.metadata)).not.toMatch(/credential|private|file:/);
  });

  it("bounds cleanup and retains the primary failure", async () => {
    vi.useFakeTimers();
    const { abort, resources } = fixture();
    resources.preparePlayback = async () => { throw new Error("harness_playback_error"); };
    resources.capture.stop = () => new Promise(() => {});
    let failure: IsolationFailure | undefined;
    const running = runAudioIsolation("mic_off", resources, abort.signal).catch((e) => { failure = e; });
    await vi.advanceTimersByTimeAsync(15001);
    expect(failure?.message).toBe("harness_playback_error");
    expect(failure?.metadata.cleanup_failure).toBe("harness_cleanup_timeout");
    await running;
  });
});

describe("offline audio resource disposal and stale callbacks", () => {
  it.each(["mic_off", "capture_default_player", "capture_retained_player"] as const)(
    "runs ten fresh player cycles in %s", async (mode) => {
      vi.useFakeTimers();
      const { abort, resources } = fixture();
      let captureTimer: ReturnType<typeof setInterval>;
      resources.capture.start = vi.fn(async (buffer) => { captureTimer = setInterval(buffer, 100); });
      resources.capture.stop = vi.fn(async () => clearInterval(captureTimer));
      const disposed = vi.fn();
      resources.player = vi.fn((): IsolationPlayer => {
        let status = (_s: { playing: boolean; didJustFinish: boolean }) => {};
        return {
          onStatus: (callback) => { status = callback; },
          play: () => {
            status({ playing: true, didJustFinish: false });
            setTimeout(() => status({ playing: false, didJustFinish: true }), 500);
          },
          dispose: disposed,
        };
      });
      const running = runAudioIsolation(mode, resources, abort.signal);
      await vi.advanceTimersByTimeAsync(10000);
      const result = await running;
      expect(result.cycles).toHaveLength(10);
      expect(result.cycles.every((c) => c.player_started && c.player_completed)).toBe(true);
      expect(result.cycles.every((c) => c.capture_continuous === (mode === "mic_off" ? null : true))).toBe(true);
      expect(resources.player).toHaveBeenCalledTimes(10);
      expect(resources.player).toHaveBeenCalledWith(mode === "capture_retained_player");
      expect(disposed).toHaveBeenCalledTimes(10);
      expect(resources.capture.start).toHaveBeenCalledTimes(mode === "mic_off" ? 0 : 1);
      expect(resources.capture.stop).toHaveBeenCalledOnce();
      expect(result.physical_sound_verified).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("requires capture after delayed session deactivation on the final disposal", async () => {
    vi.useFakeTimers();
    const { abort, resources } = fixture();
    let timer: ReturnType<typeof setInterval>;
    resources.capture.start = async (buffer) => { timer = setInterval(buffer, 100); };
    resources.capture.stop = async () => clearInterval(timer);
    resources.player = () => {
      let status = (_s: { playing: boolean; didJustFinish: boolean }) => {};
      return {
        onStatus: (callback) => { status = callback; },
        play: () => {
          status({ playing: true, didJustFinish: false });
          setTimeout(() => status({ playing: false, didJustFinish: true }), 500);
        },
        dispose: () => { setTimeout(() => clearInterval(timer), 100); },
      };
    };
    const running = runAudioIsolation("capture_default_player", resources, abort.signal, 1);
    const rejected = expect(running).rejects.toMatchObject({
      message: "harness_capture_missing",
      metadata: { cycles: [{ cycle: 1, player_started: true, player_completed: true, capture_continuous: false }] },
    });
    await vi.advanceTimersByTimeAsync(3000);
    await rejected;
    expect(vi.getTimerCount()).toBe(0);
  });

  it("ignores late player and capture callbacks after Stop", async () => {
    vi.useFakeTimers();
    const { abort, resources } = fixture();
    let status = (_s: { playing: boolean; didJustFinish: boolean; error?: unknown }) => {};
    let buffer = (_error?: unknown) => {};
    const dispose = vi.fn();
    resources.capture.start = async (callback) => { buffer = callback; };
    resources.player = () => ({ onStatus: (callback) => { status = callback; }, play: () => {}, dispose });
    const running = runAudioIsolation("capture_retained_player", resources, abort.signal).catch((e) => e as IsolationFailure);
    await vi.advanceTimersByTimeAsync(1);
    abort.abort();
    const error = await running;
    expect(error).toBeInstanceOf(IsolationFailure);
    if (!(error instanceof IsolationFailure)) throw new Error("Expected cancelled isolation failure");
    const before = JSON.stringify(error.metadata);
    status({ playing: true, didJustFinish: true, error: new Error("late") });
    buffer();
    expect(JSON.stringify(error.metadata)).toBe(before);
    expect(dispose).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("fails safely on invalid native capture metadata instead of counting it as healthy", async () => {
    vi.useFakeTimers();
    const { abort, resources } = fixture();
    resources.capture.start = async (buffer) => { buffer(new Error("native_clock_patch_missing")); };
    const rejected = expect(runAudioIsolation("capture_retained_player", resources, abort.signal))
      .rejects.toMatchObject({ message: "native_clock_patch_missing", metadata: { received_buffers: 0 } });
    await vi.advanceTimersByTimeAsync(1);
    await rejected;
    expect(resources.player).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("capture must survive the entire playback cycle", () => {
  it("fails a two-second capture gap even when buffers resume before completion", async () => {
    vi.useFakeTimers();
    const { abort, resources } = fixture();
    let timer: ReturnType<typeof setInterval>;
    resources.capture.start = async (buffer) => {
      let elapsed = 0;
      timer = setInterval(() => {
        elapsed += 100;
        if (elapsed < 400 || elapsed >= 3500) buffer();
      }, 100);
    };
    resources.capture.stop = async () => clearInterval(timer);
    resources.player = () => {
      let status = (_s: { playing: boolean; didJustFinish: boolean }) => {};
      let completion: ReturnType<typeof setTimeout>;
      return {
        onStatus: (callback) => { status = callback; },
        play: () => {
          status({ playing: true, didJustFinish: false });
          completion = setTimeout(() => status({ playing: false, didJustFinish: true }), 4500);
        },
        dispose: () => clearTimeout(completion),
      };
    };
    let result: unknown;
    let failure: IsolationFailure | undefined;
    const running = runAudioIsolation("capture_retained_player", resources, abort.signal, 1)
      .then((r) => { result = r; }, (e) => { failure = e; });
    await vi.advanceTimersByTimeAsync(5000);
    expect(result).toBeUndefined();
    expect(failure?.message).toBe("harness_capture_missing");
    expect(failure?.metadata.cycles).toEqual([
      expect.objectContaining({ cycle: 1, player_started: true, player_completed: false }),
    ]);
    expect(vi.getTimerCount()).toBe(0);
    await running;
  });
});
