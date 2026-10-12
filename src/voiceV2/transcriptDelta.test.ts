import { describe, expect, it } from 'vitest';
import { classifyTranscriptDelta } from './transcriptDelta';

describe('transcript delta classifier', () => {
  it('distinguishes a correction from append growth', () => {
    expect(classifyTranscriptDelta('Elon Mosque', 'Elon Musk')).toBe('REVISION');
    expect(classifyTranscriptDelta('What is two', 'What is two plus two?')).toBe(
      'SMALL_EXTENSION',
    );
  });

  it('classifies cumulative counting growth as a large extension', () => {
    expect(
      classifyTranscriptDelta(
        'check check check 1 2 3 4 5 6 7 8 9 10',
        'check check check 1 2 3 4 5 6 7 8 9 10 11 12 13 20 50 100',
      ),
    ).toBe('LARGE_EXTENSION');
  });

  it('reports identical normalized text as unchanged', () => {
    expect(classifyTranscriptDelta('hello   world', 'hello world')).toBe('NO_CHANGE');
  });
});
