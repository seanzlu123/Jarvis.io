import { File, Paths } from 'expo-file-system';

type WritableAudioFile = Pick<File, 'delete' | 'uri' | 'write'>;
type AudioFileFactory = (name: string) => WritableAudioFile;

export type PreparedAudioSegment = {
  uri: string;
  cleanup: () => void;
};

export function saveWebSocketAudioSegment(
  input: {
    turnId: number;
    generationId: number;
    segmentId: number;
    audioBase64: string;
    audioByteLength: number;
  },
  createFile: AudioFileFactory = (name) => new File(Paths.cache, name),
): PreparedAudioSegment {
  if (!input.audioBase64 || input.audioByteLength <= 0) {
    throw new Error('Voice V2 returned an empty audio segment.');
  }
  const file = createFile(
    `jarvis-v2-${input.turnId}-${input.generationId}-${input.segmentId}-${Date.now()}.mp3`,
  );
  file.write(input.audioBase64, { encoding: 'base64' });
  return {
    uri: file.uri,
    cleanup: () => {
      try {
        file.delete();
      } catch {
        // The OS may already have reclaimed the cache file.
      }
    },
  };
}
