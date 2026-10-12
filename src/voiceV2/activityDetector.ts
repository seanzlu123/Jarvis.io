export type AudioActivity =
  | 'SPEECH_STARTED'
  | 'SPEECH_CONTINUES'
  | 'SILENCE_STARTED'
  | 'SILENCE_CONTINUES'
  | 'NO_ACTIVITY';

export type ActivityDetectorConfig = {
  noiseEwmaAlpha: number;
  speechOnRatio: number;
  speechOffRatio: number;
  speechOffToOnRatio: number;
  minSpeechOnRms: number;
  minSpeechOffRms: number;
  minVoicedMs: number;
  minSilenceMs: number;
};

export const DEFAULT_ACTIVITY_DETECTOR_CONFIG: ActivityDetectorConfig = {
  noiseEwmaAlpha: 0.08,
  speechOnRatio: 3.2,
  speechOffRatio: 1.8,
  speechOffToOnRatio: 0.75,
  minSpeechOnRms: 0.018,
  minSpeechOffRms: 0.011,
  minVoicedMs: 120,
  minSilenceMs: 180,
};

export type ActivityDetectorState = {
  noiseFloorRms: number;
  isSpeaking: boolean;
  voicedCandidateAtMs: number | null;
  silenceCandidateAtMs: number | null;
  silenceAnnounced: boolean;
};

export type ActivityObservation = {
  state: ActivityDetectorState;
  activity: AudioActivity;
  rms: number;
  speechOnThreshold: number;
  speechOffThreshold: number;
};

export type ActivityDiagnosticState = {
  lastLoggedAtMs: number | null;
  lastActivity: AudioActivity | null;
};

export function createActivityDetectorState(
  initialNoiseFloorRms = 0.004,
): ActivityDetectorState {
  return {
    noiseFloorRms: initialNoiseFloorRms,
    isSpeaking: false,
    voicedCandidateAtMs: null,
    silenceCandidateAtMs: null,
    silenceAnnounced: false,
  };
}

export function createActivityDiagnosticState(): ActivityDiagnosticState {
  return { lastLoggedAtMs: null, lastActivity: null };
}

export function observeActivityDiagnostic(
  current: ActivityDiagnosticState,
  activity: AudioActivity,
  observedAtMs: number,
  throttleMs = 400,
): { state: ActivityDiagnosticState; shouldLog: boolean } {
  const transitioned = current.lastActivity !== activity;
  const intervalElapsed =
    current.lastLoggedAtMs === null || observedAtMs - current.lastLoggedAtMs >= throttleMs;
  const shouldLog = transitioned || intervalElapsed;
  return {
    state: {
      lastActivity: activity,
      lastLoggedAtMs: shouldLog ? observedAtMs : current.lastLoggedAtMs,
    },
    shouldLog,
  };
}

export function pcm16Rms(pcm: Int16Array) {
  if (pcm.length === 0) return 0;
  let sumSquares = 0;
  for (const sample of pcm) {
    const normalized = sample / 32768;
    sumSquares += normalized * normalized;
  }
  return Math.sqrt(sumSquares / pcm.length);
}

export function observePcmActivity(
  current: ActivityDetectorState,
  pcm: Int16Array,
  observedAtMs: number,
  config = DEFAULT_ACTIVITY_DETECTOR_CONFIG,
): ActivityObservation {
  const rms = pcm16Rms(pcm);
  const speechOnThreshold = Math.max(
    config.minSpeechOnRms,
    current.noiseFloorRms * config.speechOnRatio,
  );
  const speechOffThreshold = Math.max(
    config.minSpeechOffRms,
    current.noiseFloorRms * config.speechOffRatio,
    speechOnThreshold * config.speechOffToOnRatio,
  );
  const state = { ...current };

  if (!state.isSpeaking) {
    if (rms >= speechOnThreshold) {
      state.voicedCandidateAtMs ??= observedAtMs;
      if (observedAtMs - state.voicedCandidateAtMs >= config.minVoicedMs) {
        state.isSpeaking = true;
        state.voicedCandidateAtMs = null;
        state.silenceCandidateAtMs = null;
        state.silenceAnnounced = false;
        return { state, activity: 'SPEECH_STARTED', rms, speechOnThreshold, speechOffThreshold };
      }
      return { state, activity: 'NO_ACTIVITY', rms, speechOnThreshold, speechOffThreshold };
    }

    state.voicedCandidateAtMs = null;
    state.noiseFloorRms =
      current.noiseFloorRms * (1 - config.noiseEwmaAlpha) +
      rms * config.noiseEwmaAlpha;
    return {
      state,
      activity: state.silenceAnnounced ? 'SILENCE_CONTINUES' : 'NO_ACTIVITY',
      rms,
      speechOnThreshold,
      speechOffThreshold,
    };
  }

  if (rms <= speechOffThreshold) {
    state.silenceCandidateAtMs ??= observedAtMs;
    if (observedAtMs - state.silenceCandidateAtMs >= config.minSilenceMs) {
      const started = !current.silenceAnnounced;
      state.isSpeaking = false;
      state.silenceAnnounced = true;
      return {
        state,
        activity: started ? 'SILENCE_STARTED' : 'SILENCE_CONTINUES',
        rms,
        speechOnThreshold,
        speechOffThreshold,
      };
    }
    return { state, activity: 'SPEECH_CONTINUES', rms, speechOnThreshold, speechOffThreshold };
  }

  state.silenceCandidateAtMs = null;
  state.silenceAnnounced = false;
  return { state, activity: 'SPEECH_CONTINUES', rms, speechOnThreshold, speechOffThreshold };
}
