import { describe, expect, it } from 'vitest';
import {
  arrayBufferToBase64,
  downmixInt16Pcm,
  normalizeScribePcm,
  scribePcmFormat,
  scribeSampleRate,
} from './pcm';

describe('PCM transport helpers', () => {
  it('downmixes actual interleaved channels to mono', () => {
    const stereo = new Int16Array([1_000, 3_000, -2_000, 2_000]);
    expect([...downmixInt16Pcm(stereo.buffer, 2)]).toEqual([2_000, 0]);
  });

  it('uses the actual supported rate in the Scribe format', () => {
    expect(scribePcmFormat(48_000)).toBe('pcm_48000');
    expect(() => scribePcmFormat(12_345)).toThrow(/Unsupported/);
  });

  it('encodes bytes without Node-only Buffer', () => {
    expect(arrayBufferToBase64(new Uint8Array([77, 97, 110]).buffer)).toBe('TWFu');
  });

  it('resamples an unsupported actual hardware rate to the Scribe fallback rate', () => {
    const source = new Int16Array(1_234);
    source.fill(1_000);
    const targetRate = scribeSampleRate(12_340);
    const normalized = normalizeScribePcm(
      { data: source.buffer, channels: 1, sampleRate: 12_340 },
      targetRate,
    );
    expect(targetRate).toBe(16_000);
    expect(normalized.byteLength).toBe(Math.round(1_234 * 16_000 / 12_340) * 2);
  });
});
