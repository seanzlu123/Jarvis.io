import { describe, expect, it } from 'vitest';

import { classifyAudioMeterReading } from './audioMetering';

describe('classifyAudioMeterReading', () => {
  it('normalizes the configured dB range to zero through one', () => {
    expect(classifyAudioMeterReading(-60)?.normalizedLevel).toBe(0);
    expect(classifyAudioMeterReading(-30)?.normalizedLevel).toBe(0.5);
    expect(classifyAudioMeterReading(0)?.normalizedLevel).toBe(1);
  });

  it('clamps readings outside the normalization range', () => {
    expect(classifyAudioMeterReading(-160)?.normalizedLevel).toBe(0);
    expect(classifyAudioMeterReading(6)?.normalizedLevel).toBe(1);
  });

  it('classifies the configured speech threshold', () => {
    expect(classifyAudioMeterReading(-40)?.isSpeech).toBe(true);
    expect(classifyAudioMeterReading(-40.1)?.isSpeech).toBe(false);
  });

  it('ignores non-finite SDK readings', () => {
    expect(classifyAudioMeterReading(Number.NaN)).toBeNull();
    expect(classifyAudioMeterReading(Number.POSITIVE_INFINITY)).toBeNull();
  });
});
