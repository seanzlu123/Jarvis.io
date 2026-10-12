import { describe, expect, it } from 'vitest';
import { SpeechPhraseChunker } from './speechChunker';

describe('SpeechPhraseChunker', () => {
  it('emits a useful first phrase while later deltas continue', () => {
    const chunker = new SpeechPhraseChunker({
      firstChunkMinChars: 12,
      laterChunkMinChars: 20,
      hardMaxChars: 60,
    });
    expect(chunker.push('Here is the answer. More is')).toEqual(['Here is the answer.']);
    expect(chunker.push(' coming soon!')).toEqual(['More is coming soon!']);
    expect(chunker.flush()).toEqual([]);
  });

  it('does not split decimal numbers, initials, or common abbreviations', () => {
    const chunker = new SpeechPhraseChunker({
      firstChunkMinChars: 5,
      laterChunkMinChars: 5,
      hardMaxChars: 100,
    });
    expect(chunker.push('Dr. Robert Downey Jr. has $4.2 million. Next point.')).toEqual([
      'Dr. Robert Downey Jr. has $4.2 million.',
      'Next point.',
    ]);
  });

  it('never emits token-at-a-time chunks', () => {
    const chunker = new SpeechPhraseChunker();
    for (const token of ['Robert ', 'Downey ', 'Jr.']) {
      expect(chunker.push(token)).toEqual([]);
    }
    expect(chunker.flush()).toEqual(['Robert Downey Jr.']);
  });
});
