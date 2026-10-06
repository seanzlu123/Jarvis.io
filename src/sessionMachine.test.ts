import { describe, expect, it } from 'vitest';

import { transition } from './sessionMachine';

describe('transition', () => {
  it('arms a voice session from Idle', () => {
    const nextState = transition('Idle', 'VOICE_SESSION_STARTED');

    expect(nextState).toBe('Listening');
  });

  it('moves from Listening to Processing when an utterance is captured', () => {
    const nextState = transition('Listening', 'UTTERANCE_CAPTURED');

    expect(nextState).toBe('Processing');
  });

  it('moves from Idle to Processing when text is submitted', () => {
    expect(transition('Idle', 'TEXT_SUBMITTED')).toBe('Processing');
  });

  it('moves from Processing to Speaking when audio playback starts', () => {
    expect(transition('Processing', 'PLAYBACK_STARTED')).toBe('Speaking');
  });

  it('returns to Listening when a standalone transcript is received', () => {
    expect(transition('Processing', 'TRANSCRIPT_RECEIVED')).toBe('Listening');
  });

  it('moves from Speaking to Idle when speaking finishes', () => {
    expect(transition('Speaking', 'SPEAKING_FINISHED')).toBe('Idle');
  });

  it('keeps a voice session armed when its response finishes', () => {
    expect(transition('Speaking', 'VOICE_RESPONSE_FINISHED')).toBe('Listening');
  });

  it('returns to Listening after a voice turn fails', () => {
    expect(transition('Processing', 'VOICE_TURN_FAILED')).toBe('Listening');
  });

  it('returns to Listening when the user barges into Jarvis speaking', () => {
    expect(transition('Speaking', 'BARGE_IN_STARTED')).toBe('Listening');
  });

  it('returns to Idle when Stop follows a confirmed barge-in', () => {
    const listening = transition('Speaking', 'BARGE_IN_STARTED');

    expect(transition(listening, 'STOP')).toBe('Idle');
  });

  it('preserves the normal automatic voice loop', () => {
    const listening = transition('Idle', 'VOICE_SESSION_STARTED');
    const processing = transition(listening, 'UTTERANCE_CAPTURED');
    const speaking = transition(processing, 'PLAYBACK_STARTED');

    expect(transition(speaking, 'VOICE_RESPONSE_FINISHED')).toBe('Listening');
  });

  it('preserves the typed chat flow', () => {
    const processing = transition('Idle', 'TEXT_SUBMITTED');
    const speaking = transition(processing, 'PLAYBACK_STARTED');

    expect(transition(speaking, 'SPEAKING_FINISHED')).toBe('Idle');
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
