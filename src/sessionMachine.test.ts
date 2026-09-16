import { describe, expect, it } from 'vitest';

import { transition } from './sessionMachine';

describe('transition', () => {
  // Example 1: a valid event advances Jarvis to the expected next state.
  it('moves from Idle to Listening when listening starts', () => {
    const nextState = transition('Idle', 'START_LISTENING');

    expect(nextState).toBe('Listening');
  });

  // Example 2: the next valid event continues the normal conversation flow.
  it('moves from Listening to Processing when the user finishes speaking', () => {
    const nextState = transition('Listening', 'USER_FINISHED_SPEAKING');

    expect(nextState).toBe('Processing');
  });

  it('moves from Idle to Processing when text is submitted', () => {
    expect(transition('Idle', 'TEXT_SUBMITTED')).toBe('Processing');
  });

  it('moves from Processing to Speaking when audio playback starts', () => {
    expect(transition('Processing', 'PLAYBACK_STARTED')).toBe('Speaking');
  });

  it('moves from Speaking to Idle when speaking finishes', () => {
    expect(transition('Speaking', 'SPEAKING_FINISHED')).toBe('Idle');
  });

  it.each(['Idle', 'Listening', 'Processing', 'Speaking'] as const)(
    'returns to Idle when Stop is received from %s',
    (state) => {
      expect(transition(state, 'STOP')).toBe('Idle');
    },
  );

  it('keeps the current state when an event is invalid', () => {
    expect(transition('Idle', 'PLAYBACK_STARTED')).toBe('Idle');
  });
});
