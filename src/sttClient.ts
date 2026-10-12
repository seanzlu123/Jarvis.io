import { File } from 'expo-file-system';
import { Platform } from 'react-native';
import type { LatencyTrace } from './latencyTrace';
import { API_BASE_URL } from './apiConfig';
import { authenticatedFetch } from './privateAccess';

function hasTranscript(data: unknown): data is { transcript: string } {
  return (
    typeof data === 'object' &&
    data !== null &&
    'transcript' in data &&
    typeof data.transcript === 'string' &&
    data.transcript.trim().length > 0
  );
}

export async function transcribeRecording(
  recordingUri: string,
  signal: AbortSignal,
  trace?: LatencyTrace,
): Promise<string> {
  let recording: Blob;
  let filename: string;
  let cleanup: () => void;

  if (Platform.OS === 'web') {
    // Web recordings are browser blob URLs, not Expo filesystem paths.
    const response = await fetch(recordingUri);
    if (!response.ok) {
      throw new Error('The browser recording is unavailable.');
    }

    recording = await response.blob();
    if (recording.size === 0) {
      throw new Error('The browser recording was empty.');
    }

    filename = 'jarvis-utterance.webm';
    cleanup = () => URL.revokeObjectURL(recordingUri);
  } else {
    // Native recordings live in Expo's cache as real files.
    const recordingFile = new File(recordingUri);
    if (!recordingFile.exists) {
      throw new Error('The recording file is unavailable.');
    }

    recording = recordingFile;
    filename = recordingFile.name || 'jarvis-utterance.m4a';
    cleanup = () => {
      try {
        recordingFile.delete();
      } catch {
        // Recording files live in the cache; cleanup is best effort.
      }
    };
  }

  const formData = new FormData();
  formData.append('file', recording, filename);

  try {
    trace?.stage('stt');
    trace?.mark('stt_request_started');
    const response = await authenticatedFetch(`${API_BASE_URL}/stt`, {
      method: 'POST',
      headers: trace?.headers(),
      body: formData,
      signal,
    });

    trace?.providerTiming('stt', response.headers);
    if (!response.ok) {
      trace?.fail('http_error');
      throw new Error('Speech recognition request failed.');
    }

    const data: unknown = await response.json();
    trace?.mark('stt_response_received');
    if (!hasTranscript(data)) {
      trace?.fail('invalid_response');
      throw new Error('The backend returned an invalid transcript.');
    }

    return data.transcript.trim();
  } finally {
    cleanup();
  }
}

export async function verifyRecordingResource(recordingUri: string) {
  try {
    if (Platform.OS === 'web') {
      const response = await fetch(recordingUri);
      if (!response.ok) {
        return false;
      }

      return (await response.blob()).size > 0;
    }

    const recordingFile = new File(recordingUri);
    return recordingFile.exists && recordingFile.size > 0;
  } catch {
    return false;
  }
}

export function discardRecording(recordingUri: string) {
  if (Platform.OS === 'web') {
    URL.revokeObjectURL(recordingUri);
    return;
  }

  try {
    new File(recordingUri).delete();
  } catch {
    // Recording files live in the cache; cleanup is best effort.
  }
}
