import { describe, expect, it, vi } from 'vitest';

vi.mock('expo-audio', () => ({
  requestRecordingPermissionsAsync: vi.fn(),
  setAudioModeAsync: vi.fn(),
  useAudioStream: vi.fn(),
}));
vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }));

import {
  preparePersistentDuplexPlayback,
  persistentDuplexAudioMode,
  startPersistentDuplexStream,
} from './useRealtimeMicrophone';

describe('persistent Voice V2 audio session', () => {
  it('restores duplex speaker mode after Expo AudioStream starts', async () => {
    const order: string[] = [];
    const setMode = vi.fn(async (mode) => {
      order.push(`mode:${mode.allowsRecording}:${mode.shouldRouteThroughEarpiece}`);
    });
    const stream = {
      start: vi.fn(async () => {
        order.push('stream:start');
      }),
    };

    await startPersistentDuplexStream(stream, setMode);

    expect(order).toEqual([
      'mode:true:false',
      'stream:start',
      'mode:true:false',
    ]);
    expect(setMode).toHaveBeenNthCalledWith(1, persistentDuplexAudioMode);
    expect(setMode).toHaveBeenNthCalledWith(2, persistentDuplexAudioMode);
  });

  it('reapplies the supported duplex speaker mode before playback', async () => {
    const setMode = vi.fn(async () => {});

    await preparePersistentDuplexPlayback(setMode);

    expect(setMode).toHaveBeenCalledOnce();
    expect(setMode).toHaveBeenCalledWith({
      allowsRecording: true,
      playsInSilentMode: true,
      interruptionMode: 'doNotMix',
      shouldRouteThroughEarpiece: false,
    });
  });
});
