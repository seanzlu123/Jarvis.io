import { AudioOutputManager } from "./audioOutputManager";
import { saveWebSocketAudioSegment } from "./audioSegmentTransport";
import type { Output, ControllerDependencies } from "./foundationController";
import type { FoundationEvent } from "./foundationBackendClient";
import type { TurnIdentity } from "./foundationTrace";
type Handlers = Parameters<ControllerDependencies["output"]>[0];
export class CompletedFileOutput implements Output {
  private current: TurnIdentity | null = null;
  private queuedSeconds = 0;
  private manager: AudioOutputManager;
  constructor(private readonly handlers: Handlers) {
    this.manager = new AudioOutputManager({
      onPlaybackStarted: (turn, generation) => {
        if (this.matches(turn, generation)) handlers.started(this.current!);
      },
      onTurnPlaybackComplete: (turn, generation) => {
        if (this.matches(turn, generation)) {
          this.queuedSeconds = 0;
          handlers.complete(this.current!);
        }
      },
      onObservation: (turn, generation, stage) => {
        if (this.matches(turn, generation))
          handlers.observation?.(this.current!, stage);
      },
      onError: (_, stage) => {
        if (this.current) handlers.error(this.current, stage);
      },
    });
  }
  private matches(turn: number, generation: number) {
    return (
      this.current?.utterance_id === turn &&
      this.current?.generation_id === generation
    );
  }
  begin(id: TurnIdentity) {
    this.cancel();
    this.current = id;
    this.manager.beginTurn(id.utterance_id, id.generation_id);
  }
  enqueue(e: Extract<FoundationEvent, { type: "audio" }>) {
    if (!this.matches(e.utterance_id, e.generation_id)) return;
    if (e.encoding !== "mp3") throw new Error("audio_format_unnegotiated");
    this.queuedSeconds += e.audio_bytes / 16000;
    if (this.queuedSeconds > 45) throw new Error("output_queue_bound");
    const file = saveWebSocketAudioSegment({
      turnId: e.utterance_id,
      generationId: e.generation_id,
      segmentId: e.audio_sequence,
      audioBase64: e.audio_base64,
      audioByteLength: e.audio_bytes,
    });
    this.handlers.observation?.(this.current!, "file_write_completed");
    this.manager.enqueue({
      turnId: e.utterance_id,
      generationId: e.generation_id,
      segmentId: e.audio_sequence,
      uri: file.uri,
      cleanup: () => {
        this.queuedSeconds = Math.max(
          0,
          this.queuedSeconds - e.audio_bytes / 16000,
        );
        file.cleanup();
      },
    });
  }
  done(id: TurnIdentity) {
    if (this.matches(id.utterance_id, id.generation_id))
      this.manager.markServerDone(id.utterance_id, id.generation_id);
  }
  cancel() {
    this.current = null;
    this.manager.cancel();
    this.queuedSeconds = 0;
  }
  diagnostic() {
    return {
      strategy: "completed_file_rollback",
      queued_duration_estimate_ms: Math.round(this.queuedSeconds * 1000),
      session_retained: true,
      first_render: "unavailable_player_status_only",
    };
  }
}
