import { describe, expect, it } from 'vitest';

import {
  createEndpointingState,
  createSpeechStartedEndpointingState,
  observeEndpointing,
  type EndpointingState,
  type SpeechObservation,
} from './endpointing';

const config = { endOfTurnSilenceMs: 1_200 };

function observeSequence(observations: SpeechObservation[]) {
  let state = createEndpointingState();

  return observations.map((observation) => {
    const result = observeEndpointing(state, observation, config);
    state = result.state;
    return result;
  });
}

describe('observeEndpointing', () => {
  it('keeps waiting through long silence before speech', () => {
    const results = observeSequence([
      { isSpeech: false, observedAtMs: 0 },
      { isSpeech: false, observedAtMs: 5_000 },
      { isSpeech: false, observedAtMs: 30_000 },
    ]);

    expect(results.map(({ decision }) => decision)).toEqual([
      'WAITING_FOR_SPEECH',
      'WAITING_FOR_SPEECH',
      'WAITING_FOR_SPEECH',
    ]);
    expect(results.at(-1)?.state).toEqual(createEndpointingState());
  });

  it('marks the first speech observation as speech started', () => {
    const result = observeEndpointing(
      createEndpointingState(),
      { isSpeech: true, observedAtMs: 250 },
      config,
    );

    expect(result).toEqual({
      decision: 'SPEECH_STARTED',
      state: { hasSpeechStarted: true, silenceStartedAtMs: null },
    });
  });

  it('continues an utterance while speech remains continuous', () => {
    const results = observeSequence([
      { isSpeech: true, observedAtMs: 0 },
      { isSpeech: true, observedAtMs: 100 },
      { isSpeech: true, observedAtMs: 200 },
    ]);

    expect(results.map(({ decision }) => decision)).toEqual([
      'SPEECH_STARTED',
      'CONTINUE_UTTERANCE',
      'CONTINUE_UTTERANCE',
    ]);
    expect(results.at(-1)?.state.silenceStartedAtMs).toBeNull();
  });

  it('does not endpoint during a short mid-sentence pause', () => {
    const results = observeSequence([
      { isSpeech: true, observedAtMs: 0 },
      { isSpeech: false, observedAtMs: 300 },
      { isSpeech: false, observedAtMs: 1_499 },
    ]);

    expect(results.at(-1)).toEqual({
      decision: 'CONTINUE_UTTERANCE',
      state: { hasSpeechStarted: true, silenceStartedAtMs: 300 },
    });
  });

  it('clears a short silence window when speech resumes', () => {
    const results = observeSequence([
      { isSpeech: true, observedAtMs: 0 },
      { isSpeech: false, observedAtMs: 200 },
      { isSpeech: false, observedAtMs: 900 },
      { isSpeech: true, observedAtMs: 1_000 },
      { isSpeech: false, observedAtMs: 1_100 },
      { isSpeech: false, observedAtMs: 1_900 },
    ]);

    expect(results[3]).toEqual({
      decision: 'CONTINUE_UTTERANCE',
      state: { hasSpeechStarted: true, silenceStartedAtMs: null },
    });
    expect(results.at(-1)).toEqual({
      decision: 'CONTINUE_UTTERANCE',
      state: { hasSpeechStarted: true, silenceStartedAtMs: 1_100 },
    });
  });

  it('ends an utterance when post-speech silence reaches the threshold', () => {
    const results = observeSequence([
      { isSpeech: true, observedAtMs: 0 },
      { isSpeech: false, observedAtMs: 400 },
      { isSpeech: false, observedAtMs: 1_599 },
      { isSpeech: false, observedAtMs: 1_600 },
    ]);

    expect(results[2].decision).toBe('CONTINUE_UTTERANCE');
    expect(results[3].decision).toBe('END_UTTERANCE');
  });

  it('starts a new session with no speech or silence history', () => {
    const endedState: EndpointingState = {
      hasSpeechStarted: true,
      silenceStartedAtMs: 400,
    };
    expect(
      observeEndpointing(
        endedState,
        { isSpeech: false, observedAtMs: 1_600 },
        config,
      ).decision,
    ).toBe('END_UTTERANCE');

    const newSessionState = createEndpointingState();
    const firstResult = observeEndpointing(
      newSessionState,
      { isSpeech: false, observedAtMs: 10_000 },
      config,
    );

    expect(firstResult).toEqual({
      decision: 'WAITING_FOR_SPEECH',
      state: createEndpointingState(),
    });
  });

  it('continues endpointing after verified speech is adopted during playback', () => {
    const adoptedState = createSpeechStartedEndpointingState();
    const silenceStarted = observeEndpointing(
      adoptedState,
      { isSpeech: false, observedAtMs: 2_000 },
      config,
    );
    const ended = observeEndpointing(
      silenceStarted.state,
      { isSpeech: false, observedAtMs: 3_200 },
      config,
    );

    expect(silenceStarted).toEqual({
      decision: 'CONTINUE_UTTERANCE',
      state: { hasSpeechStarted: true, silenceStartedAtMs: 2_000 },
    });
    expect(ended.decision).toBe('END_UTTERANCE');
  });
});
