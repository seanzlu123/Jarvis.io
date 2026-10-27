import { describe, expect, it } from "vitest";
import { CaptureClock, type CaptureFrame } from "./captureClock";
import { CAPTURE_PATCH } from "./foundationConfig";

function buffer(position = 0, rate = 16000, channels = 1, encoding: "int16" | "float32" = "int16"): CaptureFrame {
  const count = rate / 10;
  return {
    data: new ArrayBuffer(count * channels * (encoding === "int16" ? 2 : 4)),
    sampleRate: rate, channels, encoding,
    frameCount: count, framePosition: position, timestamp: position / rate,
    captureSessionId: "synthetic-capture", clockPatch: CAPTURE_PATCH,
    clockDomain: "native_host_seconds",
  };
}

describe("synthetic native clock consistency (not device calibration)", () => {
  it.each([
    [16000, 1, "int16"],
    [48000, 2, "int16"],
    [44100, 2, "float32"],
  ] as const)("compares matching buffer starts for 30 seconds at %i Hz / %i channels / %s", (rate, channels, encoding) => {
    const clock = new CaptureClock();
    for (let index = 0; index < 300; index++)
      clock.observe(buffer(index * rate / 10, rate, channels, encoding));
    expect(clock.summary.sampleDurationMs).toBe(30000);
    expect(clock.summary.nativeElapsedMs).toBeCloseTo(29900);
    expect(clock.summary.differenceMs).toBeCloseTo(0);
    expect(clock.summary.timing).toBe("unverified");
  });

  it.each([
    { timestamp: -1 },
    { timestamp: Number.NaN },
    { data: new ArrayBuffer(3) },
    { frameCount: 1599 },
    { framePosition: 0.5 },
    { channels: 0 },
  ])("rejects invalid frame metadata %j", (change) => {
    expect(() => new CaptureClock().observe({ ...buffer(), ...change })).toThrow();
  });

  it.each([
    { timestamp: 0 },
    { framePosition: 3200 },
    { captureSessionId: "another-native-capture" },
  ])("rejects clock, frame or capture identity discontinuity %j", (change) => {
    const clock = new CaptureClock();
    clock.observe(buffer());
    expect(() => clock.observe({ ...buffer(1600), ...change })).toThrow("capture_discontinuity");
  });

  it.each([
    buffer(4800, 48000),
    buffer(1600, 16000, 2),
    buffer(1600, 16000, 1, "float32"),
  ])("rejects a changed capture format", (next) => {
    const clock = new CaptureClock();
    clock.observe(buffer());
    expect(() => clock.observe(next)).toThrow("capture_format_changed");
  });

  it("rejects forward host-clock drift even when sample positions are contiguous", () => {
    const clock = new CaptureClock();
    for (let index = 0; index <= 10; index++) clock.observe(buffer(index * 1600));
    expect(() => clock.observe({ ...buffer(17600), timestamp: 1.5 })).toThrow("capture_clock_mismatch");
  });
});
