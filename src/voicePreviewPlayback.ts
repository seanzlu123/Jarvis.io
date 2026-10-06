export type PreviewState = 'idle' | 'loading' | 'playing' | 'error';

// A narrow adapter lets us test cancellation without loading native audio.
export type PreviewPlayer = {
  play: () => void;
  pause: () => void;
  remove: () => void;
  removeAllListeners: (event: 'playbackStatusUpdate') => void;
  addListener: (
    event: 'playbackStatusUpdate',
    listener: (status: {
      playing: boolean;
      didJustFinish: boolean;
      error?: unknown;
    }) => void,
  ) => unknown;
};

export function createVoicePreviewPlayback(
  createPlayer: (source: number) => PreviewPlayer,
  onState: (state: PreviewState) => void,
) {
  let generation = 0;
  let current: PreviewPlayer | null = null;
  let watchdog: ReturnType<typeof setTimeout> | undefined;

  function dispose() {
    // Invalidate before disposal, including synchronous pause callbacks.
    generation += 1;
    clearTimeout(watchdog);
    const oldPlayer = current;
    current = null;
    if (!oldPlayer) return;
    // Attempt every cleanup operation even if one fails.
    for (const cleanup of [
      () => oldPlayer.removeAllListeners('playbackStatusUpdate'),
      () => oldPlayer.pause(),
      () => oldPlayer.remove(),
    ]) {
      try {
        cleanup();
      } catch {
        /* Best effort resource cleanup. */
      }
    }
  }

  return {
    play(source: number) {
      dispose();
      const playbackId = generation;
      onState('loading');
      try {
        const player = createPlayer(source);
        current = player;
        player.addListener('playbackStatusUpdate', (status) => {
          if (generation !== playbackId) return;
          if (status.error) {
            dispose();
            onState('error');
          } else if (status.didJustFinish) {
            dispose();
            onState('idle');
          } else if (status.playing) {
            clearTimeout(watchdog);
            onState('playing');
          }
        });
        watchdog = setTimeout(() => {
          if (generation !== playbackId) return;
          dispose();
          onState('error');
        }, 10_000);
        player.play();
      } catch {
        dispose();
        onState('error');
      }
    },
    stop() {
      dispose();
      onState('idle');
    },
    // Unmount cleanup must not set React state.
    dispose,
  };
}
