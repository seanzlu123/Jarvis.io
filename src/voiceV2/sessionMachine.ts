export type VoiceSessionV2State =
  | 'IDLE'
  | 'ARMED'
  | 'USER_SPEAKING'
  | 'POSSIBLE_END'
  | 'COMMITTING'
  | 'ASSISTANT_GENERATING'
  | 'ASSISTANT_BUFFERING'
  | 'ASSISTANT_SPEAKING'
  | 'INTERRUPTED'
  | 'ERROR';

export type VoiceSessionV2Event =
  | 'START'
  | 'SPEECH_STARTED'
  | 'POSSIBLE_END'
  | 'SPEECH_RESUMED'
  | 'COMMIT_SENT'
  | 'TRANSCRIPT_COMMITTED'
  | 'AUDIO_READY'
  | 'PLAYBACK_STARTED'
  | 'ASSISTANT_DONE'
  | 'INTERRUPT'
  | 'RECOVER'
  | 'FAIL'
  | 'STOP';

export function transitionVoiceSessionV2(
  state: VoiceSessionV2State,
  event: VoiceSessionV2Event,
): VoiceSessionV2State {
  if (event === 'STOP') return 'IDLE';
  if (event === 'FAIL') return 'ERROR';
  if (state === 'IDLE' && event === 'START') return 'ARMED';
  if (state === 'ARMED' && event === 'SPEECH_STARTED') return 'USER_SPEAKING';
  if (state === 'USER_SPEAKING' && event === 'POSSIBLE_END') return 'POSSIBLE_END';
  if (state === 'POSSIBLE_END' && event === 'SPEECH_RESUMED') return 'USER_SPEAKING';
  if (state === 'POSSIBLE_END' && event === 'COMMIT_SENT') return 'COMMITTING';
  if (state === 'COMMITTING' && event === 'TRANSCRIPT_COMMITTED') return 'ASSISTANT_GENERATING';
  if (state === 'COMMITTING' && event === 'SPEECH_STARTED') return 'INTERRUPTED';
  if (state === 'COMMITTING' && event === 'RECOVER') return 'ARMED';
  if (state === 'ASSISTANT_GENERATING' && event === 'AUDIO_READY') return 'ASSISTANT_BUFFERING';
  if (state === 'ASSISTANT_BUFFERING' && event === 'PLAYBACK_STARTED') return 'ASSISTANT_SPEAKING';
  if (
    (state === 'ASSISTANT_GENERATING' || state === 'ASSISTANT_BUFFERING') &&
    event === 'SPEECH_STARTED'
  ) return 'INTERRUPTED';
  if (state === 'INTERRUPTED' && event === 'RECOVER') return 'USER_SPEAKING';
  if (
    (state === 'ASSISTANT_GENERATING' ||
      state === 'ASSISTANT_BUFFERING' ||
      state === 'ASSISTANT_SPEAKING') &&
    event === 'ASSISTANT_DONE'
  ) return 'ARMED';
  if (
    (state === 'ASSISTANT_GENERATING' ||
      state === 'ASSISTANT_BUFFERING' ||
      state === 'ASSISTANT_SPEAKING') &&
    event === 'INTERRUPT'
  ) return 'INTERRUPTED';
  if (state === 'ERROR' && event === 'RECOVER') return 'ARMED';
  if (state === 'ERROR' && event === 'START') return 'ARMED';
  return state;
}

export function displayStateForV2(state: VoiceSessionV2State) {
  if (state === 'ASSISTANT_SPEAKING') return 'Speaking';
  if (
    state === 'COMMITTING' ||
    state === 'ASSISTANT_GENERATING' ||
    state === 'ASSISTANT_BUFFERING'
  ) return 'Thinking';
  if (state === 'IDLE') return 'Idle';
  if (state === 'ERROR') return 'Error';
  return 'Listening';
}
