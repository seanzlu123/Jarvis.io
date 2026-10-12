import { createAudioPlayer, type AudioPlayer } from 'expo-audio';
import { bounded, deadlines } from './foundationConfig';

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

export type AudioPlaybackPreparation = Pick<
  Segment,
  'turnId' | 'generationId' | 'segmentId'
> & {
  queueLength: number;
};

export type AudioOutputFailureStage =
  | 'playback_initialization'
  | 'playback_start_timeout'
  | 'playback_progress_timeout'
  | 'playback_status_error';

type OutputCallbacks = {
  beforePlayback?: (preparation: AudioPlaybackPreparation) => Promise<void>;
  onPlaybackStarted: (turnId: number, generationId: number) => void;
  onTurnPlaybackComplete: (turnId: number, generationId: number) => void;
  onError: (message: string, failureStage: AudioOutputFailureStage) => void;
  onObservation?: (turnId: number, generationId: number, stage: string) => void;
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
  private preparingSegment: Segment | null = null;
  private player: ManagedPlayer | null = null;
  private activeSegment: Segment | null = null;
  private playbackStartTimer: ReturnType<typeof setTimeout> | null = null;
  private playbackProgressTimer: ReturnType<typeof setTimeout> | null = null;
  private serverDone = false;
  private playbackStarted = false;
  private lifecycle = 0;

  constructor(
    private readonly callbacks: OutputCallbacks,
    private readonly createPlayer: PlayerFactory = (uri) =>
      createAudioPlayer(uri, {
        downloadFirst: /^https?:\/\//.test(uri),
        updateInterval: 250,
        keepAudioSessionActive: true,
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
      this.cleanupSegment(segment);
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
    const queueLength = this.queue.length + (this.preparingSegment ? 1 : 0);
    this.lifecycle += 1;
    this.clearPlaybackStartTimer();
    this.clearPlaybackProgressTimer();
    this.queueAndCleanupRemaining();
    const preparingSegment = this.preparingSegment;
    this.preparingSegment = null;
    this.cleanupSegment(preparingSegment);
    this.serverDone = false;
    this.playbackStarted = false;
    const player = this.player;
    const activeSegment = this.activeSegment;
    this.player = null;
    this.activeSegment = null;
    this.disposePlayer(player, activeSegment, true);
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
    if (this.player || this.preparingSegment || this.queue.length === 0) return;
    const segment = this.queue.shift()!;
    const lifecycle = this.lifecycle;
    this.preparingSegment = segment;
    this.log('playback_prepare_started', {
      turn_id: segment.turnId,
      generation_id: segment.generationId,
      segment_id: segment.segmentId,
      queue_length: this.queue.length,
    });

    let preparation: Promise<void> | undefined;
    try {
      preparation = this.callbacks.beforePlayback?.({
        turnId: segment.turnId,
        generationId: segment.generationId,
        segmentId: segment.segmentId,
        queueLength: this.queue.length,
      });
    } catch {
      this.failPreparation(segment, lifecycle);
      return;
    }

    if (!preparation) {
      this.startPreparedSegment(segment, lifecycle);
      return;
    }
    void bounded(preparation, deadlines.preparation, 'audio_preparation_timeout').then(
      () => this.startPreparedSegment(segment, lifecycle),
      () => this.failPreparation(segment, lifecycle),
    );
  }

  private startPreparedSegment(segment: Segment, lifecycle: number) {
    if (!this.isPreparationCurrent(segment, lifecycle)) {
      if (this.preparingSegment === segment) this.preparingSegment = null;
      this.cleanupSegment(segment);
      this.log('playback_prepare_cancelled_stale', {
        turn_id: segment.turnId,
        generation_id: segment.generationId,
        segment_id: segment.segmentId,
        queue_length: this.queue.length,
      });
      return;
    }
    this.preparingSegment = null;
    this.startPlayer(segment, lifecycle);
  }

  private startPlayer(segment: Segment, lifecycle: number) {
    let firstStatusReceived = false;
    let loadedObserved = false;
    let segmentPlaybackStarted = false;
    let progressPosition = -1;
    try {
      const player = this.createPlayer(segment.uri);
      this.callbacks.onObservation?.(segment.turnId, segment.generationId, 'player_constructed');
      this.player = player;
      this.activeSegment = segment;
      this.log('player_constructed', {
        turn_id: segment.turnId,
        generation_id: segment.generationId,
        segment_id: segment.segmentId,
        queue_length: this.queue.length,
      });
      player.addListener('playbackStatusUpdate', (status) => {
        if (
          lifecycle !== this.lifecycle ||
          this.player !== player ||
          !this.isActive(segment.turnId, segment.generationId)
        ) {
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
        if (status.isLoaded && !loadedObserved) {
          loadedObserved = true;
          this.callbacks.onObservation?.(segment.turnId, segment.generationId, 'player_loaded');
        }
        if (typeof status.currentTime === 'number' && status.currentTime > progressPosition) {
          progressPosition = status.currentTime;
          if (segmentPlaybackStarted) this.armPlaybackProgressTimer(player, segment, lifecycle);
        }
        if (status.playing && !segmentPlaybackStarted) {
          segmentPlaybackStarted = true;
          this.armPlaybackProgressTimer(player, segment, lifecycle);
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
          this.clearPlaybackProgressTimer();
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
            this.activeSegment = null;
            this.disposePlayer(player, segment, false);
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
      this.clearPlaybackProgressTimer();
      const player = this.player;
      this.player = null;
      this.activeSegment = null;
      this.disposePlayer(player, segment, false);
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
    this.clearPlaybackProgressTimer();
    if (this.player === player) {
      this.player = null;
      this.activeSegment = null;
      this.disposePlayer(player, segment, true);
    }
    this.queueAndCleanupRemaining();
    this.lifecycle += 1;
    this.callbacks.onError(message, failureStage);
  }

  private queueAndCleanupRemaining() {
    for (const queued of this.queue) this.cleanupSegment(queued);
    this.queue = [];
  }

  private failPreparation(segment: Segment, lifecycle: number) {
    if (!this.isPreparationCurrent(segment, lifecycle)) {
      if (this.preparingSegment === segment) this.preparingSegment = null;
      this.cleanupSegment(segment);
      this.log('playback_prepare_cancelled_stale', {
        turn_id: segment.turnId,
        generation_id: segment.generationId,
        segment_id: segment.segmentId,
        queue_length: this.queue.length,
      });
      return;
    }
    this.preparingSegment = null;
    this.cleanupSegment(segment);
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

  private isPreparationCurrent(segment: Segment, lifecycle: number) {
    return (
      lifecycle === this.lifecycle &&
      this.preparingSegment === segment &&
      this.isActive(segment.turnId, segment.generationId)
    );
  }

  private cleanupSegment(segment: Segment | null) {
    const cleanup = segment?.cleanup;
    if (segment) segment.cleanup = undefined;
    try {
      cleanup?.();
    } catch {
      // Cache cleanup is best effort.
    }
  }

  private disposePlayer(
    player: ManagedPlayer | null,
    segment: Segment | null,
    pause: boolean,
  ) {
    try {
      player?.removeAllListeners('playbackStatusUpdate');
    } catch {
      // Generation IDs make any surviving native callback harmless.
    }
    if (pause) {
      try {
        player?.pause();
      } catch {
        // Removal below is still required when pausing fails.
      }
    }
    try {
      player?.remove();
    } catch {
      // Native disposal is best effort after ownership has been invalidated.
    }
    this.cleanupSegment(segment);
    if (player || segment) {
      this.log('player_disposed', {
        turn_id: segment?.turnId ?? this.activeTurnId,
        generation_id: segment?.generationId ?? this.activeGenerationId,
        segment_id: segment?.segmentId ?? null,
        player_present: Boolean(player),
        paused: pause,
        queue_length: this.queue.length,
      });
    }
  }

  private clearPlaybackStartTimer() {
    if (this.playbackStartTimer === null) return;
    clearTimeout(this.playbackStartTimer);
    this.playbackStartTimer = null;
  }

  private clearPlaybackProgressTimer() {
    if (this.playbackProgressTimer) clearTimeout(this.playbackProgressTimer);
    this.playbackProgressTimer = null;
  }

  private armPlaybackProgressTimer(player: ManagedPlayer, segment: Segment, lifecycle: number) {
    this.clearPlaybackProgressTimer();
    this.playbackProgressTimer = setTimeout(() => {
      if (lifecycle !== this.lifecycle || this.player !== player) return;
      this.failPlayer(player, segment, 'playback_progress_timeout', 'Audio playback stopped making progress.');
    }, deadlines.playbackStall);
  }

  private finishIfReady() {
    if (
      !this.serverDone ||
      this.preparingSegment ||
      this.player ||
      this.queue.length > 0
    ) {
      return;
    }
    this.callbacks.onTurnPlaybackComplete(this.activeTurnId, this.activeGenerationId);
  }

  private log(stage: string, metadata: Record<string, unknown>) {
    if (!this.diagnosticsEnabled) return;
    console.info('[voice-v2:audio]', { stage, ...metadata });
  }
}
