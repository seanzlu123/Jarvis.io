import { createAudioPlayer } from 'expo-audio';
import type { PreviewPlayer } from './voicePreviewPlayback';

export function createVoicePreviewPlayer(source: number): PreviewPlayer {
  return createAudioPlayer(source);
}
