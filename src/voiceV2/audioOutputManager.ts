import { createAudioPlayer, type AudioPlayer } from 'expo-audio';

type ManagedPlayer = Pick<
  AudioPlayer,
  'addListener' | 'pause' | 'play' | 'remove' | 'removeAllListeners'
>;

type Segment = {
  turnId: number;
  generationId: number;
  segmentId: number;
  uri: string;
  cleanup?: () => void;
};

export type AudioOutputFailureStage =
  | 'playback_initialization'
  | 'playback_start_timeout'
  | 'playback_status_error';

type OutputCallbacks = {
  onPlaybackStarted: (turnId: number, generationId: number) => void;
  onTurnPlaybackComplete: (turnId: number, generationId: number) => void;
  onError: (message: string, failureStage: AudioOutputFailureStage) => void;
};

type PlayerFactory = (uri: string) => ManagedPlayer;

const DEFAULT_PLAYBACK_START_TIMEOUT_MS = 4_000;

function developmentDiagnosticsEnabled() {
  return typeof __DEV__ !== 'undefined' && __DEV__;
}

export class AudioOutputManager {
  private activeTurnId = 0;
  private activeGenerationId = 0;
  private queue: Segment[] = [];
  private player: ManagedPlayer | null = null;
  private activeCleanup: (() => void) | null = null;
  private playbackStartTimer: ReturnType<typeof setTimeout> | null = null;
  private serverDone = false;
  private playbackStarted = false;
  private lifecycle = 0;

  constructor(
    private readonly callbacks: OutputCallbacks,
    private readonly createPlayer: PlayerFactory = (uri) =>
      createAudioPlayer(uri, {
        downloadFirst: /^https?:\/\//.test(uri),
        updateInterval: 250,
      }),
    private readonly playbackStartTimeoutMs = DEFAULT_PLAYBACK_START_TIMEOUT_MS,
    private readonly diagnosticsEnabled = developmentDiagnosticsEnabled(),
  ) {}

  beginTurn(turnId: number, generationId: number) {
    this.cancel('superseded');
    this.activeTurnId = turnId;
    this.activeGenerationId = generationId;
  }

  enqueue(segment: Segment) {
    if (!this.isActive(segment.turnId, segment.generationId)) {
      this.log('stale_segment_rejected', {
        turn_id: segment.turnId,
        generation_id: segment.generationId,
        segment_id: segment.segmentId,
        queue_length: this.queue.length,
      });
      segment.cleanup?.();
      return false;
    }
    this.queue.push(segment);
    this.log('segment_enqueued', {
      turn_id: segment.turnId,
      generation_id: segment.generationId,
      segment_id: segment.segmentId,
      queue_length: this.queue.length,
    });
    this.playNext();
    return true;
  }

  markServerDone(turnId: number, generationId: number) {
    if (!this.isActive(turnId, generationId)) return;
    this.serverDone = true;
    this.finishIfReady();
  }

  cancel(reason = 'cancelled') {
    const queueLength = this.queue.length;
    this.lifecycle += 1;
    this.clearPlaybackStartTimer();
    for (const segment of this.queue) segment.cleanup?.();
    this.queue = [];
    this.serverDone = false;
    this.playbackStarted = false;
    const player = this.player;
    const cleanup = this.activeCleanup;
    this.player = null;
    this.activeCleanup = null;
    this.disposePlayer(player, cleanup, true);
    this.log('playback_cancelled', {
      turn_id: this.activeTurnId,
      generation_id: this.activeGenerationId,
      queue_length: queueLength,
      reason,
    });
  }

  isPlaybackStarted() {
    return this.playbackStarted;
  }

  private isActive(turnId: number, generationId: number) {
    return turnId === this.activeTurnId && generationId === this.activeGenerationId;
  }

