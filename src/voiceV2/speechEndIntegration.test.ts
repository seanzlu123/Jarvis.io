import { describe, expect, it } from 'vitest';
import {
  createActivityDetectorState,
  observePcmActivity,
} from './activityDetector';
import {
  createPcmSendGateState,
  routePcmFrame,
} from './pcmSendGate';
import {
  createTurnManagerState,
  observeTurn,
  type TurnManagerAction,
} from './turnManager';

function pcm(amplitude: number) {
  return new Int16Array(1_600).fill(amplitude);
}

describe('synthetic PCM speech-end integration', () => {
  it('gates real silence PCM and bounds synthetic counting transcript drift', () => {
    let activityState = createActivityDetectorState();
    let gateState = createPcmSendGateState();
    let turnState = createTurnManagerState();
    let lastActions: TurnManagerAction[] = [];

    const feed = (amplitude: number, timestampMs: number, partialTranscript: string) => {
      const samples = pcm(amplitude);
      const activity = observePcmActivity(activityState, samples, timestampMs);
      activityState = activity.state;
      const routed = routePcmFrame(gateState, {
        activity: activity.activity,
        timestampMs,
        sampleRate: 16_000,
        pcm: new Uint8Array(samples.buffer),
      });
      gateState = routed.state;
      const turnTimestampMs =
        activity.activity === 'SILENCE_STARTED'
          ? activity.state.silenceCandidateAtMs ?? timestampMs
          : timestampMs;
      const observed = observeTurn(turnState, {
        audioActivity: activity.activity,
        timestampMs: turnTimestampMs,
        partialTranscript,
      });
      turnState = observed.state;
      lastActions = observed.actions;
    };

    const spoken = 'check check check 1 2 3 4 5 6 7 8 9 10';
    feed(8_000, 0, 'check check check');
    feed(8_000, 70, spoken);
    feed(8_000, 140, spoken);
    feed(8_000, 240, spoken);
    const silenceTimes = [340, 440, 540, 640, 740, 840, 940, 1_040, 1_140, 1_240];
    for (const [index, timestampMs] of silenceTimes.entries()) {
      const drift = Array.from({ length: index + 1 }, (_, offset) => 11 + offset);
      feed(100, timestampMs, `${spoken} ${drift.join(' ')}`);
    }

    expect(activityState.isSpeaking).toBe(false);
    expect(gateState.metrics.pcmFramesGatedForSilence).toBeGreaterThan(0);
    expect(gateState.metrics.pcmFramesSentToScribe).toBeLessThan(
      gateState.metrics.pcmFramesReceived,
    );
    expect(turnState.suspiciousSilenceRevisionCount).toBeGreaterThan(0);
    expect(lastActions[0]).toMatchObject({ type: 'COMMIT_TURN' });
  });

  it('flushes bounded pre-roll when actual PCM speech resumes mid-thought', () => {
    let activityState = createActivityDetectorState();
    let gateState = createPcmSendGateState();
    let turnState = createTurnManagerState();

    const feed = (amplitude: number, timestampMs: number, partialTranscript: string) => {
      const samples = pcm(amplitude);
      const activity = observePcmActivity(activityState, samples, timestampMs);
      activityState = activity.state;
      const routed = routePcmFrame(gateState, {
        activity: activity.activity,
        timestampMs,
        sampleRate: 16_000,
        pcm: new Uint8Array(samples.buffer),
      });
      gateState = routed.state;
      const observed = observeTurn(turnState, {
        audioActivity: activity.activity,
        timestampMs:
          activity.activity === 'SILENCE_STARTED'
            ? activity.state.silenceCandidateAtMs ?? timestampMs
            : timestampMs,
        partialTranscript,
      });
      turnState = observed.state;
      return observed.actions;
    };

    feed(8_000, 0, 'I think');
    feed(8_000, 70, 'I think we should...');
    feed(8_000, 140, 'I think we should...');
    feed(100, 240, 'I think we should...');
    feed(100, 340, 'I think we should...');
    feed(100, 440, 'I think we should...');
    feed(100, 540, 'I think we should...');
    feed(100, 640, 'I think we should...');
    feed(100, 740, 'I think we should...');
    const flushedBeforeResume = gateState.metrics.prerollFramesFlushed;
    feed(8_000, 800, 'I think we should...');
    feed(8_000, 870, 'I think we should maybe');
    const resumed = feed(8_000, 940, 'I think we should maybe change it.');

    expect(resumed[0]).toMatchObject({ type: 'RESUME_SPEAKING', pauseMs: 700 });
    expect(gateState.metrics.prerollFramesFlushed).toBeGreaterThan(flushedBeforeResume);
    expect(gateState.metrics.speechResumedAfterGate).toBe(1);
    expect(turnState.pauseProfile.recentIntraTurnPausesMs).toEqual([700]);
  });
});
