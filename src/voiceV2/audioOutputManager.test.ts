import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('expo-audio', () => ({ createAudioPlayer: vi.fn() }));
import { AudioOutputManager } from './audioOutputManager';

function fakePlayer() {
  type FakeStatus = {
    playing: boolean;
    didJustFinish: boolean;
    error?: string | null;
    isBuffering?: boolean;
    isLoaded?: boolean;
  };
  let listener: ((status: FakeStatus) => void) | undefined;
  return {
    addListener: vi.fn((_event, callback) => {
      listener = callback;
      return { remove: vi.fn() };
    }),
    pause: vi.fn(),
    play: vi.fn(),
    remove: vi.fn(),
    removeAllListeners: vi.fn(),
    emit(status: FakeStatus) {
      listener?.(status);
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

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
    expect(onError).toHaveBeenCalledWith(
      'Jarvis could not play a Voice V2 audio segment.',
      'playback_status_error',
    );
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

  it('times out when play is called but no status callback arrives', () => {
    vi.useFakeTimers();
    const player = fakePlayer();
    const cleanup = vi.fn();
    const onError = vi.fn();
    const manager = new AudioOutputManager(
      { onPlaybackStarted: vi.fn(), onTurnPlaybackComplete: vi.fn(), onError },
      () => player,
      1_000,
      false,
    );
    manager.beginTurn(1, 1);
    manager.enqueue({ turnId: 1, generationId: 1, segmentId: 1, uri: 'one', cleanup });
    vi.advanceTimersByTime(1_000);
    expect(player.play).toHaveBeenCalledOnce();
    expect(player.pause).toHaveBeenCalledOnce();
    expect(player.remove).toHaveBeenCalledOnce();
    expect(cleanup).toHaveBeenCalledOnce();
    expect(onError).toHaveBeenCalledWith(
      'Jarvis could not start Voice V2 audio playback.',
      'playback_start_timeout',
    );
  });

  it('times out when playback buffers forever', () => {
    vi.useFakeTimers();
    const player = fakePlayer();
    const onError = vi.fn();
    const manager = new AudioOutputManager(
      { onPlaybackStarted: vi.fn(), onTurnPlaybackComplete: vi.fn(), onError },
      () => player,
      1_000,
      false,
    );
    manager.beginTurn(1, 1);
    manager.enqueue({ turnId: 1, generationId: 1, segmentId: 1, uri: 'one' });
    player.emit({ playing: false, isBuffering: true, didJustFinish: false });
    vi.advanceTimersByTime(1_000);
    expect(onError).toHaveBeenCalledWith(
      'Jarvis could not start Voice V2 audio playback.',
      'playback_start_timeout',
    );
  });

  it('ignores a playback callback that arrives after cancellation', () => {
    vi.useFakeTimers();
    const player = fakePlayer();
    const started = vi.fn();
    const onError = vi.fn();
    const manager = new AudioOutputManager(
      { onPlaybackStarted: started, onTurnPlaybackComplete: vi.fn(), onError },
      () => player,
      1_000,
      false,
    );
    manager.beginTurn(1, 1);
    manager.enqueue({ turnId: 1, generationId: 1, segmentId: 1, uri: 'one' });
    manager.cancel('stop');
    player.emit({ playing: true, isBuffering: false, didJustFinish: false });
    vi.advanceTimersByTime(1_000);
    expect(started).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  it('clears the timeout when playback starts successfully', () => {
    vi.useFakeTimers();
    const player = fakePlayer();
    const started = vi.fn();
    const onError = vi.fn();
    const manager = new AudioOutputManager(
      { onPlaybackStarted: started, onTurnPlaybackComplete: vi.fn(), onError },
      () => player,
      1_000,
      false,
    );
    manager.beginTurn(1, 1);
    manager.enqueue({ turnId: 1, generationId: 1, segmentId: 1, uri: 'one' });
    player.emit({ playing: true, isBuffering: false, isLoaded: true, didJustFinish: false });
    vi.advanceTimersByTime(2_000);
    expect(started).toHaveBeenCalledWith(1, 1);
    expect(onError).not.toHaveBeenCalled();
  });
});
