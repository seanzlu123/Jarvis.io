import type { AudioActivity } from './activityDetector';
import {
  adaptiveNeutralThreshold,
  createPauseProfile,
  DEFAULT_PAUSE_PROFILE_CONFIG,
  recordIntraTurnPause,
  type PauseProfile,
  type PauseProfileConfig,
} from './pauseProfile';
import {
  deterministicCompletionScorer,
  type TurnCompletionClass,
  type TurnCompletionScorer,
} from './completionScorer';

export type TurnManagerPhase =
  | 'ARMED'
  | 'USER_SPEAKING'
  | 'POSSIBLE_END'
  | 'COMMITTING'
  | 'TURN_COMMITTED';

export type TurnManagerAction =
  | { type: 'WAIT' }
  | { type: 'ENTER_POSSIBLE_END' }
  | {
      type: 'COMMIT_TURN';
      completionClass: TurnCompletionClass;
      thresholdMs: number;
      reason: 'adaptive_threshold' | 'hard_max';
    }
  | { type: 'RESUME_SPEAKING'; pauseMs: number }
  | { type: 'REOPEN_COMMITTING_TURN' }
  | { type: 'REOPEN_COMMITTED_TURN' };

export type TurnManagerState = {
  phase: TurnManagerPhase;
  speechStartedAtMs: number | null;
  silenceStartedAtMs: number | null;
  lastPartialTranscript: string;
  lastTranscriptChangeAtMs: number | null;
  pauseProfile: PauseProfile;
};

export type TurnManagerConfig = {
  completeThresholdMs: number;
  incompleteThresholdMs: number;
  emptyTranscriptThresholdMs: number;
  transcriptStabilityMs: number;
  hardMaxSilenceMs: number;
  pauseProfile: PauseProfileConfig;
};

export const DEFAULT_TURN_MANAGER_CONFIG: TurnManagerConfig = {
  completeThresholdMs: 480,
  incompleteThresholdMs: 1_500,
  emptyTranscriptThresholdMs: 1_100,
  transcriptStabilityMs: 250,
  hardMaxSilenceMs: 2_800,
  pauseProfile: DEFAULT_PAUSE_PROFILE_CONFIG,
};

export type TurnObservation = {
  audioActivity: AudioActivity;
  timestampMs: number;
  partialTranscript?: string;
  assistantAudioStarted?: boolean;
};

export function createTurnManagerState(): TurnManagerState {
  return {
    phase: 'ARMED',
    speechStartedAtMs: null,
    silenceStartedAtMs: null,
    lastPartialTranscript: '',
    lastTranscriptChangeAtMs: null,
    pauseProfile: createPauseProfile(),
  };
}

export function computeCommitThreshold(
  completionClass: TurnCompletionClass,
  profile: PauseProfile,
  hasTranscript: boolean,
  config = DEFAULT_TURN_MANAGER_CONFIG,
) {
  if (!hasTranscript) return config.emptyTranscriptThresholdMs;
  if (completionClass === 'COMPLETE') return config.completeThresholdMs;
  if (completionClass === 'LIKELY_INCOMPLETE') {
    return config.incompleteThresholdMs;
  }
  return adaptiveNeutralThreshold(profile, config.pauseProfile);
}

export function observeTurn(
  current: TurnManagerState,
  observation: TurnObservation,
  config = DEFAULT_TURN_MANAGER_CONFIG,
  scorer: TurnCompletionScorer = deterministicCompletionScorer,
): { state: TurnManagerState; actions: TurnManagerAction[] } {
  const state = { ...current };
  const partial = observation.partialTranscript?.trim();
  if (partial !== undefined && partial !== state.lastPartialTranscript) {
    state.lastPartialTranscript = partial;
    state.lastTranscriptChangeAtMs = observation.timestampMs;
  }

  const speech =
    observation.audioActivity === 'SPEECH_STARTED' ||
    observation.audioActivity === 'SPEECH_CONTINUES';
  const silence =
    observation.audioActivity === 'SILENCE_STARTED' ||
    observation.audioActivity === 'SILENCE_CONTINUES';

  // Speech can resume after our manual commit request but before Scribe has
  // returned the stable committed prefix. Keep listening, then consume that
  // pending committed transcript as a prefix rather than starting generation.
  if (state.phase === 'COMMITTING' && speech && !observation.assistantAudioStarted) {
    state.phase = 'USER_SPEAKING';
    state.speechStartedAtMs = observation.timestampMs;
    state.silenceStartedAtMs = null;
    state.lastPartialTranscript = '';
    state.lastTranscriptChangeAtMs = null;
    return { state, actions: [{ type: 'REOPEN_COMMITTING_TURN' }] };
  }

  if (state.phase === 'TURN_COMMITTED' && speech && !observation.assistantAudioStarted) {
    state.phase = 'USER_SPEAKING';
    state.speechStartedAtMs = observation.timestampMs;
    state.silenceStartedAtMs = null;
    state.lastPartialTranscript = '';
    state.lastTranscriptChangeAtMs = null;
    return { state, actions: [{ type: 'REOPEN_COMMITTED_TURN' }] };
  }

  if (state.phase === 'ARMED' && speech) {
    state.phase = 'USER_SPEAKING';
    state.speechStartedAtMs = observation.timestampMs;
    return { state, actions: [{ type: 'WAIT' }] };
  }

  if (state.phase === 'USER_SPEAKING' && silence) {
    state.phase = 'POSSIBLE_END';
    state.silenceStartedAtMs = observation.timestampMs;
    return { state, actions: [{ type: 'ENTER_POSSIBLE_END' }] };
  }

  if (state.phase === 'POSSIBLE_END' && speech) {
    const pauseMs = Math.max(
      0,
      observation.timestampMs - (state.silenceStartedAtMs ?? observation.timestampMs),
    );
    state.pauseProfile = recordIntraTurnPause(
      state.pauseProfile,
      pauseMs,
      config.pauseProfile,
    );
    state.phase = 'USER_SPEAKING';
    state.silenceStartedAtMs = null;
    return { state, actions: [{ type: 'RESUME_SPEAKING', pauseMs }] };
  }

  if (state.phase === 'POSSIBLE_END' && silence) {
    const silenceMs = Math.max(
      0,
      observation.timestampMs - (state.silenceStartedAtMs ?? observation.timestampMs),
    );
    const transcript = state.lastPartialTranscript;
    const completionClass = scorer.score(transcript);
    const thresholdMs = computeCommitThreshold(
      completionClass,
      state.pauseProfile,
      transcript.length > 0,
      config,
    );
    const stableMs =
      state.lastTranscriptChangeAtMs === null
        ? Number.POSITIVE_INFINITY
        : observation.timestampMs - state.lastTranscriptChangeAtMs;
    const hardMax = silenceMs >= config.hardMaxSilenceMs;
    const stableEnough = !transcript || stableMs >= config.transcriptStabilityMs;

    if (hardMax || (silenceMs >= thresholdMs && stableEnough)) {
      state.phase = 'COMMITTING';
      return {
        state,
        actions: [
          {
            type: 'COMMIT_TURN',
            completionClass,
            thresholdMs,
            reason: hardMax ? 'hard_max' : 'adaptive_threshold',
          },
        ],
      };
    }
  }

  return { state, actions: [{ type: 'WAIT' }] };
}

export function markTurnCommitted(state: TurnManagerState): TurnManagerState {
  return { ...state, phase: 'TURN_COMMITTED', silenceStartedAtMs: null };
}

export function armForNextTurn(state: TurnManagerState): TurnManagerState {
  return {
    ...createTurnManagerState(),
    pauseProfile: state.pauseProfile,
  };
}
