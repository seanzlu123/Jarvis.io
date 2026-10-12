import { describe, expect, it } from 'vitest';
import {
  armForNextTurn,
  createTurnManagerState,
  markTurnCommitted,
  observeTurn,
  type TurnManagerState,
} from './turnManager';

function observe(
  state: TurnManagerState,
  audioActivity: 'SPEECH_STARTED' | 'SPEECH_CONTINUES' | 'SILENCE_STARTED' | 'SILENCE_CONTINUES' | 'NO_ACTIVITY',
  timestampMs: number,
  partialTranscript?: string,
) {
  return observeTurn(state, { audioActivity, timestampMs, partialTranscript });
}

function speakingThenSilent(transcript: string) {
  let state = createTurnManagerState();
  state = observe(state, 'SPEECH_STARTED', 0, transcript).state;
  return observe(state, 'SILENCE_STARTED', 100, transcript).state;
}

function actionType(state: TurnManagerState, at: number, transcript: string) {
  return observe(state, 'SILENCE_CONTINUES', at, transcript).actions[0];
}

describe('adaptive Turn Manager matrix', () => {
  it.each([
    "What's two plus two?",
    'Set a timer for ten minutes.',
    'Can you give me the answer?',
  ])('commits completed case %s at the short threshold', (transcript) => {
    const state = speakingThenSilent(transcript);
    expect(actionType(state, 579, transcript).type).toBe('WAIT');
    expect(actionType(state, 580, transcript).type).toBe('COMMIT_TURN');
  });

  it.each([
    "What's Robert Downey Jr's...",
    'Jarvis, uh... I was wondering...',
    'I... I... I wanted to ask...',
    'I want chicken and...',
    'Actually— no, wait...',
  ])('does not prematurely commit unfinished case %s', (transcript) => {
    const state = speakingThenSilent(transcript);
    expect(actionType(state, 1_599, transcript).type).toBe('WAIT');
  });

  it('records a 900ms mid-turn pause and adapts the neutral threshold', () => {
    let state = speakingThenSilent('I think we should');
    const resumed = observe(state, 'SPEECH_STARTED', 1_000, 'I think we should maybe change it');
    state = resumed.state;
    expect(resumed.actions[0]).toEqual({ type: 'RESUME_SPEAKING', pauseMs: 900 });
    state = observe(state, 'SILENCE_STARTED', 1_100, 'Maybe change it tomorrow').state;
    const decision = actionType(state, 2_249, 'Maybe change it tomorrow');
    expect(decision).toMatchObject({ type: 'WAIT' });
    expect(state.pauseProfile.recentIntraTurnPausesMs).toEqual([900]);
  });

  it('ignores ambient noise and cough spikes that the detector rejects', () => {
    let state = createTurnManagerState();
    state = observe(state, 'NO_ACTIVITY', 0, '').state;
    state = observe(state, 'NO_ACTIVITY', 100, '').state;
    expect(state.phase).toBe('ARMED');
  });

  it('reopens a mistaken commit before assistant audio starts', () => {
    let state = speakingThenSilent('I think we should.');
    state = observe(state, 'SILENCE_CONTINUES', 580, 'I think we should.').state;
    state = markTurnCommitted(state);
    const reopened = observeTurn(state, {
      audioActivity: 'SPEECH_STARTED',
      timestampMs: 650,
      partialTranscript: 'actually wait until tomorrow',
      assistantAudioStarted: false,
    });
    expect(reopened.actions[0].type).toBe('REOPEN_COMMITTED_TURN');
    expect(reopened.state.phase).toBe('USER_SPEAKING');
  });

  it('reopens while the first manual Scribe commit is still finalizing', () => {
    let state = speakingThenSilent('I think we should...');
    state = observe(state, 'SILENCE_CONTINUES', 1_600, 'I think we should...').state;
    expect(state.phase).toBe('COMMITTING');
    const reopened = observeTurn(state, {
      audioActivity: 'SPEECH_STARTED',
      timestampMs: 1_650,
      assistantAudioStarted: false,
    });
    expect(reopened.actions).toEqual([{ type: 'REOPEN_COMMITTING_TURN' }]);
    expect(reopened.state.phase).toBe('USER_SPEAKING');
  });

  it('does not reopen after assistant audio has meaningfully begun', () => {
    const state = markTurnCommitted(speakingThenSilent('Done.'));
    const decision = observeTurn(state, {
      audioActivity: 'SPEECH_STARTED',
      timestampMs: 700,
      assistantAudioStarted: true,
    });
    expect(decision.actions[0].type).toBe('WAIT');
  });

  it('hard-commits an unfinished or changing partial instead of hanging', () => {
    let state = speakingThenSilent('I wanted to...');
    state = observe(state, 'SILENCE_CONTINUES', 2_500, 'I wanted to ask...').state;
    const action = actionType(state, 2_900, 'I wanted to ask...');
    expect(action).toMatchObject({ type: 'COMMIT_TURN', reason: 'hard_max' });
  });

  it('gracefully commits a short utterance with no partial transcript', () => {
    const state = speakingThenSilent('');
    expect(actionType(state, 1_200, '').type).toBe('COMMIT_TURN');
  });

  it('waits while a partial is still changing during silence', () => {
    let state = speakingThenSilent('What is two');
    state = observe(state, 'SILENCE_CONTINUES', 500, 'What is two plus').state;
    state = observe(state, 'SILENCE_CONTINUES', 650, 'What is two plus two?').state;
    expect(actionType(state, 800, 'What is two plus two?').type).toBe('WAIT');
    expect(actionType(state, 900, 'What is two plus two?').type).toBe('COMMIT_TURN');
  });

  it('preserves session pause learning when arming the next turn', () => {
    let state = speakingThenSilent('Maybe');
    state = observe(state, 'SPEECH_STARTED', 1_000, 'Maybe later').state;
    expect(armForNextTurn(state).pauseProfile.recentIntraTurnPausesMs).toEqual([900]);
  });
});
