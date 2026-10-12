import { describe, expect, it, vi } from 'vitest';

vi.mock('expo-file-system', () => ({ File: vi.fn(), Paths: { cache: 'cache' } }));

import { saveWebSocketAudioSegment } from './audioSegmentTransport';

describe('Voice V2 WebSocket audio transport', () => {
  it('writes base64 MP3 data to a local cache file and cleans it up', () => {
    const file = {
      uri: 'file:///cache/segment.mp3',
      write: vi.fn(),
      delete: vi.fn(),
    };
    const createFile = vi.fn(() => file);

    const segment = saveWebSocketAudioSegment(
      {
        turnId: 2,
        generationId: 3,
        segmentId: 4,
        audioBase64: 'SUQzLXRlc3Q=',
        audioByteLength: 8,
      },
      createFile,
    );

    expect(createFile).toHaveBeenCalledWith(expect.stringMatching(/^jarvis-v2-2-3-4-\d+\.mp3$/));
    expect(file.write).toHaveBeenCalledWith('SUQzLXRlc3Q=', { encoding: 'base64' });
    expect(segment.uri).toBe('file:///cache/segment.mp3');
    segment.cleanup();
    expect(file.delete).toHaveBeenCalledOnce();
  });

  it('rejects empty audio before creating a cache file', () => {
    const createFile = vi.fn();
    expect(() =>
      saveWebSocketAudioSegment(
        {
          turnId: 1,
          generationId: 1,
          segmentId: 1,
          audioBase64: '',
          audioByteLength: 0,
        },
        createFile,
      ),
    ).toThrow('empty audio segment');
    expect(createFile).not.toHaveBeenCalled();
  });
});
