import { describe, expect, it } from 'vitest';
import { deterministicCompletionScorer as scorer } from './completionScorer';

describe('deterministic completion scorer', () => {
  it.each([
    "What's Robert Downey Jr's...",
    'I was thinking that...',
    'because...',
    'and...',
    'can you...',
    'What if we...',
    'uh...',
    'I... I...',
    'I want chicken and',
  ])('marks %s as likely incomplete', (text) => {
    expect(scorer.score(text)).toBe('LIKELY_INCOMPLETE');
  });

  it.each([
    "What's Robert Downey Jr's net worth?",
    "What's two plus two?",
    'Set a timer for ten minutes.',
    "That's all.",
  ])('marks %s as complete', (text) => {
    expect(scorer.score(text)).toBe('COMPLETE');
  });

  it('leaves an ordinary unfinished fragment neutral', () => {
    expect(scorer.score('The weather tomorrow')).toBe('NEUTRAL');
  });
});
