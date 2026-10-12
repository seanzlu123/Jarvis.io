import { describe, expect, it, vi } from 'vitest';
vi.mock('expo-audio', () => ({ createAudioPlayer: vi.fn() }));
import { AudioOutputManager } from './audioOutputManager';

function fakePlayer() {
  let listener: ((status: { playing: boolean; didJustFinish: boolean; error?: string | null }) => void) | undefined;
  return {
    addListener: vi.fn((_event, callback) => {
      listener = callback;
      return { remove: vi.fn() };
    }),
    pause: vi.fn(),
    play: vi.fn(),
    remove: vi.fn(),
    removeAllListeners: vi.fn(),
    emit(status: { playing: boolean; didJustFinish: boolean; error?: string | null }) {
      listener?.(status);
    },
  };
}

describe('AudioOutputManager', () => {
  it('queues completed phrase segments and completes after server done', () => {
    const first = fakePlayer();
    const second = fakePlayer();
    const factory = vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(second);
    const started = vi.fn();
    const completed = vi.fn();
    const manager = new AudioOutputManager(
      { onPlaybackStarted: started, onTurnPlaybackComplete: completed, onError: vi.fn() },
      factory,
    );
    manager.beginTurn(1, 1);
    manager.enqueue({ turnId: 1, generationId: 1, segmentId: 1, uri: 'one' });
    manager.enqueue({ turnId: 1, generationId: 1, segmentId: 2, uri: 'two' });
    manager.markServerDone(1, 1);
    first.emit({ playing: true, didJustFinish: false });
    first.emit({ playing: false, didJustFinish: true });
    second.emit({ playing: false, didJustFinish: true });
    expect(started).toHaveBeenCalledOnce();
    expect(completed).toHaveBeenCalledWith(1, 1);
  });

  it('disposes current output and ignores stale segments after cancellation', () => {
    const player = fakePlayer();
    const manager = new AudioOutputManager(
      { onPlaybackStarted: vi.fn(), onTurnPlaybackComplete: vi.fn(), onError: vi.fn() },
      () => player,
    );
    manager.beginTurn(1, 1);
    manager.enqueue({ turnId: 1, generationId: 1, segmentId: 1, uri: 'one' });
    manager.beginTurn(2, 2);
    expect(player.pause).toHaveBeenCalledOnce();
    expect(player.remove).toHaveBeenCalledOnce();
    expect(manager.enqueue({ turnId: 1, generationId: 1, segmentId: 2, uri: 'stale' })).toBe(false);
  });

  it('cleans up and reports native playback errors', () => {
    const player = fakePlayer();
    const onError = vi.fn();
    const manager = new AudioOutputManager(
      { onPlaybackStarted: vi.fn(), onTurnPlaybackComplete: vi.fn(), onError },
      () => player,
    );
    manager.beginTurn(1, 1);
    manager.enqueue({ turnId: 1, generationId: 1, segmentId: 1, uri: 'one' });
    player.emit({ playing: false, didJustFinish: false, error: 'decode failed' });
    expect(player.remove).toHaveBeenCalledOnce();
    expect(onError).toHaveBeenCalledWith('Jarvis could not play a Voice V2 audio segment.');
  });

  it('disposes a player whose native play call throws', () => {
    const player = fakePlayer();
    player.play.mockImplementation(() => {
      throw new Error('native start failed');
    });
    const onError = vi.fn();
    const manager = new AudioOutputManager(
      { onPlaybackStarted: vi.fn(), onTurnPlaybackComplete: vi.fn(), onError },
      () => player,
    );
    manager.beginTurn(1, 1);
    manager.enqueue({ turnId: 1, generationId: 1, segmentId: 1, uri: 'one' });
    expect(player.remove).toHaveBeenCalledOnce();
    expect(onError).toHaveBeenCalledOnce();
  });
});
