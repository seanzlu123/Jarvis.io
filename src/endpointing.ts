// Jarvis-owned contract for deciding whether an utterance should keep recording.
// A VAD/metering adapter reports observations; this module must not depend on Expo.

export type SpeechObservation = {
  // True when the low-level audio source considers this moment likely to contain speech.
  isSpeech: boolean;
  // A monotonic timestamp in milliseconds for comparing silence durations.
  observedAtMs: number;
};

export type EndpointingState = {
  // False until the current utterance receives its first speech observation.
  hasSpeechStarted: boolean;
  // Null while speech is active; set when silence begins after speech.
  silenceStartedAtMs: number | null;
};

export type EndpointingConfig = {
  // Jarvis should only finish an utterance after silence lasts at least this long.
  endOfTurnSilenceMs: number;
};

export type EndpointingDecision =
  | 'WAITING_FOR_SPEECH'
  | 'SPEECH_STARTED'
  | 'CONTINUE_UTTERANCE'
  | 'END_UTTERANCE';

export type EndpointingResult = {
  decision: EndpointingDecision;
  state: EndpointingState;
};

export function createEndpointingState(): EndpointingState {
  return {
    hasSpeechStarted: false,
    silenceStartedAtMs: null,
  };
}

// Speaker verification happens after speech has already started. This state
// lets an adopted Speaking-time recording continue through the existing
// silence/endpointing policy without waiting for a second speech onset.
export function createSpeechStartedEndpointingState(): EndpointingState {
  return {
    hasSpeechStarted: true,
    silenceStartedAtMs: null,
  };
}

// Receives one local speech/silence observation at a time and returns Jarvis's
// endpointing decision without knowing anything about Expo, STT, Gemini, or TTS.
export function observeEndpointing(
  state: EndpointingState,
  observation: SpeechObservation,
  config: EndpointingConfig,
): EndpointingResult {
  // Before speech begins, silence leaves Jarvis armed and waiting.
  if (!state.hasSpeechStarted) {
    if (!observation.isSpeech) {
      return {
        decision: 'WAITING_FOR_SPEECH',
        state: createEndpointingState(),
      };
    }

    // The first speech observation starts a real utterance.
    return {
      decision: 'SPEECH_STARTED',
      state: {
        hasSpeechStarted: true,
        silenceStartedAtMs: null,
      },
    };
  }

  // Speech continues the utterance and clears any in-progress silence window.
  if (observation.isSpeech) {
    return {
      decision: 'CONTINUE_UTTERANCE',
      state: {
        hasSpeechStarted: true,
        silenceStartedAtMs: null,
      },
    };
  }

  // The first silence after speech starts the end-of-turn timer.
  if (state.silenceStartedAtMs === null) {
    return {
      decision: 'CONTINUE_UTTERANCE',
      state: {
        hasSpeechStarted: true,
        silenceStartedAtMs: observation.observedAtMs,
      },
    };
  }

  const silenceDurationMs =
    observation.observedAtMs - state.silenceStartedAtMs;

  // A short pause remains part of the current utterance.
  if (silenceDurationMs < config.endOfTurnSilenceMs) {
    return {
      decision: 'CONTINUE_UTTERANCE',
      state,
    };
  }

  // The pause crossed the configured threshold. This is only a policy decision;
  // recorder finalization remains the caller's responsibility.
  return {
    decision: 'END_UTTERANCE',
    state,
  };
}
