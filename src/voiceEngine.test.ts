import { describe, expect, it } from 'vitest';
import { resolveVoiceEngine } from './voiceEngine';

describe('resolveVoiceEngine', () => {
  it('keeps V1 as the safe default', () => {
    expect(resolveVoiceEngine(undefined)).toBe('v1');
    expect(resolveVoiceEngine('unexpected')).toBe('v1');
  });

  it('enables V2 only explicitly', () => {
    expect(resolveVoiceEngine(' V2 ')).toBe('v2');
  });
});
