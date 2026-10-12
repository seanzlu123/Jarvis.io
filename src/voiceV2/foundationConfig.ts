// Public presentation/capability flags never authorize provider access.
export const DIAGNOSTICS_ENABLED =
  (typeof __DEV__ !== "undefined" && __DEV__) ||
  process.env.EXPO_PUBLIC_DIAGNOSTICS === "true";
export const EXPERIMENTAL_PCM_OUTPUT =
  process.env.EXPO_PUBLIC_EXPERIMENTAL_PCM_OUTPUT === "true";
export const FOUNDATION_REVISION = "foundation-1";
export const CAPTURE_PATCH = "jarvis-capture-clock-1";
export const deadlines = {
  token: 10_000,
  connection: 10_000,
  captureStartup: 15_000,
  captureMissing: 2_000,
  sttFinal: 5_000,
  recognitionLiveness: 10_000,
  preparation: 5_000,
  playbackStart: 4_000,
  playbackStall: 5_000,
  generationProgress: 15_000,
  idle: 90_000,
  session: 20 * 60_000,
  utterance: 30_000,
};
export async function bounded<T>(
  promise: Promise<T>,
  ms: number,
  reason: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(reason)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
