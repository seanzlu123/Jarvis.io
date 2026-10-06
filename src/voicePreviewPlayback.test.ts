import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createVoicePreviewPlayback,
  type PreviewPlayer,
} from './voicePreviewPlayback';

function harness() {
  const players: (PreviewPlayer & {
    emit: (status: {
      playing: boolean;
      didJustFinish: boolean;
      error?: unknown;
    }) => void;
  })[] = [];
  const onState = vi.fn();
  const create = vi.fn(() => {
    let listener: Parameters<PreviewPlayer['addListener']>[1] = () => {};
    const player = {
      play: vi.fn(),
      pause: vi.fn(),
      remove: vi.fn(),
      removeAllListeners: vi.fn(),
      addListener: vi.fn((_event, callback) => {
        listener = callback;
      }),
      emit: (status: Parameters<typeof listener>[0]) => listener(status),
    } satisfies PreviewPlayer & { emit: unknown };
    players.push(player);
    return player;
  });
  return {
    players,
    onState,
    create,
    playback: createVoicePreviewPlayback(create, onState),
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('local preview playback', () => {
  it('stops the first clip before starting the next and ignores its late completion', () => {
    const h = harness();
    h.playback.play(1);
    h.players[0].emit({ playing: true, didJustFinish: false });
    h.playback.play(2);
    expect(h.players[0].pause).toHaveBeenCalledOnce();
    expect(h.players[0].remove).toHaveBeenCalledOnce();
    expect(
      vi.mocked(h.players[0].remove).mock.invocationCallOrder[0],
    ).toBeLessThan(vi.mocked(h.players[1].play).mock.invocationCallOrder[0]);
    h.players[0].emit({ playing: false, didJustFinish: true });
    expect(h.onState).toHaveBeenLastCalledWith('loading');
    h.players[1].emit({ playing: true, didJustFinish: false });
    expect(h.onState).toHaveBeenLastCalledWith('playing');
    h.playback.dispose();
  });

  it('releases completed playback and lets the same clip replay', () => {
    const h = harness();
    h.playback.play(1);
    h.players[0].emit({ playing: false, didJustFinish: true });
    expect(h.players[0].remove).toHaveBeenCalledOnce();
    expect(h.onState).toHaveBeenLastCalledWith('idle');
    h.playback.play(1);
    expect(h.players).toHaveLength(2);
    h.playback.dispose();
  });

  it('cleans up on page exit without further state updates', () => {
    const h = harness();
    h.playback.play(1);
    h.onState.mockClear();
    h.playback.dispose();
    h.players[0].emit({ playing: true, didJustFinish: false });
    expect(h.onState).not.toHaveBeenCalled();
    expect(h.players[0].remove).toHaveBeenCalledOnce();
  });

  it('reports stalled or autoplay-blocked playback rather than loading forever', () => {
    vi.useFakeTimers();
    const h = harness();
    h.playback.play(1);
    vi.advanceTimersByTime(10_000);
    expect(h.onState).toHaveBeenLastCalledWith('error');
    expect(h.players[0].remove).toHaveBeenCalledOnce();
  });

  it('attempts player release even when pause fails', () => {
    const h = harness();
    h.playback.play(1);
    vi.mocked(h.players[0].pause).mockImplementation(() => {
      throw new Error('pause failed');
    });
    h.playback.stop();
    expect(h.players[0].remove).toHaveBeenCalledOnce();
    expect(h.onState).toHaveBeenLastCalledWith('idle');
  });

  it('surfaces an audio error and permits retry', () => {
    const h = harness();
    h.playback.play(1);
    h.players[0].emit({
      playing: false,
      didJustFinish: false,
      error: 'bad asset',
    });
    expect(h.onState).toHaveBeenLastCalledWith('error');
    h.playback.play(1);
    expect(h.players[1].play).toHaveBeenCalledOnce();
    h.playback.dispose();
  });
});
