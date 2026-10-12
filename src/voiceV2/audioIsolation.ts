import { bounded, deadlines } from "./foundationConfig";
import { diagnosticFailure } from "./diagnosticFailure";
export type IsolationMode =
  | "mic_off"
  | "capture_default_player"
  | "capture_retained_player";
export type IsolationPlayer = {
  play: () => void;
  dispose: () => void;
  onStatus: (
    callback: (status: {
      playing: boolean;
      didJustFinish: boolean;
      error?: unknown;
    }) => void,
  ) => void;
};
export type IsolationResources = {
  preparePlayback?: () => Promise<void>;
  capture: {
    start: (buffer: () => void) => Promise<void>;
    stop: () => Promise<void>;
  };
  player: (retain: boolean) => IsolationPlayer;
};
export class IsolationFailure extends Error {
  constructor(
    reason: string,
    readonly metadata: Record<string, unknown>,
  ) {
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
  const results: {
    cycle: number;
    player_started: boolean;
    player_completed: boolean;
    capture_continuous: boolean | null;
  }[] = [];
  const capture = mode !== "mic_off";
  try {
    if (!capture) await resources.preparePlayback?.();
    if (capture)
      await resources.capture.start(() => {
        received++;
        lastBufferAt = Date.now();
      });
    for (let cycle = 1; cycle <= cycles; cycle++) {
      if (signal.aborted) throw new Error("harness_cancelled");
      const before = received;
      const player = resources.player(mode === "capture_retained_player");
      let started = false;
      let onAbort: () => void = () => {};
      try {
        const finished = new Promise<void>((resolve, reject) => {
          onAbort = () => reject(new Error("harness_cancelled"));
          signal.addEventListener("abort", onAbort, { once: true });
          player.onStatus((status) => {
            if (status.error) reject(new Error("harness_playback_error"));
            if (status.playing) started = true;
            if (status.didJustFinish) resolve();
          });
          player.play();
        });
        await bounded(finished, 8000, "harness_playback_timeout");
        const atCompletion = received;
        // Completion callbacks alone cannot establish capture survived the end.
        if (capture)
          await bounded(
            new Promise<void>((resolve, reject) => {
              const deadline = Date.now() + deadlines.captureMissing;
              const poll = () => {
                if (signal.aborted) {
                  reject(new Error("harness_cancelled"));
                  return;
                }
                if (
                  received > before + 2 &&
                  received > atCompletion &&
                  Date.now() - lastBufferAt < 300
                ) {
                  resolve();
                  return;
                }
                if (Date.now() > deadline) {
                  reject(new Error("harness_capture_missing"));
                  return;
                }
                setTimeout(poll, 50);
              };
              setTimeout(poll, 250);
            }),
            deadlines.captureMissing + 500,
            "harness_capture_missing",
          );
        if (!started) throw new Error("harness_start_not_observed");
        results.push({
          cycle,
          player_started: started,
          player_completed: true,
          capture_continuous: capture ? true : null,
        });
      } finally {
        signal.removeEventListener("abort", onAbort);
        player.dispose();
      }
    }
    return {
      mode,
      cycles: results,
      received_buffers: received,
      physical_sound_verified: false,
      status: "callbacks_and_capture_passed",
    };
  } catch (error) {
    throw new IsolationFailure(
      diagnosticFailure(error),
      {
        mode,
        cycles: results,
        received_buffers: received,
        physical_sound_verified: false,
        status: "failed",
      },
    );
  } finally {
    await resources.capture.stop();
  }
}
