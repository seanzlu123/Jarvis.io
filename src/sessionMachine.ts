// All valid phases Jarvis can be in during the simulation.
export type SessionState = 'Idle' | 'Listening' | 'Processing' | 'Speaking'

// List actions that can request a change in Jarvis's sessionn state.
export type SessionEvent = 
  | 'START_LISTENING'
  | 'USER_FINISHED_SPEAKING'
  | 'RESPONSE_READY'
  | 'SPEAKING_FINISHED'
  | 'STOP';

// Return the state Jarvis should enter after receiving an event.
export function transition(
  state: SessionState,
  event: SessionEvent,
) : SessionState{

  //Start Listening only when jarvis is waiting
  if (state == 'Idle' && event == 'START_LISTENING'){
    return 'Listening';
  }

  // Begin processing only after the user has finished speaking.
  if (state == 'Listening' && event == 'USER_FINISHED_SPEAKING'){
    return 'Processing';
  }

  //Begin speaking once a response is ready.
  if (state == 'Processing' && event == 'RESPONSE_READY'){
    return 'Speaking';
  }

  //Return to waiting after Jarvis finishes speaking.
  if (state == 'Speaking' && event == 'SPEAKING_FINISHED'){
    return 'Idle';
  }

  // Stop cancels the current session and returns Jarvis to Idle.
  if (event == 'STOP'){
    return 'Idle';
  }


  return state;
}
