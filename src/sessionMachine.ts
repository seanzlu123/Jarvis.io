// All valid phases Jarvis can be in during the simulation.
export type SessionState = 'Idle' | 'Listening' | 'Processing' | 'Speaking';

// Actions that can request a change in Jarvis's session state.
export type SessionEvent =
  | 'START_LISTENING'
  | 'USER_FINISHED_SPEAKING'
  | 'PLAYBACK_STARTED'
  | 'SPEAKING_FINISHED'
  | 'TEXT_SUBMITTED'
  | 'STOP';

// Return the state Jarvis should enter after receiving an event.
export function transition(
  state: SessionState,
  event: SessionEvent,
): SessionState {
  if (state === 'Idle' && event === 'START_LISTENING') {
    return 'Listening';
  }

  // A typed message skips voice listening and begins backend processing.
  if (state === 'Idle' && event === 'TEXT_SUBMITTED') {
    return 'Processing';
  }

  // Begin processing only after the user has finished speaking.
  if (state === 'Listening' && event === 'USER_FINISHED_SPEAKING') {
    return 'Processing';
  }

  if (state === 'Processing' && event === 'PLAYBACK_STARTED') {
    return 'Speaking';
  }

  if (state === 'Speaking' && event === 'SPEAKING_FINISHED') {
    return 'Idle';
  }

  // Stop cancels the current session and returns Jarvis to Idle.
  if (event === 'STOP') {
    return 'Idle';
  }
  // Invalid events leave Jarvis in the current state.
  return state;
}
