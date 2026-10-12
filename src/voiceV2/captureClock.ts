import { CAPTURE_PATCH } from "./foundationConfig";
export type CaptureFrame = {
  data: ArrayBuffer;
  sampleRate: number;
  channels: number;
  timestamp: number;
  encoding?: "int16" | "float32";
  frameCount?: number;
  framePosition?: number;
  clockDomain?: string;
  clockPatch?: string;
  captureSessionId?: string;
};
export class CaptureClock {
  private first: number | null = null;
  private expectedPosition = 0;
  private basePosition = 0;
  private previousTimestamp: number | null = null;
  private rate = 0;
  private channels = 0;
  private encoding = "";
  private captureSessionId = "";
  summary = {
    timing: "unverified" as string,
    frames: 0,
    sampleDurationMs: 0,
    nativeElapsedMs: 0,
    differenceMs: 0,
    sampleRate: 0,
    channels: 0,
    clockDomain: "unavailable",
    reason: "awaiting_capture",
    patch: "unavailable",
  };
  observe(frame: CaptureFrame) {
    if (
      frame.clockPatch !== CAPTURE_PATCH ||
      frame.clockDomain !== "native_host_seconds"
    ) {
      this.summary.reason = "native_clock_patch_missing";
      throw new Error("native_clock_patch_missing");
    }
    const bytesPerSample = frame.encoding === "float32" ? 4 : 2;
    const frames = frame.data.byteLength / bytesPerSample / frame.channels;
    const invalid =
      !["int16", "float32"].includes(frame.encoding ?? "") ||
      !Number.isSafeInteger(frame.framePosition) ||
      frame.framePosition! < 0 ||
      !Number.isFinite(frame.timestamp) ||
      frame.timestamp < 0 ||
      !Number.isInteger(frames) ||
      frames <= 0 ||
      !Number.isFinite(frame.sampleRate) ||
      frame.sampleRate < 8_000 ||
      frame.sampleRate > 96_000 ||
      !Number.isInteger(frame.channels) ||
      frame.channels < 1 ||
      frame.channels > 2;
    if (invalid) throw new Error("capture_format_invalid");
    if (
      typeof frame.captureSessionId !== "string" ||
      !/^[a-zA-Z0-9-]{1,80}$/.test(frame.captureSessionId)
    )
      throw new Error("capture_identity_missing");
    if (this.first !== null && frame.captureSessionId !== this.captureSessionId)
      throw new Error("capture_discontinuity");
    this.captureSessionId = frame.captureSessionId;
    if (
      this.first !== null &&
      (this.rate !== frame.sampleRate ||
        this.channels !== frame.channels ||
        this.encoding !== frame.encoding)
    ) {
      throw new Error("capture_format_changed");
    }
    if (this.first === null && Number.isSafeInteger(frame.framePosition)) {
      this.expectedPosition = frame.framePosition!;
      this.basePosition = this.expectedPosition;
    }
    if (
      frame.frameCount !== frames ||
      frame.framePosition !== this.expectedPosition ||
      (this.previousTimestamp !== null &&
        frame.timestamp <= this.previousTimestamp)
    ) {
      throw new Error("capture_discontinuity");
    }
    this.first ??= frame.timestamp;
    this.rate = frame.sampleRate;
    this.channels = frame.channels;
    this.encoding = frame.encoding!;
    const nativeMs = (frame.timestamp - this.first) * 1_000;
    const sampleMs =
      ((this.expectedPosition - this.basePosition) / this.rate) * 1_000;
    const differenceMs = nativeMs - sampleMs;
    // This checks clock/sample consistency, not acoustic latency or device calibration.
    if (
      sampleMs > 1_000 &&
      Math.abs(differenceMs) > Math.max(200, sampleMs * 0.08)
    ) {
      throw new Error("capture_clock_mismatch");
    }
    this.expectedPosition += frames;
    this.previousTimestamp = frame.timestamp;
    this.summary = {
      timing: "unverified",
      frames: this.expectedPosition - this.basePosition,
      sampleDurationMs:
        ((this.expectedPosition - this.basePosition) / this.rate) * 1_000,
      nativeElapsedMs: nativeMs,
      differenceMs,
      sampleRate: this.rate,
      channels: this.channels,
      clockDomain: frame.clockDomain,
      reason: "sample_consistent_device_calibration_pending",
      patch: frame.clockPatch,
    };
    return frames;
  }
}
export function hostTicksToSeconds(
  ticks: number,
  numerator: number,
  denominator: number,
) {
  if (numerator <= 0 || denominator <= 0) throw new Error("invalid_timebase");
  return (ticks * numerator) / denominator / 1e9;
}
