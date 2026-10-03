export type FinalizedRecording = {
  requestId: number;
  uri: string;
};

export type RecordingFinalizationResult =
  | { status: 'ready'; recording: FinalizedRecording }
  | { status: 'stale' }
  | { status: 'missing' }
  | { status: 'invalid' };

type FinalizeRecordingResourceOptions = {
  requestId: number;
  stopRecording: () => Promise<string | null>;
  verifyRecording: (uri: string) => Promise<boolean>;
  isCurrent: (requestId: number) => boolean;
  discardRecording: (uri: string) => void;
};

// This is the lifecycle boundary between an active recorder and Processing.
// Only a current, finalized, verified resource can become UTTERANCE_CAPTURED.
export async function finalizeRecordingResource({
  requestId,
  stopRecording,
  verifyRecording,
  isCurrent,
  discardRecording,
}: FinalizeRecordingResourceOptions): Promise<RecordingFinalizationResult> {
  const uri = await stopRecording();

  if (!isCurrent(requestId)) {
    if (uri) {
      discardRecording(uri);
    }
    return { status: 'stale' };
  }

  if (!uri) {
    return { status: 'missing' };
  }

  const isValid = await verifyRecording(uri);

  if (!isCurrent(requestId)) {
    discardRecording(uri);
    return { status: 'stale' };
  }

  if (!isValid) {
    discardRecording(uri);
    return { status: 'invalid' };
  }

  return {
    status: 'ready',
    recording: { requestId, uri },
  };
}
