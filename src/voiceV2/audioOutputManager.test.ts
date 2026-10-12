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
    currentTime?: number;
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

function deferred() {
  let resolve!: () => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<void>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

async function flushPlaybackPreparation() {
  await Promise.resolve();
  await Promise.resolve();
}

afterEach(() => {
  vi.useRealTimers();
});

describe('output progress deadlines',()=>{
  it('fails a stalled player after start even when playing status repeats',async()=>{
    vi.useFakeTimers();const player=fakePlayer(),error=vi.fn(),cleanup=vi.fn();
    const manager=new AudioOutputManager({onPlaybackStarted:vi.fn(),onTurnPlaybackComplete:vi.fn(),onError:error},()=>player,4000,false);
    manager.beginTurn(1,1);manager.enqueue({turnId:1,generationId:1,segmentId:1,uri:'fixture',cleanup});
    player.emit({playing:true,didJustFinish:false,currentTime:0});
    await vi.advanceTimersByTimeAsync(3000);player.emit({playing:true,didJustFinish:false,currentTime:0});
    await vi.advanceTimersByTimeAsync(2001);expect(error).toHaveBeenCalledTimes(1);expect(player.remove).toHaveBeenCalledOnce();expect(cleanup).toHaveBeenCalledOnce();
  });
  it('bounds a preparation that never resolves and ignores its late completion',async()=>{
    vi.useFakeTimers();const gate=deferred(),error=vi.fn(),factory=vi.fn(()=>fakePlayer());
    const manager=new AudioOutputManager({beforePlayback:()=>gate.promise,onPlaybackStarted:vi.fn(),onTurnPlaybackComplete:vi.fn(),onError:error},factory,4000,false);
    manager.beginTurn(1,1);manager.enqueue({turnId:1,generationId:1,segmentId:1,uri:'fixture'});
    await vi.advanceTimersByTimeAsync(5001);expect(error).toHaveBeenCalledOnce();expect(factory).not.toHaveBeenCalled();
    gate.resolve();await flushPlaybackPreparation();expect(factory).not.toHaveBeenCalled();
  });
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

  it('prepares and disposes playback cleanly across three consecutive turns', async () => {
    vi.useFakeTimers();
    const players = [fakePlayer(), fakePlayer(), fakePlayer()];
    const cleanups = [vi.fn(), vi.fn(), vi.fn()];
    const factory = vi
      .fn()
      .mockReturnValueOnce(players[0])
      .mockReturnValueOnce(players[1])
      .mockReturnValueOnce(players[2]);
    const beforePlayback = vi.fn(async () => {});
    const started = vi.fn();
    const completed = vi.fn();
    const onError = vi.fn();
    const manager = new AudioOutputManager(
      {
        beforePlayback,
        onPlaybackStarted: started,
        onTurnPlaybackComplete: completed,
        onError,
      },
      factory,
      1_000,
      false,
    );

    for (let turn = 1; turn <= 3; turn += 1) {
      manager.beginTurn(turn, turn);
      manager.enqueue({
        turnId: turn,
        generationId: turn,
        segmentId: 1,
        uri: `turn-${turn}`,
        cleanup: cleanups[turn - 1],
      });
      await flushPlaybackPreparation();
      expect(players[turn - 1].play).toHaveBeenCalledOnce();
      players[turn - 1].emit({
        playing: true,
        isLoaded: true,
        didJustFinish: false,
      });
      manager.markServerDone(turn, turn);
      players[turn - 1].emit({ playing: false, didJustFinish: true });
    }

    vi.advanceTimersByTime(2_000);
    expect(beforePlayback).toHaveBeenCalledTimes(3);
    expect(factory).toHaveBeenCalledTimes(3);
    expect(started).toHaveBeenCalledTimes(3);
    expect(completed.mock.calls).toEqual([
      [1, 1],
      [2, 2],
      [3, 3],
    ]);
    for (const player of players) expect(player.remove).toHaveBeenCalledOnce();
    for (const cleanup of cleanups) expect(cleanup).toHaveBeenCalledOnce();
    expect(onError).not.toHaveBeenCalled();
  });

  it('serializes preparation before each phrase segment in one turn', async () => {
    const first = fakePlayer();
    const second = fakePlayer();
    const factory = vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(second);
    const beforePlayback = vi.fn(async () => {});
    const manager = new AudioOutputManager(
      {
        beforePlayback,
        onPlaybackStarted: vi.fn(),
        onTurnPlaybackComplete: vi.fn(),
        onError: vi.fn(),
      },
      factory,
    );
    manager.beginTurn(1, 1);
    manager.enqueue({ turnId: 1, generationId: 1, segmentId: 1, uri: 'one' });
    manager.enqueue({ turnId: 1, generationId: 1, segmentId: 2, uri: 'two' });

    await flushPlaybackPreparation();
    expect(beforePlayback).toHaveBeenCalledOnce();
    expect(factory).toHaveBeenCalledOnce();
    first.emit({ playing: false, didJustFinish: true });
    await flushPlaybackPreparation();

    expect(beforePlayback).toHaveBeenCalledTimes(2);
    expect(beforePlayback).toHaveBeenNthCalledWith(1, {
      turnId: 1,
      generationId: 1,
      segmentId: 1,
      queueLength: 0,
    });
    expect(beforePlayback).toHaveBeenNthCalledWith(2, {
      turnId: 1,
      generationId: 1,
      segmentId: 2,
      queueLength: 0,
    });
    expect(factory).toHaveBeenNthCalledWith(1, 'one');
    expect(factory).toHaveBeenNthCalledWith(2, 'two');
    expect(second.play).toHaveBeenCalledOnce();
  });

  it('does not construct a player when Stop wins an in-flight preparation', async () => {
    const preparation = deferred();
    const cleanup = vi.fn();
    const factory = vi.fn(() => fakePlayer());
    const onError = vi.fn();
    const manager = new AudioOutputManager(
      {
        beforePlayback: () => preparation.promise,
        onPlaybackStarted: vi.fn(),
        onTurnPlaybackComplete: vi.fn(),
        onError,
      },
      factory,
    );
    manager.beginTurn(1, 1);
    manager.enqueue({
      turnId: 1,
      generationId: 1,
      segmentId: 1,
      uri: 'one',
      cleanup,
    });

    manager.cancel('stop');
    preparation.resolve();
    await flushPlaybackPreparation();

    expect(factory).not.toHaveBeenCalled();
    expect(cleanup).toHaveBeenCalledOnce();
    expect(onError).not.toHaveBeenCalled();
  });

  it('lets a new turn play while an obsolete preparation resolves later', async () => {
    const obsoletePreparation = deferred();
    const oldCleanup = vi.fn();
    const newCleanup = vi.fn();
    const newPlayer = fakePlayer();
    const factory = vi.fn(() => newPlayer);
    const beforePlayback = vi
      .fn<() => Promise<void>>()
      .mockReturnValueOnce(obsoletePreparation.promise)
      .mockResolvedValueOnce();
    const started = vi.fn();
    const onError = vi.fn();
    const manager = new AudioOutputManager(
      {
        beforePlayback,
        onPlaybackStarted: started,
        onTurnPlaybackComplete: vi.fn(),
        onError,
      },
      factory,
    );
    manager.beginTurn(1, 1);
    manager.enqueue({
      turnId: 1,
      generationId: 1,
      segmentId: 1,
      uri: 'obsolete',
      cleanup: oldCleanup,
    });
    manager.beginTurn(2, 2);
    manager.enqueue({
      turnId: 2,
      generationId: 2,
      segmentId: 1,
      uri: 'current',
      cleanup: newCleanup,
    });
    await flushPlaybackPreparation();

    expect(factory).toHaveBeenCalledOnce();
    expect(factory).toHaveBeenCalledWith('current');
    expect(newPlayer.play).toHaveBeenCalledOnce();
    obsoletePreparation.resolve();
    await flushPlaybackPreparation();
    newPlayer.emit({ playing: true, isLoaded: true, didJustFinish: false });

    expect(factory).toHaveBeenCalledOnce();
    expect(oldCleanup).toHaveBeenCalledOnce();
    expect(newCleanup).not.toHaveBeenCalled();
    expect(started).toHaveBeenCalledWith(2, 2);
    expect(onError).not.toHaveBeenCalled();
  });

  it('ignores an old player callback after the next turn starts', async () => {
    vi.useFakeTimers();
    const first = fakePlayer();
    const second = fakePlayer();
    const firstCleanup = vi.fn();
    const secondCleanup = vi.fn();
    const factory = vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(second);
    const started = vi.fn();
    const onError = vi.fn();
    const manager = new AudioOutputManager(
      {
        beforePlayback: async () => {},
        onPlaybackStarted: started,
        onTurnPlaybackComplete: vi.fn(),
        onError,
      },
      factory,
      1_000,
      false,
    );

    manager.beginTurn(1, 1);
    manager.enqueue({
      turnId: 1,
      generationId: 1,
      segmentId: 1,
      uri: 'one',
      cleanup: firstCleanup,
    });
    await flushPlaybackPreparation();
    first.emit({ playing: true, isLoaded: true, didJustFinish: false });
    first.emit({ playing: false, didJustFinish: true });
    manager.beginTurn(2, 2);
    manager.enqueue({
      turnId: 2,
      generationId: 2,
      segmentId: 1,
      uri: 'two',
      cleanup: secondCleanup,
    });
    await flushPlaybackPreparation();

    first.emit({ playing: false, didJustFinish: true });
    vi.advanceTimersByTime(500);
    second.emit({ playing: true, isLoaded: true, didJustFinish: false });

    expect(second.play).toHaveBeenCalledOnce();
    expect(second.remove).not.toHaveBeenCalled();
    expect(firstCleanup).toHaveBeenCalledOnce();
    expect(secondCleanup).not.toHaveBeenCalled();
    expect(started.mock.calls).toEqual([
      [1, 1],
      [2, 2],
    ]);
    expect(onError).not.toHaveBeenCalled();
  });

  it('cleans up without creating a player when playback preparation fails', async () => {
    vi.useFakeTimers();
    const cleanup = vi.fn();
    const factory = vi.fn(() => fakePlayer());
    const onError = vi.fn();
    const manager = new AudioOutputManager(
      {
        beforePlayback: async () => {
          throw new Error('audio session unavailable');
        },
        onPlaybackStarted: vi.fn(),
        onTurnPlaybackComplete: vi.fn(),
        onError,
      },
      factory,
      1_000,
      false,
    );
    manager.beginTurn(1, 1);
    manager.enqueue({
      turnId: 1,
      generationId: 1,
      segmentId: 1,
      uri: 'one',
      cleanup,
    });
    await flushPlaybackPreparation();
    vi.advanceTimersByTime(2_000);

    expect(factory).not.toHaveBeenCalled();
    expect(cleanup).toHaveBeenCalledOnce();
    expect(onError).toHaveBeenCalledWith(
      'Jarvis could not initialize Voice V2 audio playback.',
      'playback_initialization',
    );
  });
});
