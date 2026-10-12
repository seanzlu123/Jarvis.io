import { requireOptionalNativeModule } from "expo-modules-core";
import type { ControllerDependencies, Output } from "./foundationController";
import type { TurnIdentity } from "./foundationTrace";
import type { FoundationEvent } from "./foundationBackendClient";
import { bounded, deadlines } from "./foundationConfig";
type NativeOutputEvent = {
  stage: string;
  generation: number;
  sequence?: number;
  hostSeconds?: number;
  queuedFrames?: number;
  reason?: number;
};
type NativeSink = {
  revision: string;
  begin: (generation: number) => Promise<void>;
  enqueue: (
    generation: number,
    sequence: number,
    data: string,
  ) => Promise<void>;
  end: (generation: number) => Promise<void>;
  cancel: (generation: number) => Promise<void>;
  environment: () => Promise<Record<string, unknown>>;
  addListener: (
    event: string,
    cb: (event: NativeOutputEvent) => void,
  ) => { remove: () => void };
};
export const nativeAudio =
  requireOptionalNativeModule<NativeSink>("JarvisAudio");
export class NativePcmOutput implements Output {
  private id: TurnIdentity | null = null;
  private tail = Promise.resolve();
  private started = false;
  private queuedFrames = 0;
  private startTimer: ReturnType<typeof setTimeout> | null = null;
  private subscription: { remove: () => void };
  constructor(
    private readonly handlers: Parameters<ControllerDependencies["output"]>[0],
  ) {
    if (!nativeAudio) throw new Error("native_pcm_module_missing");
    this.subscription = nativeAudio.addListener("output", (event) => {
      const id = this.id;
      if (!id || event.generation !== id.generation_id) return;
      if (typeof event.queuedFrames === "number")
        this.queuedFrames = event.queuedFrames;
      if (event.stage === "firstRender") {
        this.started = true;
        if (this.startTimer) clearTimeout(this.startTimer);
        this.startTimer = null;
        handlers.started(
          id,
          typeof event.hostSeconds === "number"
            ? { hostSeconds: event.hostSeconds }
            : true,
        );
      } else if (event.stage === "consumed" && event.sequence)
        handlers.consumed(id, event.sequence);
      else if (event.stage === "complete") {
        this.id = null;
        handlers.complete(id);
      } else if (event.stage === "error")
        handlers.error(id, "native_output_stalled");
    });
  }
  begin(id: TurnIdentity) {
    this.cancel();
    this.id = id;
    this.started = false;
    this.queuedFrames = 0;
    this.tail = this.tail
      .catch(() => {})
      .then(async () => {
        if (this.id === id) await nativeAudio!.begin(id.generation_id);
      });
    void bounded(
      this.tail,
      deadlines.preparation,
      "native_prepare_timeout",
    ).catch(() => {
      if (this.id === id) this.handlers.error(id, "native_prepare_failed");
    });
  }
  enqueue(event: Extract<FoundationEvent, { type: "audio" }>) {
    const id = this.id;
    if (!id || id.generation_id !== event.generation_id) return;
    if (
      event.encoding !== "pcm_s16le" ||
      event.sample_rate !== 24000 ||
      event.channels !== 1
    )
      throw new Error("native_format_invalid");
    if (!this.startTimer && !this.started)
      this.startTimer = setTimeout(() => {
        if (this.id === id) this.handlers.error(id, "native_start_timeout");
      }, deadlines.playbackStart);
    this.tail = this.tail.then(async () => {
      if (this.id === id)
        await nativeAudio!.enqueue(
          id.generation_id,
          event.audio_sequence,
          event.audio_base64,
        );
      if (this.id === id)
        this.handlers.observation?.(id, "native_buffer_scheduled");
    });
    return this.tail;
  }
  done(id: TurnIdentity) {
    this.tail = this.tail.then(async () => {
      if (this.id?.generation_id === id.generation_id)
        await nativeAudio!.end(id.generation_id);
    });
    void this.tail.catch(() => this.handlers.error(id, "native_output_failed"));
  }
  cancel() {
    const id = this.id;
    this.id = null;
    if (this.startTimer) clearTimeout(this.startTimer);
    this.startTimer = null;
    if (id)
      this.tail = this.tail
        .catch(() => {})
        .then(() => nativeAudio!.cancel(id.generation_id));
    this.queuedFrames = 0;
    return this.tail;
  }
  dispose() {
    this.cancel();
    this.subscription.remove();
  }
  diagnostic() {
    return {
      strategy: "experimental_pcm_24000",
      queued_duration_ms: this.queuedFrames / 24,
      native_revision: nativeAudio?.revision,
      native_compiled: "not_verified_in_this_environment",
      physical_verified: false,
    };
  }
}
