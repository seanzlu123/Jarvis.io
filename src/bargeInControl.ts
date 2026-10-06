import {
  isVerifiedSpeaker,
  type SpeakerVerificationResult,
} from './speakerVerification';

export type BargeInControlOutcome =
  | { status: 'ignored'; reason: 'speaker_not_verified' | 'stale_turn' }
  | {
      status: 'accepted';
      interruptionRequestId: number;
      recording: 'adopted' | 'started';
    };

export type BargeInControlDependencies = {
  getActiveRequestId: () => number;
  setActiveRequestId: (requestId: number) => void;
  abortActiveRequest: () => void;
  disposeActivePlayback: () => void;
  prepareEndpointingForVerifiedSpeech: () => void;
  getActiveRecordingId: () => number | null;
  isRecorderRecording: () => boolean;
  setActiveRecordingId: (requestId: number | null) => void;
  startRecordingForRequest: (requestId: number) => void;
  transitionToListening: () => void;
};

type RunBargeInControlOptions = {
  speakingRequestId: number;
  verificationResult: SpeakerVerificationResult;
  dependencies: BargeInControlDependencies;
};

// This is Stage 3 only. Activity detection and speaker verification happen
// upstream; rejected or incomplete verification cannot enter the control path.
export function runBargeInControl({
  speakingRequestId,
  verificationResult,
  dependencies,
}: RunBargeInControlOptions): BargeInControlOutcome {
  if (!isVerifiedSpeaker(verificationResult)) {
    return { status: 'ignored', reason: 'speaker_not_verified' };
  }

  if (dependencies.getActiveRequestId() !== speakingRequestId) {
    return { status: 'ignored', reason: 'stale_turn' };
  }

  // Invalidate first. Any callback caused by aborting or disposing resources
  // will now fail its old request-ID check before it can mutate the new turn.
  const interruptionRequestId = speakingRequestId + 1;
  dependencies.setActiveRequestId(interruptionRequestId);
  dependencies.abortActiveRequest();
  dependencies.disposeActivePlayback();
  dependencies.prepareEndpointingForVerifiedSpeech();

  const canAdoptSpeakingCapture =
    dependencies.getActiveRecordingId() === speakingRequestId &&
    dependencies.isRecorderRecording();

  let recording: 'adopted' | 'started';
  if (canAdoptSpeakingCapture) {
    // The recorder itself keeps running. Only its request owner changes.
    dependencies.setActiveRecordingId(interruptionRequestId);
    recording = 'adopted';
  } else {
    // Recovery only: verified speech normally implies Speaking capture exists.
    dependencies.setActiveRecordingId(null);
    dependencies.startRecordingForRequest(interruptionRequestId);
    recording = 'started';
  }

  dependencies.transitionToListening();

  return {
    status: 'accepted',
    interruptionRequestId,
    recording,
  };
}