  private playNext() {
    if (this.player || this.queue.length === 0) return;
    const segment = this.queue.shift()!;
    const lifecycle = this.lifecycle;
    let firstStatusReceived = false;
    let segmentPlaybackStarted = false;
    try {
      const player = this.createPlayer(segment.uri);
      this.player = player;
      this.activeCleanup = segment.cleanup ?? null;
      this.log('player_constructed', {
        turn_id: segment.turnId,
        generation_id: segment.generationId,
        segment_id: segment.segmentId,
        queue_length: this.queue.length,
      });
      player.addListener('playbackStatusUpdate', (status) => {
        if (lifecycle !== this.lifecycle || !this.isActive(segment.turnId, segment.generationId)) {
          return;
        }
        if (!firstStatusReceived) {
          firstStatusReceived = true;
          this.log('first_playback_status', {
            turn_id: segment.turnId,
            generation_id: segment.generationId,
            segment_id: segment.segmentId,
            playing: Boolean(status.playing),
            is_buffering: Boolean(status.isBuffering),
            is_loaded: Boolean(status.isLoaded),
            error_present: Boolean(status.error),
            did_just_finish: Boolean(status.didJustFinish),
            queue_length: this.queue.length,
          });
        }
        if (status.error) {
          this.failPlayer(
            player,
            segment,
            'playback_status_error',
            'Jarvis could not play a Voice V2 audio segment.',
          );
          return;
        }
        if (status.playing && !segmentPlaybackStarted) {
          segmentPlaybackStarted = true;
          this.clearPlaybackStartTimer();
          this.log('playback_started', {
            turn_id: segment.turnId,
            generation_id: segment.generationId,
            segment_id: segment.segmentId,
            playing: true,
            is_buffering: Boolean(status.isBuffering),
            queue_length: this.queue.length,
          });
          if (!this.playbackStarted) {
            this.playbackStarted = true;
            this.callbacks.onPlaybackStarted(segment.turnId, segment.generationId);
          }
        }
        if (status.didJustFinish) {
          this.clearPlaybackStartTimer();
          this.log('playback_finished', {
            turn_id: segment.turnId,
            generation_id: segment.generationId,
            segment_id: segment.segmentId,
            playing: Boolean(status.playing),
            is_buffering: Boolean(status.isBuffering),
            did_just_finish: true,
            queue_length: this.queue.length,
          });
          if (this.player === player) {
            this.player = null;
            const cleanup = this.activeCleanup;
            this.activeCleanup = null;
            this.disposePlayer(player, cleanup, false);
          }
          this.playNext();
          this.finishIfReady();
        }
      });
      this.playbackStartTimer = setTimeout(() => {
        if (
          lifecycle !== this.lifecycle ||
          segmentPlaybackStarted ||
          this.player !== player ||
          !this.isActive(segment.turnId, segment.generationId)
        ) {
          return;
        }
        this.log('playback_start_timeout', {
          turn_id: segment.turnId,
          generation_id: segment.generationId,
          segment_id: segment.segmentId,
          timeout_ms: this.playbackStartTimeoutMs,
          first_status_received: firstStatusReceived,
          queue_length: this.queue.length,
        });
        this.failPlayer(
          player,
          segment,
          'playback_start_timeout',
          'Jarvis could not start Voice V2 audio playback.',
        );
      }, this.playbackStartTimeoutMs);
      player.play();
      this.log('player_play_called', {
        turn_id: segment.turnId,
        generation_id: segment.generationId,
        segment_id: segment.segmentId,
        queue_length: this.queue.length,
      });
    } catch {
      this.clearPlaybackStartTimer();
      const player = this.player;
      const cleanup = this.activeCleanup ?? segment.cleanup ?? null;
      this.player = null;
      this.activeCleanup = null;
      this.disposePlayer(player, cleanup, false);
      this.queueAndCleanupRemaining();
      this.lifecycle += 1;
      this.log('playback_initialization_failed', {
        turn_id: segment.turnId,
        generation_id: segment.generationId,
        segment_id: segment.segmentId,
        queue_length: 0,
      });
      this.callbacks.onError(
        'Jarvis could not initialize Voice V2 audio playback.',
        'playback_initialization',
      );
    }
  }

  private failPlayer(
    player: ManagedPlayer,
    segment: Segment,
    failureStage: AudioOutputFailureStage,
    message: string,
  ) {
    this.clearPlaybackStartTimer();
    if (this.player === player) {
      this.player = null;
      const cleanup = this.activeCleanup;
      this.activeCleanup = null;
      this.disposePlayer(player, cleanup, true);
    }
    this.queueAndCleanupRemaining();
    this.lifecycle += 1;
    this.callbacks.onError(message, failureStage);
  }

  private queueAndCleanupRemaining() {
    for (const queued of this.queue) queued.cleanup?.();
    this.queue = [];
  }

  private disposePlayer(
    player: ManagedPlayer | null,
    cleanup: (() => void) | null,
    pause: boolean,
  ) {
    try {
      player?.removeAllListeners('playbackStatusUpdate');
      if (pause) player?.pause();
      player?.remove();
    } catch {
      // Generation IDs make any surviving native callback harmless.
    } finally {
      try {
        cleanup?.();
      } catch {
        // Cache cleanup is best effort.
      }
    }
  }

  private clearPlaybackStartTimer() {
    if (this.playbackStartTimer === null) return;
    clearTimeout(this.playbackStartTimer);
    this.playbackStartTimer = null;
  }

  private finishIfReady() {
    if (!this.serverDone || this.player || this.queue.length > 0) return;
    this.callbacks.onTurnPlaybackComplete(this.activeTurnId, this.activeGenerationId);
  }

  private log(stage: string, metadata: Record<string, unknown>) {
    if (!this.diagnosticsEnabled) return;
    console.info('[voice-v2:audio]', { stage, ...metadata });
  }
}
