import { describe, expect, it, vi } from 'vitest';

import { finalizeRecordingResource } from './voiceRecordingLifecycle';

describe('finalizeRecordingResource', () => {
  it('stops and verifies the recording before making it ready', async () => {
    const events: string[] = [];
    const result = await finalizeRecordingResource({
      requestId: 7,
      stopRecording: async () => {
        events.push('stopped');
        return 'file:///utterance.m4a';
      },
      verifyRecording: async () => {
        events.push('verified');
        return true;
      },
      isCurrent: () => true,
      discardRecording: vi.fn(),
    });

    expect(events).toEqual(['stopped', 'verified']);
    expect(result).toEqual({
      status: 'ready',
      recording: { requestId: 7, uri: 'file:///utterance.m4a' },
    });
  });

  it('does not verify or capture a missing recording URI', async () => {
    const verifyRecording = vi.fn(async () => true);
    const result = await finalizeRecordingResource({
      requestId: 8,
      stopRecording: async () => null,
      verifyRecording,
      isCurrent: () => true,
      discardRecording: vi.fn(),
    });

    expect(result).toEqual({ status: 'missing' });
    expect(verifyRecording).not.toHaveBeenCalled();
  });

  it('discards a recording made stale while the recorder was stopping', async () => {
    const discardRecording = vi.fn();
    const verifyRecording = vi.fn(async () => true);
    const result = await finalizeRecordingResource({
      requestId: 9,
      stopRecording: async () => 'file:///stale.m4a',
      verifyRecording,
      isCurrent: () => false,
      discardRecording,
    });

    expect(result).toEqual({ status: 'stale' });
    expect(verifyRecording).not.toHaveBeenCalled();
    expect(discardRecording).toHaveBeenCalledWith('file:///stale.m4a');
  });

  it('discards a recording made stale while its resource was verified', async () => {
    const discardRecording = vi.fn();
    let currentCheck = 0;
    const result = await finalizeRecordingResource({
      requestId: 10,
      stopRecording: async () => 'file:///late.m4a',
      verifyRecording: async () => true,
      isCurrent: () => {
        currentCheck += 1;
        return currentCheck === 1;
      },
      discardRecording,
    });

    expect(result).toEqual({ status: 'stale' });
    expect(discardRecording).toHaveBeenCalledWith('file:///late.m4a');
  });

  it('discards a finalized resource that fails validation', async () => {
    const discardRecording = vi.fn();
    const result = await finalizeRecordingResource({
      requestId: 11,
      stopRecording: async () => 'file:///empty.m4a',
      verifyRecording: async () => false,
      isCurrent: () => true,
      discardRecording,
    });

    expect(result).toEqual({ status: 'invalid' });
    expect(discardRecording).toHaveBeenCalledWith('file:///empty.m4a');
  });
});
