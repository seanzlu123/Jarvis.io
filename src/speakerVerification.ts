// Stage 1 (metering/VAD) may decide that someone is probably speaking. An
// implementation of this boundary is Stage 2: it must inspect actual speech
// audio and decide whether it probably matches the enrolled Jarvis user.
export type SpeakerVerificationResult =
  | { status: 'verified' }
  | { status: 'rejected' }
  | { status: 'insufficient_audio' };

export interface SpeakerVerifier {
  verify(audioUri: string): Promise<SpeakerVerificationResult>;
}

export function isVerifiedSpeaker(
  result: SpeakerVerificationResult,
): result is { status: 'verified' } {
  return result.status === 'verified';
}

/*
Future enrollment should capture roughly 20-60 seconds of speech and run it
through a pretrained speaker-embedding model, storing one or more embeddings
for that user. Runtime verification should apply the same model to an incoming
speech window and compare embeddings with cosine similarity and a threshold.
This does not require training a neural network per user.

Stage 3, confirmed barge-in control, belongs after a `verified` result. Speaker
verification only means "probably the enrolled user"; replay resistance will
require separate anti-spoofing/liveness work before this can be treated as
strong authentication.
*/
