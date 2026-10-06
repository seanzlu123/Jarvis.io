import { Asset } from 'expo-asset';
import type { PreviewPlayer } from './voicePreviewPlayback';

// The web adapter owns play()'s promise. Rapid stop/switch actions can reject
// it with AbortError; a disposed clip must never report that as a new error.
export function createVoicePreviewPlayer(source: number): PreviewPlayer {
  const audio = new Audio(Asset.fromModule(source).uri);
  audio.preload = 'auto';
  let disposed = false;
  let listener: Parameters<PreviewPlayer['addListener']>[1] | null = null;
  const emit = (error?: unknown) => {
    if (!disposed)
      listener?.({
        playing: !audio.paused && !audio.ended,
        didJustFinish: audio.ended,
        error,
      });
  };
  audio.onplaying = () => emit();
  audio.onended = () => emit();
  audio.onerror = () =>
    emit(audio.error || new Error('Preview could not load.'));

  return {
    play: () => {
      void audio.play().catch((error) => emit(error));
    },
    pause: () => audio.pause(),
    remove: () => {
      disposed = true;
      listener = null;
      audio.onplaying = null;
      audio.onended = null;
      audio.onerror = null;
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
    },
    addListener: (_event, callback) => {
      listener = callback;
    },
    removeAllListeners: () => {
      listener = null;
    },
  };
}
