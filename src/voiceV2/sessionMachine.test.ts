import { describe, expect, it } from 'vitest';
import { transitionVoiceSessionV2 as transition } from './sessionMachine';

describe('V2 session machine', () => {
  it('follows the normal adaptive voice loop', () => {
    let state = transition('IDLE', 'START');
    state = transition(state, 'SPEECH_STARTED');
    state = transition(state, 'POSSIBLE_END');
    state = transition(state, 'COMMIT_SENT');
    state = transition(state, 'TRANSCRIPT_COMMITTED');
    state = transition(state, 'AUDIO_READY');
    state = transition(state, 'PLAYBACK_STARTED');
    expect(transition(state, 'ASSISTANT_DONE')).toBe('ARMED');
  });

  it('models pre-playback continuation recovery', () => {
    expect(transition('COMMITTING', 'SPEECH_STARTED')).toBe('INTERRUPTED');
    expect(transition('ASSISTANT_GENERATING', 'SPEECH_STARTED')).toBe('INTERRUPTED');
    expect(transition('INTERRUPTED', 'RECOVER')).toBe('USER_SPEAKING');
  });

  it('can start a clean session again after an error', () => {
    expect(transition('ERROR', 'START')).toBe('ARMED');
  });

  it('re-arms when a committed false speech start has no transcript', () => {
    expect(transition('COMMITTING', 'RECOVER')).toBe('ARMED');
  });

  it.each([
    'ARMED',
    'USER_SPEAKING',
    'POSSIBLE_END',
    'COMMITTING',
    'ASSISTANT_GENERATING',
    'ASSISTANT_BUFFERING',
    'ASSISTANT_SPEAKING',
    'INTERRUPTED',
    'ERROR',
  ] as const)('stops safely from %s', (state) => {
    expect(transition(state, 'STOP')).toBe('IDLE');
  });
});
