import { useCallback, useEffect, useRef, useState } from 'react';
import {
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  useAudioStream,
  type AudioStreamBuffer,
} from 'expo-audio';
import { Platform } from 'react-native';

export type RealtimePcmFormat = {
  sampleRate: number;
  channels: number;
  encoding: 'int16';
};

type DuplexStream = {
  start: () => Promise<void>;
};

type AudioModeSetter = typeof setAudioModeAsync;

export const persistentDuplexAudioMode = {
  allowsRecording: true,
  playsInSilentMode: true,
  interruptionMode: 'doNotMix' as const,
  shouldRouteThroughEarpiece: false,
};

export async function preparePersistentDuplexPlayback(
  setMode: AudioModeSetter = setAudioModeAsync,
) {
  await setMode(persistentDuplexAudioMode);
}

export async function startPersistentDuplexStream(
  stream: DuplexStream,
  setMode: AudioModeSetter = setAudioModeAsync,
) {
  await preparePersistentDuplexPlayback(setMode);
  await stream.start();
  // Expo 57 AudioStream.start() changes iOS' shared AVAudioSession category to
  // record-only. Restore playAndRecord after the stream starts so the
  // persistent microphone and AudioPlayer can run together through speaker.
  await preparePersistentDuplexPlayback(setMode);
  if (typeof __DEV__ !== 'undefined' && __DEV__) {
    console.info('[voice-v2:audio]', {
      stage: 'duplex_audio_session_restored',
      allows_recording: true,
      route_preference: 'speaker',
    });
  }
}

export function useRealtimeMicrophone(
  onBuffer: (buffer: AudioStreamBuffer) => void,
) {
  const onBufferRef = useRef(onBuffer);
  onBufferRef.current = onBuffer;
  const [actualFormat, setActualFormat] = useState<RealtimePcmFormat | null>(null);
  const result = useAudioStream({
    sampleRate: 16_000,
    channels: 1,
    encoding: 'int16',
    onBuffer: (buffer) => {
      setActualFormat((current) =>
        current?.sampleRate === buffer.sampleRate && current.channels === buffer.channels
          ? current
          : {
              sampleRate: buffer.sampleRate,
              channels: buffer.channels,
              encoding: 'int16',
            },
      );
      onBufferRef.current(buffer);
    },
  });
  // Expo 57's web implementation intentionally returns null at runtime even
  // though the shared declaration exposes AudioStream. Keep this capability
  // check explicit instead of pretending browser PCM capture was validated.
  const stream = result.stream as typeof result.stream | null;

  const start = useCallback(async () => {
    if (Platform.OS === 'web' || !stream) {
      throw new Error('Realtime PCM capture requires the native Expo app.');
    }
    const permission = await requestRecordingPermissionsAsync();
    if (!permission.granted) {
      throw new Error('Microphone permission was denied.');
    }
    await startPersistentDuplexStream(stream);
    return {
      sampleRate: stream.sampleRate,
      channels: stream.channels,
      encoding: 'int16' as const,
    };
  }, [stream]);

  const stop = useCallback(() => {
    try {
      stream?.stop();
    } finally {
      setActualFormat(null);
    }
  }, [stream]);

  useEffect(() => stop, [stop]);

  return {
    actualFormat,
    isStreaming: result.isStreaming,
    isSupported: Platform.OS !== 'web' && stream !== null,
    start,
    stop,
  };
}
