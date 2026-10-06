import { describe, expect, it, vi } from 'vitest';

import {
  runBargeInControl,
  type BargeInControlDependencies,
} from './bargeInControl';
import type { SpeakerVerificationResult } from './speakerVerification';

function createHarness({
  activeRequestId = 20,
  activeRecordingId = 20,
  recorderIsRecording = true,
}: {
  activeRequestId?: number;
  activeRecordingId?: number | null;
  recorderIsRecording?: boolean;
} = {}) {
  const events: string[] = [];
  const startRecordingForRequest = vi.fn((requestId: number) => {
    events.push(`start-recording:${requestId}`);
    activeRecordingId = requestId;
  });

  const dependencies: BargeInControlDependencies = {
    getActiveRequestId: () => activeRequestId,
    setActiveRequestId: (requestId) => {
      activeRequestId = requestId;
      events.push(`invalidate:${requestId}`);
    },
    abortActiveRequest: () => events.push('abort'),
    disposeActivePlayback: () => events.push('dispose-playback'),
    prepareEndpointingForVerifiedSpeech: () =>
      events.push('prepare-endpointing'),
    getActiveRecordingId: () => activeRecordingId,
    isRecorderRecording: () => recorderIsRecording,
    setActiveRecordingId: (requestId) => {
      activeRecordingId = requestId;
      events.push(`recording-owner:${requestId}`);
    },
    startRecordingForRequest,
    transitionToListening: () => events.push('barge-in-started'),
  };

  return {
    dependencies,
    events,
    startRecordingForRequest,
    getActiveRequestId: () => activeRequestId,
    getActiveRecordingId: () => activeRecordingId,
  };
}

function run(
  verificationResult: SpeakerVerificationResult,
  harness = createHarness(),
  speakingRequestId = 20,
) {
  return {
    harness,
    outcome: runBargeInControl({
      speakingRequestId,
      verificationResult,
      dependencies: harness.dependencies,
    }),
  };
}

describe('runBargeInControl', () => {
  it('invalidates the speaking turn before aborting or disposing TTS', () => {
    const { harness, outcome } = run({ status: 'verified' });

    expect(outcome).toEqual({
      status: 'accepted',
      interruptionRequestId: 21,
      recording: 'adopted',
    });
    expect(harness.events).toEqual([
      'invalidate:21',
      'abort',
      'dispose-playback',
      'prepare-endpointing',
      'recording-owner:21',
      'barge-in-started',
    ]);
  });

  it('preserves the active Speaking recorder and transfers its ownership', () => {
    const { harness } = run({ status: 'verified' });

    expect(harness.getActiveRequestId()).toBe(21);
    expect(harness.getActiveRecordingId()).toBe(21);
    expect(harness.startRecordingForRequest).not.toHaveBeenCalled();
  });

  it('starts a recovery recorder only when Speaking capture is unavailable', () => {
    const harness = createHarness({
      activeRecordingId: null,
      recorderIsRecording: false,
    });
    const result = run({ status: 'verified' }, harness);

    expect(result.outcome).toMatchObject({
      status: 'accepted',
      recording: 'started',
    });
    expect(harness.startRecordingForRequest).toHaveBeenCalledWith(21);
    expect(harness.getActiveRecordingId()).toBe(21);
  });

  it('makes completion from the interrupted playback stale', () => {
    const { harness } = run({ status: 'verified' });
    const oldPlaybackCompletion = vi.fn();

    if (harness.getActiveRequestId() === 20) {
      oldPlaybackCompletion();
    }

    expect(oldPlaybackCompletion).not.toHaveBeenCalled();
    expect(harness.getActiveRequestId()).toBe(21);
  });

  it('ignores a verified result belonging to an old turn', () => {
    const harness = createHarness({ activeRequestId: 21 });
    const result = run({ status: 'verified' }, harness, 20);

    expect(result.outcome).toEqual({
      status: 'ignored',
      reason: 'stale_turn',
    });
    expect(harness.events).toEqual([]);
  });

  it.each<SpeakerVerificationResult>([
    { status: 'rejected' },
    { status: 'insufficient_audio' },
  ])('does nothing for $status verification', (verificationResult) => {
    const { harness, outcome } = run(verificationResult);

    expect(outcome).toEqual({
      status: 'ignored',
      reason: 'speaker_not_verified',
    });
    expect(harness.events).toEqual([]);
  });
});
