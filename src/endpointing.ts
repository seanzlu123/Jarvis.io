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

// Learning checkpoint: this function intentionally has no policy implementation yet.
// It will receive one local speech/silence observation at a time and return Jarvis's
// endpointing decision without knowing anything about Expo, STT, Gemini, or TTS.
export function observeEndpointing(
  state: EndpointingState,
  observation: SpeechObservation,
  _config: EndpointingConfig,
): EndpointingResult {
  /*
  *jarvis calls this function repeatedly while monitoring the microphone.

  *'state' is Jarvis's memory from the previous microphone check.
  *'observation' is what the microphone says right now:
  *"I hear speech" or "I hear silence."

  */


  /*
  Chapter 1: Nobody has started talking yet.

  Silence at this point is normal. Do not create or end an utterance.

  */
  // Before speech begins, silence must never end a turn.
  // Jarvis is simply armed and waiting for the user to start talking.
  if (!state.hasSpeechStarted) {
    if (!observation.isSpeech) {
      return {
        decision: 'WAITING_FOR_SPEECH',
        state: {
          hasSpeechStarted: false,
          silenceStartedAtMs: null,
        },
      };
    }

    // User made their first sound. jarvis now knows a real utterance has begun.
    // Next microphone observation will receive 'hasSpeechStarted: true'.
    return {
      decision: 'SPEECH_STARTED',
      state: {
        hasSpeechStarted: true,
        silenceStartedAtMs: null,
      },
    };
  }


   /*
   * Chapter 2: the user has already started an utterance.
   *
   * If we hear speech now, user is either still talking or resumed after a short pause. 
   * after a short pause. Either way, keep this same utterance alive.
   */
  if (observation.isSpeech) {
    return {
      decision: 'CONTINUE_UTTERANCE',
      state: {
        hasSpeechStarted: true,
        silenceStartedAtMs: null, //Any earlier silence does not matter anymore, 
        //since user resumed speaking so there is no end-of-turn pause. 
      }
    }
  }
  /*
   * Chapter 3: Speech has started, but jarvis now hears silence.
   *
   * Jarvis should not end the recording immediately. people naturally pause
   * between words and while thinking, so first we remember when the silence began.
   */

  //We heard silence after the user had already started talking.
  if (state.silenceStartedAtMs === null){
    return {
      //This is only the first quient moment. Keep recording in case the user resumes.
      decision: 'CONTINUE_UTTERANCE',
      state: {
        hasSpeechStarted: true,
        silenceStartedAtMs: observation.observedAtMs
      },
    };
  }

  //Silence was already happening on an earlier observation.
  //Work out how long the user has been quiet.
  const silenceDurationMS = observation.observedAtMs - state.silenceStartedAtMs;

  //A short pause is still part of the same sentence or utterance.
  if (silenceDurationMS < _config.endOfTurnSilenceMs){
    return {
      //Keep the silence start time so the next observation can measure
      //the total length of this same pause.
      decision: 'CONTINUE_UTTERANCE',
      state,
    }
  }


  //The pause lasted long enough. Treat this utterance as complete.
  //
  //Later, App.tsx will see END_UTTERANCE, stop the recorder, 
  //and send the finished audio to the existing /stt endpoint.
  return {
    decision: 'END_UTTERANCE',
    state,
  }
}
