import { describe, expect, it } from 'vitest';
import {
  createPcmSendGateState,
  routePcmFrame,
  type PcmSendGateState,
} from './pcmSendGate';

function frame(id: number, samples = 1_600) {
  return new Uint8Array(samples * 2).fill(id);
}

function route(
  state: PcmSendGateState,
  activity: Parameters<typeof routePcmFrame>[1]['activity'],
  timestampMs: number,
  id: number,
) {
  return routePcmFrame(state, {
    activity,
    timestampMs,
    sampleRate: 16_000,
    pcm: frame(id),
  });
}

describe('Scribe PCM send gate', () => {
  it('sends speech and only a configurable 240ms tail before gating silence', () => {
    let state = createPcmSendGateState();
    let result = route(state, 'SPEECH_STARTED', 0, 1);
    expect(result.chunksToSend).toHaveLength(1);
    state = result.state;

    result = route(state, 'SILENCE_STARTED', 200, 2);
    expect(result.chunksToSend).toHaveLength(1);
    state = result.state;
    result = route(state, 'SILENCE_CONTINUES', 400, 3);
    expect(result.chunksToSend).toHaveLength(1);
    state = result.state;
    result = route(state, 'SILENCE_CONTINUES', 440, 4);
    expect(result.chunksToSend).toEqual([]);
    expect(result.state.gated).toBe(true);
    expect(result.state.metrics.pcmFramesGatedForSilence).toBe(1);
    expect(result.state.metrics.silenceGatingStartedMs).toBe(440);
  });

  it('keeps bounded 200ms pre-roll and flushes it before resumed speech', () => {
    let state = createPcmSendGateState();
    state = route(state, 'SILENCE_STARTED', 0, 1).state;
    state = route(state, 'SILENCE_CONTINUES', 240, 2).state;
    state = route(state, 'SILENCE_CONTINUES', 340, 3).state;
    state = route(state, 'NO_ACTIVITY', 440, 4).state;
    expect(state.preRollBytes).toBe(6_400);

    const resumed = route(state, 'SPEECH_STARTED', 540, 5);
    expect(resumed.chunksToSend).toHaveLength(3);
    expect(resumed.chunksToSend.map((chunk) => chunk[0])).toEqual([3, 4, 5]);
    expect(resumed.state.preRollBytes).toBe(0);
    expect(resumed.state.metrics.prerollFramesFlushed).toBe(2);
    expect(resumed.state.metrics.speechResumedAfterGate).toBe(1);
  });

  it('never sends initial NO_ACTIVITY or accumulates more than the pre-roll bound', () => {
    let state = createPcmSendGateState();
    for (let timestampMs = 0; timestampMs <= 1_000; timestampMs += 100) {
      const result = route(state, 'NO_ACTIVITY', timestampMs, timestampMs / 100);
      expect(result.chunksToSend).toEqual([]);
      state = result.state;
    }
    expect(state.preRollBytes).toBe(6_400);
    expect(state.preRoll).toHaveLength(2);
    expect(state.metrics.pcmFramesSentToScribe).toBe(0);
  });

  it('does not reopen transport for a brief spike rejected as NO_ACTIVITY', () => {
    let state = createPcmSendGateState();
    state = route(state, 'SILENCE_STARTED', 0, 1).state;
    state = route(state, 'SILENCE_CONTINUES', 300, 2).state;
    const spike = route(state, 'NO_ACTIVITY', 340, 3);
    expect(spike.chunksToSend).toEqual([]);
    expect(spike.state.gated).toBe(true);
    expect(spike.state.metrics.speechResumedAfterGate).toBe(0);
  });
});
