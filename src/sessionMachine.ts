// All valid phases Jarvis can be in during the simulation.
export type SessionState = 'Idle' | 'Listening' | 'Processing' | 'Speaking';

// Actions that can request a change in Jarvis's session state.
export type SessionEvent =
  | 'VOICE_SESSION_STARTED'
  | 'UTTERANCE_CAPTURED'
  | 'PLAYBACK_STARTED'
  | 'SPEAKING_FINISHED'
  | 'TRANSCRIPT_RECEIVED'
  | 'VOICE_RESPONSE_FINISHED'
  | 'BARGE_IN_STARTED'
  | 'VOICE_TURN_FAILED'
  | 'TEXT_SUBMITTED'
  | 'STOP';

// Return the state Jarvis should enter after receiving an event.
export function transition(
  state: SessionState,
  event: SessionEvent,
): SessionState {
  // A microphone permission-approved voice session enters the listening loop.
  if (state === 'Idle' && event === 'VOICE_SESSION_STARTED') {
    return 'Listening';
  }

  // A typed message skips voice listening and begins backend processing.
  if (state === 'Idle' && event === 'TEXT_SUBMITTED') {
    return 'Processing';
  }

  // A finalized recording is ready for STT, Gemini, and then TTS processing.
  if (state === 'Listening' && event === 'UTTERANCE_CAPTURED') {
    return 'Processing';
  }

  if (state === 'Processing' && event === 'PLAYBACK_STARTED') {
    return 'Speaking';
  }

  // A standalone STT turn is complete after its transcript is displayed.
  if (state === 'Processing' && event === 'TRANSCRIPT_RECEIVED') {
    return 'Listening';
  }

  // A voice-service failure keeps the session armed so the user can retry.
  if (state === 'Processing' && event === 'VOICE_TURN_FAILED') {
    return 'Listening';
  }

  if (state === 'Speaking' && event === 'SPEAKING_FINISHED') {
    return 'Idle';
  }

  // Barge-in cancels Jarvis's current response and begins a new voice turn.
  if (state === 'Speaking' && event === 'BARGE_IN_STARTED') {
    return 'Listening';
  }

  // A completed voice response returns to an armed voice session.
  if (state === 'Speaking' && event === 'VOICE_RESPONSE_FINISHED') {
    return 'Listening';
  }

  // Stop cancels the current session and returns Jarvis to Idle.
  if (event === 'STOP') {
    return 'Idle';
  }
  // Invalid events leave Jarvis in the current state.
  return state;
}
