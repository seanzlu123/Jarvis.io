import { describe, expect, it } from 'vitest';
import {
  createActivityDetectorState,
  observePcmActivity,
} from './activityDetector';

function frame(amplitude: number, length = 160) {
  return new Int16Array(length).fill(amplitude);
}

describe('PCM activity detector', () => {
  it('learns quiet background without reporting speech', () => {
    let state = createActivityDetectorState(0.01);
    for (let timestamp = 0; timestamp <= 500; timestamp += 100) {
      const result = observePcmActivity(state, frame(100), timestamp);
      state = result.state;
      expect(result.activity).toBe('NO_ACTIVITY');
    }
    expect(state.noiseFloorRms).toBeLessThan(0.01);
  });

  it('rejects a brief cough-like spike shorter than minimum voiced time', () => {
    let state = createActivityDetectorState();
    state = observePcmActivity(state, frame(12_000), 0).state;
    const quiet = observePcmActivity(state, frame(100), 80);
    expect(quiet.activity).toBe('NO_ACTIVITY');
    expect(quiet.state.isSpeaking).toBe(false);
  });

  it('uses hysteresis for speech and silence transitions', () => {
    let state = createActivityDetectorState();
    expect(observePcmActivity(state, frame(8_000), 0).activity).toBe('NO_ACTIVITY');
    state = observePcmActivity(state, frame(8_000), 0).state;
    const started = observePcmActivity(state, frame(8_000), 130);
    expect(started.activity).toBe('SPEECH_STARTED');
    state = started.state;

    state = observePcmActivity(state, frame(100), 200).state;
    const silence = observePcmActivity(state, frame(100), 390);
    expect(silence.activity).toBe('SILENCE_STARTED');
    expect(silence.state.isSpeaking).toBe(false);

    const candidate = observePcmActivity(silence.state, frame(8_000), 410);
    expect(candidate.activity).toBe('NO_ACTIVITY');
    const resumed = observePcmActivity(candidate.state, frame(8_000), 540);
    expect(resumed.activity).toBe('SPEECH_STARTED');
    expect(resumed.state.silenceCandidateAtMs).toBeNull();
  });

  it('emits a fresh speech start for a later utterance', () => {
    let state = createActivityDetectorState();
    state = observePcmActivity(state, frame(8_000), 0).state;
    state = observePcmActivity(state, frame(8_000), 130).state;
    state = observePcmActivity(state, frame(100), 200).state;
    const silent = observePcmActivity(state, frame(100), 390);
    expect(observePcmActivity(silent.state, frame(100), 500).activity).toBe(
      'SILENCE_CONTINUES',
    );
    state = observePcmActivity(silent.state, frame(8_000), 600).state;
    expect(observePcmActivity(state, frame(8_000), 730).activity).toBe(
      'SPEECH_STARTED',
    );
  });
});
