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
};

type OutputCallbacks = {
  onPlaybackStarted: (turnId: number, generationId: number) => void;
  onTurnPlaybackComplete: (turnId: number, generationId: number) => void;
  onError: (message: string) => void;
};

type PlayerFactory = (uri: string) => ManagedPlayer;

export class AudioOutputManager {
  private activeTurnId = 0;
  private activeGenerationId = 0;
  private queue: Segment[] = [];
  private player: ManagedPlayer | null = null;
  private serverDone = false;
  private playbackStarted = false;
  private lifecycle = 0;

  constructor(
    private readonly callbacks: OutputCallbacks,
    private readonly createPlayer: PlayerFactory = (uri) => createAudioPlayer({ uri }),
  ) {}

  beginTurn(turnId: number, generationId: number) {
    this.cancel();
    this.activeTurnId = turnId;
    this.activeGenerationId = generationId;
  }

  enqueue(segment: Segment) {
    if (!this.isActive(segment.turnId, segment.generationId)) return false;
    this.queue.push(segment);
    this.playNext();
    return true;
  }

  markServerDone(turnId: number, generationId: number) {
    if (!this.isActive(turnId, generationId)) return;
    this.serverDone = true;
    this.finishIfReady();
  }

  cancel() {
    this.lifecycle += 1;
    this.queue = [];
    this.serverDone = false;
    this.playbackStarted = false;
    const player = this.player;
    this.player = null;
    try {
      player?.removeAllListeners('playbackStatusUpdate');
      player?.pause();
      player?.remove();
    } catch {
      // Generation IDs make any surviving native callback harmless.
    }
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
    try {
      const player = this.createPlayer(segment.uri);
      this.player = player;
      player.addListener('playbackStatusUpdate', (status) => {
        if (lifecycle !== this.lifecycle || !this.isActive(segment.turnId, segment.generationId)) {
          return;
        }
        if (status.error) {
          try {
            player.removeAllListeners('playbackStatusUpdate');
            player.remove();
          } catch {
            // The output manager still invalidates this player below.
          }
          if (this.player === player) this.player = null;
          this.queue = [];
          this.callbacks.onError('Jarvis could not play a Voice V2 audio segment.');
          return;
        }
        if (status.playing && !this.playbackStarted) {
          this.playbackStarted = true;
          this.callbacks.onPlaybackStarted(segment.turnId, segment.generationId);
        }
        if (status.didJustFinish) {
          try {
            player.removeAllListeners('playbackStatusUpdate');
            player.remove();
          } catch {
            // Native resources may already have been reclaimed.
          }
          if (this.player === player) this.player = null;
          this.playNext();
          this.finishIfReady();
        }
      });
      player.play();
    } catch {
      try {
        this.player?.removeAllListeners('playbackStatusUpdate');
        this.player?.remove();
      } catch {
        // The failed native player may already be disposed.
      }
      this.player = null;
      this.callbacks.onError('Jarvis could not play a Voice V2 audio segment.');
    }
  }

  private finishIfReady() {
    if (!this.serverDone || this.player || this.queue.length > 0) return;
    this.callbacks.onTurnPlaybackComplete(this.activeTurnId, this.activeGenerationId);
  }
}
