import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TURN_MANAGER_CONFIG,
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
    const config = {
      ...DEFAULT_TURN_MANAGER_CONFIG,
      transcriptRevisionGraceMs: 10_000,
    };
    state = observeTurn(
      state,
      {
        audioActivity: 'SILENCE_CONTINUES',
        timestampMs: 2_500,
        partialTranscript: 'I wanted to ask...',
      },
      config,
    ).state;
    const action = observeTurn(
      state,
      {
        audioActivity: 'SILENCE_CONTINUES',
        timestampMs: 2_900,
        partialTranscript: 'I wanted to ask something...',
      },
      config,
    ).actions[0];
    expect(action).toMatchObject({ type: 'COMMIT_TURN', reason: 'hard_max' });
  });

  it('lets confirmed audio silence outrank continuous counting growth', () => {
    const spoken = 'check check check 1 2 3 4 5 6 7 8 9 10';
    let state = speakingThenSilent(spoken);
    const growth = ['11', '12', '13', '20', '50', '100'];
    let decision = observe(state, 'SILENCE_CONTINUES', 300, `${spoken} ${growth[0]}`);
    state = decision.state;
    for (let index = 1; index < growth.length; index += 1) {
      decision = observe(
        state,
        'SILENCE_CONTINUES',
        300 + index * 100,
        `${spoken} ${growth.slice(0, index + 1).join(' ')}`,
      );
      state = decision.state;
    }
    expect(state.suspiciousSilenceRevisionCount).toBeGreaterThan(0);
    const bounded = observe(state, 'SILENCE_CONTINUES', 1_000, `${spoken} 11 12 13 20 50 100 212`);
    expect(bounded.actions[0]).toMatchObject({ type: 'COMMIT_TURN' });
  });

  it('hard max commits even when a partial changes every 200ms', () => {
    let state = speakingThenSilent('I wanted to...');
    const config = {
      ...DEFAULT_TURN_MANAGER_CONFIG,
      transcriptRevisionGraceMs: 10_000,
    };
    for (let timestampMs = 300; timestampMs < 2_900; timestampMs += 200) {
      const observed = observeTurn(
        state,
        {
          audioActivity: 'SILENCE_CONTINUES',
          timestampMs,
          partialTranscript: `I wanted to ${timestampMs}`,
        },
        config,
      );
      expect(observed.actions[0].type).toBe('WAIT');
      state = observed.state;
    }
    const hardMax = observeTurn(
      state,
      {
        audioActivity: 'SILENCE_CONTINUES',
        timestampMs: 2_900,
        partialTranscript: 'I wanted to 2900',
      },
      config,
    );
    expect(hardMax.actions[0]).toMatchObject({
      type: 'COMMIT_TURN',
      reason: 'hard_max',
    });
  });

  it('preserves filler and stutter pauses before eventually committing the question', () => {
    let state = speakingThenSilent('Jarvis, uh... I... I was wondering...');
    let result = observe(state, 'SILENCE_CONTINUES', 900, 'Jarvis, uh... I... I was wondering...');
    expect(result.actions[0].type).toBe('WAIT');
    result = observe(result.state, 'SPEECH_STARTED', 1_000, "what's two plus two?");
    expect(result.actions[0].type).toBe('RESUME_SPEAKING');
    state = observe(result.state, 'SILENCE_STARTED', 1_100, "what's two plus two?").state;
    expect(actionType(state, 1_580, "what's two plus two?").type).toBe('COMMIT_TURN');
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
