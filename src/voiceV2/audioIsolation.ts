import { bounded, deadlines } from "./foundationConfig";
import { diagnosticFailure } from "./diagnosticFailure";
export type IsolationMode = "mic_off" | "capture_default_player" | "capture_retained_player";
export type IsolationPlayer = {
  play: () => void;
  dispose: () => void;
  onStatus: (callback: (status: {
    playing: boolean;
    didJustFinish: boolean;
    error?: unknown;
  }) => void) => void;
};
export type IsolationResources = {
  preparePlayback?: () => Promise<void>;
  capture: {
    start: (buffer: (error?: unknown) => void) => Promise<void>;
    stop: () => Promise<void>;
  };
  player: (retain: boolean) => IsolationPlayer;
};
export class IsolationFailure extends Error {
  constructor(reason: string, readonly metadata: Record<string, unknown>) {
    super(reason);
  }
}
export async function runAudioIsolation(
  mode: IsolationMode,
  resources: IsolationResources,
  signal: AbortSignal,
  cycles = 10,
) {
  let received = 0;
  let lastBufferAt = 0;
  let active = true;
  let acquired = false;
  let captureFailure: string | null = null;
  let failure: string | null = null;
  let cleanupFailure: string | null = null;
  const results: {
    cycle: number;
    player_started: boolean;
    player_completed: boolean;
    capture_continuous: boolean | null;
  }[] = [];
  const capture = mode !== "mic_off";
  const now = () => performance.now();

  // Cancelling a wait cannot cancel native work. The adapter's owner invalidates
  // its lease and queues cleanup before any later acquisition.
  function waitFor(
    work: () => Promise<void>,
    ms: number,
    reason: string,
    monitorCapture = false,
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      let settled = false;
      let timeout: ReturnType<typeof setTimeout> | undefined;
      let monitor: ReturnType<typeof setInterval> | undefined;
      const finish = (error?: unknown) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        clearInterval(monitor);
        signal.removeEventListener("abort", onAbort);
        if (error !== undefined) reject(error);
        else resolve();
      };
      const onAbort = () => finish(new Error("harness_cancelled"));
      const check = () => {
        if (captureFailure) finish(new Error(captureFailure));
        else if (monitorCapture && now() - lastBufferAt >= deadlines.captureMissing)
          finish(new Error("harness_capture_missing"));
      };
      signal.addEventListener("abort", onAbort, { once: true });
      if (signal.aborted) { onAbort(); return; }
      check();
      if (settled) return;
      timeout = setTimeout(() => finish(new Error(reason)), ms);
      if (monitorCapture) monitor = setInterval(check, 50);
      try {
        Promise.resolve(work()).then(() => {
          check();
          if (signal.aborted) onAbort();
          else finish();
        }, (error) => finish(error ?? new Error("harness_failed")));
      } catch (error) {
        finish(error ?? new Error("harness_failed"));
      }
    });
  }

  try {
    if (signal.aborted) throw new Error("harness_cancelled");
    acquired = true;
    if (!capture) {
      await waitFor(
        () => resources.preparePlayback?.() ?? Promise.resolve(),
        deadlines.preparation,
        "harness_preparation_timeout",
      );
    } else {
      await waitFor(
        () => resources.capture.start((error) => {
          if (!active || signal.aborted) return;
          if (error !== undefined) {
            captureFailure ??= diagnosticFailure(error);
            return;
          }
          if (received && now() - lastBufferAt >= deadlines.captureMissing) {
            captureFailure ??= "harness_capture_missing";
            return;
          }
          received++;
          lastBufferAt = now();
        }),
        deadlines.captureStartup,
        "capture_start_timeout",
      );
      if (!received) lastBufferAt = now();
    }
    for (let cycle = 1; cycle <= cycles; cycle++) {
      if (signal.aborted) throw new Error("harness_cancelled");
      const observation = {
        cycle,
        player_started: false,
        player_completed: false,
        capture_continuous: capture ? false : null,
      };
      results.push(observation);
      const player = resources.player(mode === "capture_retained_player");
      let acceptingStatus = true;
      let disposed = false;
      let cycleFailed = false;
      const dispose = () => {
        if (disposed) return;
        disposed = true;
        try { player.dispose(); }
        catch {
          cleanupFailure ??= "harness_cleanup_failed";
          throw new Error("harness_cleanup_failed");
        }
      };
      try {
        await waitFor(() => new Promise<void>((resolve, reject) => {
          player.onStatus((status) => {
            if (!acceptingStatus || signal.aborted) return;
            if (status.error) {
              acceptingStatus = false;
              reject(new Error("harness_playback_error"));
              return;
            }
            if (status.playing) observation.player_started = true;
            if (status.didJustFinish) {
              acceptingStatus = false;
              resolve();
            }
          });
          player.play();
        }), 8000, "harness_playback_timeout", capture);
        observation.player_completed = true;
        if (!observation.player_started) throw new Error("harness_start_not_observed");
        const atCompletion = received;
        // Disposal may deactivate a non-retained player's session. Fresh capture
        // must survive that operation as well as the completion callback.
        dispose();
        if (capture) {
          // Expo defers session deactivation by 100 ms. Observe multiple new
          // buffers beyond that window, rather than accepting a queued callback.
          const verifyAfter = now() + 250;
          let poll: ReturnType<typeof setInterval> | undefined;
          try {
            await waitFor(() => new Promise<void>((resolve) => {
              poll = setInterval(() => {
                if (received > atCompletion + 2 && lastBufferAt >= verifyAfter &&
                    now() - lastBufferAt < 300) resolve();
              }, 50);
            }), deadlines.captureMissing, "harness_capture_missing", true);
          } finally {
            clearInterval(poll);
          }
          observation.capture_continuous = true;
        }
      } catch (error) {
        cycleFailed = true;
        throw error;
      } finally {
        acceptingStatus = false;
        try { dispose(); }
        catch (error) { if (!cycleFailed) throw error; }
      }
    }
  } catch (error) {
    failure = diagnosticFailure(error);
  } finally {
    active = false;
    if (acquired) {
      try {
        await bounded(resources.capture.stop(), deadlines.captureStartup, "harness_cleanup_timeout");
      } catch (error) {
        cleanupFailure ??= diagnosticFailure(error, "harness_cleanup_failed");
      }
    }
  }
  const metadata = {
    mode,
    cycles: results,
    received_buffers: received,
    physical_sound_verified: false,
    status: failure || cleanupFailure ? "failed" : "callbacks_and_capture_passed",
    ...(cleanupFailure ? { cleanup_failure: cleanupFailure } : {}),
  };
  if (failure || cleanupFailure)
    throw new IsolationFailure(failure ?? cleanupFailure!, metadata);
  return metadata;
}
