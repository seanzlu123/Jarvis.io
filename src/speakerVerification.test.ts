import { describe, expect, it } from 'vitest';

import {
  isVerifiedSpeaker,
  type SpeakerVerificationResult,
} from './speakerVerification';

describe('isVerifiedSpeaker', () => {
  it.each<SpeakerVerificationResult>([
    { status: 'rejected' },
    { status: 'insufficient_audio' },
  ])('does not confirm barge-in for $status', (result) => {
    expect(isVerifiedSpeaker(result)).toBe(false);
  });

  it('accepts only an explicit verified result', () => {
    expect(isVerifiedSpeaker({ status: 'verified' })).toBe(true);
  });
});
