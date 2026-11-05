import {
  AssistantConversation,
  type DialogueTurn,
} from "../assistantConversation";
import type { VoicePersonaId } from "../voicePersonas";
import { CaptureClock, type CaptureFrame } from "./captureClock";
import { normalizeScribePcm } from "./pcm";
import { bounded, deadlines } from "./foundationConfig";
import { FoundationTrace, type TurnIdentity } from "./foundationTrace";
import type { FoundationEvent } from "./foundationBackendClient";
import type {
  RecognitionFinal,
  RecognitionHandlers,
} from "./foundationScribeClient";
import type { LocationReply } from "../tools/location";
import { toolLabels, type ToolDisplay, type ToolName } from "../tools/types";
import type { PersonalResult } from "../product/types";

export type FoundationPhase =
  | "idle"
  | "preparing"
  | "listening"
  | "committing"
  | "thinking"
  | "buffering"
  | "speaking"
  | "error";
export type FoundationSnapshot = {
  phase: FoundationPhase;
  partial: string;
  error: string;
  wanted: boolean;
  turns: DialogueTurn[];
  identity: TurnIdentity;
  diagnostics: Record<string, unknown>;
  toolStatus: string;
  toolResults: Record<number, ToolDisplay[]>;
  personalResults?: (PersonalResult & { turnId: number })[];
  locationRequest: { request_id: string; acquiring: boolean } | null;
};
export type Recognizer = {
  connect: () => Promise<void>;
  send: (pcm: Uint8Array) => void;
  commit: (sequence: number) => void;
  commitPending?: () => boolean;
  close: () => void;
  diagnostic?: () => unknown;
};
export type Backend = {
  connect: (
    persona: VoicePersonaId,
    output: "completed_mp3" | "pcm_24000",
  ) => Promise<void>;
  request: (
    identity: TurnIdentity,
    text: string,
    history: ReturnType<AssistantConversation["history"]>,
    mode: "voice" | "text",
    speak: boolean,
    response?: string,
    persistence?: { conversation_id: string; turn_key: string },
  ) => void;
  cancel: (generation: number) => void;
  ack: (generation: number, sequence: number) => void;
  contextResponse?: (identity: TurnIdentity, requestId: string, result: LocationReply) => void;
  ackPlaces?: (identity: TurnIdentity, refs: string[]) => void;
  close: () => void;
};
export type Output = {
  begin: (identity: TurnIdentity) => void;
  enqueue: (
    event: Extract<FoundationEvent, { type: "audio" }>,
  ) => Promise<void> | void;
  done: (identity: TurnIdentity) => void;
  cancel: () => void | Promise<unknown>;
  diagnostic?: () => unknown;
};
export type ControllerDependencies = {
  location?: (signal: AbortSignal) => Promise<LocationReply>;
  now?: () => number;
  outputMode?: "completed_mp3" | "pcm_24000";
  capture: {
    start: (onBuffer: (frame: CaptureFrame) => void) => Promise<void>;
    stop: (beforeRelease?: Promise<unknown>) => Promise<void>;
  };
  backend: (handlers: {
    event: (event: FoundationEvent) => void;
    error: (reason: string) => void;
  }) => Backend;
  recognizer: (handlers: RecognitionHandlers) => Recognizer;
  output: (handlers: {
    started: (
      identity: TurnIdentity,
      native?: boolean | { hostSeconds: number },
    ) => void;
    complete: (identity: TurnIdentity) => void;
    error: (identity: TurnIdentity, reason: string) => void;
    consumed: (identity: TurnIdentity, sequence: number) => void;
    observation?: (identity: TurnIdentity, stage: string) => void;
  }) => Output;
};
export class FoundationController {
  private phase: FoundationPhase = "idle";
  private wanted = false;
  private error = "";
  private partial = "";
  private epoch = 0;
  private utterance = 0;
  private commitSequence = 0;
  private generation = 0;
  private recognizerSerial = 0;
  private backend: Backend | null = null;
  private recognizer: Recognizer | null = null;
  private output: Output;
  private clock = new CaptureClock();
  private captureAt = 0;
  private sessionAt = 0;
  private activityAt = 0;
  private partialAt = 0;
  private progressAt = 0;
  private ready = false;
  private captureReady = false;
  private response = "";
  private outputStarted = false;
  private current: TurnIdentity | null = null;
  private trace: FoundationTrace | null = null;
  private terminals: unknown[] = [];
  private continuation: {
    utterance: number;
    text: string;
    recognizerSerial: number;
  } | null = null;
  private audioSequence = 0;
  private audioBytes = 0;
  private recognitionReady = false;
  private listeningUtterance: number | null = null;
  private captureStarted = false;
  private commitAt = 0;
  private partialChangedAt = 0;
  private readonly conversation = new AssistantConversation();
  private readonly now: () => number;
  private readonly observers = new Set<() => void>();
  private watchdog: ReturnType<typeof setInterval> | null = null;
  private locationRequest: { request_id: string; id: TurnIdentity; expiresAt: number; acquiring: boolean } | null = null;
  private locationAbort: AbortController | null = null;
  private activeTools = new Set<ToolName>();
  private toolResults: Record<number, ToolDisplay[]> = {};
  private conversationId: string | undefined;
  private turnKeys = new Map<number, string>();
  private personalResults: (PersonalResult & { turnId: number })[] = [];
  private toolMetrics: { name: ToolName; phase: string; duration_ms: number }[] = [];
  constructor(private readonly deps: ControllerDependencies) {
    this.now = deps.now ?? (() => performance.now());
    this.output = deps.output({
      started: (id, native) => this.started(id, native),
      complete: (id) => this.complete(id),
      error: (id, reason) => {
        if (this.isCurrent(id)) this.fail(reason);
      },
      consumed: (id, sequence) => {
        if (this.isCurrent(id))
          try {
            this.backend?.ack(id.generation_id, sequence);
          } catch {
            this.fail("audio_ack_failed");
          }
      },
      observation: (id, stage) => {
        if (this.isCurrent(id)) this.trace?.mark(stage);
      },
    });
  }
  subscribe(observer: () => void) {
    this.observers.add(observer);
    return () => {
      this.observers.delete(observer);
    };
  }
  private emit() {
    for (const observer of this.observers) observer();
  }
  private identity(): TurnIdentity {
    return {
      session_epoch: this.epoch,
      utterance_id: this.utterance,
      commit_sequence: this.commitSequence,
      generation_id: this.generation,
    };
  }
  private isCurrent(id: TurnIdentity) {
    return (
      this.current !== null &&
      Object.entries(this.current).every(
        ([k, v]) => id[k as keyof TurnIdentity] === v,
      )
    );
  }
  snapshot(): FoundationSnapshot {
    return {
      phase: this.phase,
      partial: this.partial,
      error: this.error,
      wanted: this.wanted,
      turns: this.conversation.snapshot(),
      identity: this.identity(),
      toolStatus: this.activeTools.size ? toolLabels[[...this.activeTools][0]] : "",
      toolResults: { ...this.toolResults },
      personalResults: [...this.personalResults],
      locationRequest: this.locationRequest ? { request_id: this.locationRequest.request_id, acquiring: this.locationRequest.acquiring } : null,
      diagnostics: {
        capture: this.clock.summary,
        capture_ready: this.captureReady,
        backend_ready: this.ready,
        recognizer: this.recognizer?.diagnostic?.() ?? { ready: false },
        controller: this.phase,
        output: this.output.diagnostic?.() ?? {},
        active_trace: this.trace?.snapshot() ?? null,
        terminal_traces: [...this.terminals],
        interruption: "manual_only_no_verified_echo_control",
        last_failure: this.error || null,
        tools: [...this.toolMetrics],
      },
    };
  }
  private terminal(reason: string) {
    const summary = this.trace?.finish(reason);
    if (summary) {
      this.terminals.push(summary);
      if (this.terminals.length > 12) this.terminals.shift();
    }
    this.trace = null;
  }
  async start(persona: VoicePersonaId) {
    if (!["idle", "error"].includes(this.phase)) return;
    const epoch = ++this.epoch;
    this.wanted = true;
    this.phase = "preparing";
    this.error = "";
    this.partial = "";
    this.clock = new CaptureClock();
    this.captureReady = false;
    this.ready = false;
    this.sessionAt = this.activityAt = this.captureAt = this.now();
    this.emit();
    this.captureStarted = false;
    this.backend?.close();
    this.armWatchdog();
    this.backend = this.deps.backend({
      event: (e) => {
        if (epoch === this.epoch) this.event(e);
      },
      error: (r) => {
        if (epoch === this.epoch) this.fail(r);
      },
    });
    try {
      await this.backend.connect(
        persona,
        this.deps.outputMode ?? "completed_mp3",
      );
      if (epoch !== this.epoch) return;
      this.ready = true;
      await this.deps.capture.start((frame) => {
        if (epoch === this.epoch) this.buffer(frame);
      });
      if (epoch !== this.epoch) return;
      this.captureStarted = true;
      this.captureAt = this.now();
      await this.prepareRecognizer(epoch);
      if (epoch !== this.epoch) return;
      // At least one validated native buffer is required before saying Listening.
      if (this.captureReady) this.phase = "listening";
      this.emit();
      this.armWatchdog();
    } catch (e) {
      if (epoch === this.epoch)
        this.fail(e instanceof Error ? e.message : "startup_failed");
    }
  }
  private async prepareRecognizer(epoch: number) {
    const serial = ++this.recognizerSerial;
    this.recognizer?.close();
    this.recognitionReady = false;
    const client = this.deps.recognizer({
      partial: (text) => {
        if (epoch === this.epoch && serial === this.recognizerSerial)
          this.observePartial(text);
      },
      final: (result) => {
        if (epoch === this.epoch && serial === this.recognizerSerial)
          this.final(result);
      },
      error: (reason) => {
        if (epoch === this.epoch && serial === this.recognizerSerial)
          this.fail(reason);
      },
    });
    this.recognizer = client;
    await client.connect();
    if (epoch !== this.epoch || serial !== this.recognizerSerial) {
      client.close();
      return;
    }
    this.recognitionReady = true;
    if (this.wanted && !this.current && this.captureReady)
      this.phase = "listening";
    this.emit();
  }
  private buffer(frame: CaptureFrame) {
    if (!this.wanted) return;
    try {
      this.clock.observe(frame);
      this.captureAt = this.now();
      this.captureReady = true;
      if (this.phase === "preparing" && this.ready && this.recognitionReady) {
        this.phase = "listening";
        this.emit();
      }
      if (
        ["listening", "committing", "thinking", "buffering"].includes(
          this.phase,
        ) &&
        this.recognizer
      ) {
        // Provider owns acoustic endpointing. No absolute RMS admission threshold.
        let data = frame.data;
        if (frame.encoding === "float32") {
          const floats = new Float32Array(data),
            ints = new Int16Array(floats.length);
          for (let i = 0; i < floats.length; i++)
            ints[i] = Math.max(
              -32768,
              Math.min(32767, Math.round(floats[i] * 32768)),
            );
          data = ints.buffer;
        }
        if (this.recognitionReady)
          this.recognizer.send(normalizeScribePcm({ ...frame, data }, 16000));
      }
    } catch (e) {
      this.fail(e instanceof Error ? e.message : "capture_failed");
    }
  }
  private observePartial(text: string) {
    if (
      !["listening", "committing", "thinking", "buffering"].includes(this.phase)
    )
      return;
    if (text === this.partial) return;
    this.partial = text;
    this.partialChangedAt = this.now();
    if (text.trim()) {
      this.activityAt = this.now();
      if (!this.partialAt) this.partialAt = this.now();
      if (
        !this.current &&
        !this.continuation &&
        this.listeningUtterance === null
      )
        this.listeningUtterance = ++this.utterance;
      if (!this.current) {
        this.beginTrace();
        this.trace?.mark("first_stt_partial");
      }
      // Late continuation is accepted only before output has started, and belongs
      // to this explicit recognizer/utterance. No ambiguous prefix boolean.
      if (
        this.current &&
        !this.outputStarted &&
        this.continuation?.recognizerSerial === this.recognizerSerial
      ) {
        this.cancelGeneration("late_continuation");
        this.phase = "listening";
      }
    }
    this.emit();
  }
  submit() {
    if (this.phase !== "listening" || !this.recognizer) return;
    // A provider final may already be awaiting its timestamped counterpart.
    // Let that final retain its identity rather than issuing a second commit.
    if (this.recognizer.commitPending?.()) return;
    if (this.listeningUtterance === null)
      this.listeningUtterance = ++this.utterance;
    this.commitSequence += 1;
    this.phase = "committing";
    this.beginTrace();
    this.trace?.mark("stt_commit_sent");
    this.emit();
    this.commitAt = this.now();
    try {
      this.recognizer.commit(this.commitSequence);
    } catch (e) {
      this.fail(e instanceof Error ? e.message : "commit_failed");
    }
  }
  private beginTrace() {
    if (!this.trace)
      this.trace = new FoundationTrace(
        {
          ...this.identity(),
          commit_sequence:
            this.commitSequence + (this.phase === "listening" ? 1 : 0),
          generation_id: this.generation + 1,
        },
        this.now,
      );
  }
  private final(result: RecognitionFinal) {
    if (
      !["listening", "committing", "thinking", "buffering"].includes(
        this.phase,
      ) ||
      this.outputStarted
    )
      return;
    const prefix =
      this.continuation?.recognizerSerial === this.recognizerSerial
        ? this.continuation
        : null;
    if (this.current) this.cancelGeneration("late_continuation");
    if (prefix) this.utterance = prefix.utterance;
    else this.utterance = this.listeningUtterance ?? ++this.utterance;
    if (result.manualSequence === null) this.commitSequence += 1;
    const text = [prefix?.text, result.text].filter(Boolean).join(" ").trim();
    if (!text || text.length > 2000) {
      this.fail("recognition_uncertain");
      return;
    }
    if (result.nextPartial?.trim()) {
      // Provider documented post-commit segment reset establishes attribution:
      // this is a new partial observed after plain final, while word timing lagged.
      this.conversation.accept(this.utterance, text, "voice");
      this.continuation = {
        utterance: this.utterance,
        text,
        recognizerSerial: this.recognizerSerial,
      };
      this.listeningUtterance = this.utterance;
      this.partial = result.nextPartial;
      this.partialAt = this.partialChangedAt = this.activityAt = this.now();
      this.phase = "listening";
      this.emit();
      return;
    }
    this.generation += 1;
    this.current = this.identity();
    if (
      !this.trace ||
      this.trace.identity.utterance_id !== this.current.utterance_id ||
      this.trace.identity.commit_sequence !== this.current.commit_sequence
    ) {
      this.terminal("recognition_continued");
      this.trace = new FoundationTrace(this.current, this.now);
    }
    this.trace.mark("stt_final_received");
    this.trace.mark(
      "provider_last_word_end",
      "provider_audio_seconds",
      result.lastWordEndSeconds * 1000,
    );
    this.conversation.accept(this.utterance, text, "voice");
    this.continuation = {
      utterance: this.utterance,
      text,
      recognizerSerial: this.recognizerSerial,
    };
    this.partial = "";
    this.partialAt = 0;
    this.listeningUtterance = null;
    this.activityAt = this.now();
    this.generate(text, "voice", true);
  }
  async sendText(text: string, persona: VoicePersonaId, existingTurn?: number) {
    text = text.trim();
    if (
      !text ||
      text.length > 2000 ||
      ["preparing", "committing", "thinking", "buffering", "speaking"].includes(
        this.phase,
      )
    )
      return;
    // Accept before network preparation, so connection failure cannot erase a
    // message the composer has already cleared. One identity owns the attempt.
    if (!this.ready) ++this.epoch;
    this.terminal("replaced_by_typed_input");
    this.response = "";
    this.outputStarted = false;
    this.recognizerSerial++;
    this.recognizer?.close();
    this.recognizer = null;
    this.recognitionReady = false;
    this.continuation = null;
    this.partial = "";
    this.partialAt = 0;
    this.listeningUtterance = null;
    if (existingTurn === undefined) this.utterance++;
    else this.utterance = existingTurn;
    this.commitSequence++;
    this.generation++;
    this.current = this.identity();
    this.trace = new FoundationTrace(this.current, this.now);
    this.conversation.accept(this.utterance, text, "text");
    this.emit();
    if (!this.ready) {
      const epoch = this.epoch;
      this.phase = "preparing";
      this.error = "";
      this.emit();
      this.backend = this.deps.backend({
        event: (e) => {
          if (epoch === this.epoch) this.event(e);
        },
        error: (r) => {
          if (epoch === this.epoch) this.fail(r);
        },
      });
      try {
        await this.backend.connect(
          persona,
          this.deps.outputMode ?? "completed_mp3",
        );
        if (epoch !== this.epoch) return;
        this.ready = true;
      } catch (e) {
        if (epoch === this.epoch)
          this.fail(e instanceof Error ? e.message : "backend_failed");
        return;
      }
    }
    this.generate(text, "text", false);
  }
  retryText(persona: VoicePersonaId) {
    const turn = this.conversation.snapshot().at(-1);
    if (
      !turn ||
      turn.input !== "text" ||
      turn.delivery !== "failed" ||
      !["idle", "error"].includes(this.phase)
    )
      return;
    return this.sendText(turn.user, persona, turn.id);
  }
  private generate(
    text: string,
    mode: "voice" | "text",
    speak: boolean,
    response?: string,
  ) {
    if (!this.current) return;
    this.clearLocation();
    this.activeTools.clear();
    if (response === undefined) this.toolResults[this.utterance] = [];
    const retained = new Set(this.conversation.snapshot().map(turn => turn.id));
    for (const id of Object.keys(this.toolResults)) if (!retained.has(Number(id))) delete this.toolResults[Number(id)];
    this.response = response ?? "";
    this.outputStarted = false;
    this.audioSequence = 0;
    this.audioBytes = 0;
    this.phase = "thinking";
    this.error = "";
    this.progressAt = this.now();
    if (speak) this.output.begin(this.current);
    else this.output.cancel();
    this.trace?.mark("backend_request_sent");
    this.emit();
    this.armWatchdog();
    try {
      let persistence: { conversation_id: string; turn_key: string } | undefined;
      if (this.conversationId) {
        let key = this.turnKeys.get(this.utterance);
        if (!key) {
          key = globalThis.crypto?.randomUUID?.() ?? `turn-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
          this.turnKeys.set(this.utterance, key);
        }
        persistence = { conversation_id: this.conversationId, turn_key: key };
      }
      this.backend?.request(
        this.current,
        text,
        this.conversation.history(this.utterance),
        mode,
        speak,
        response,
        ...(persistence ? [persistence] as const : []),
      );
    } catch {
      this.fail("backend_not_ready");
    }
  }
  private event(e: FoundationEvent) {
    if (!this.isCurrent(e)) return;
    this.progressAt = this.now();
    if (e.type === "context.request") {
      if (this.locationRequest) return;
      this.locationRequest = { request_id: e.request_id, id: { ...this.current! }, expiresAt: this.now() + 30000, acquiring: false };
      this.emit();
    } else if (e.type === "context.closed") {
      if (this.locationRequest?.request_id === e.request_id) this.clearLocation();
      this.trace?.mark("location_wait_duration", "provider_duration", e.duration_ms);
      this.emit();
    } else if (e.type === "tool.status") {
      if (e.phase === "started") this.activeTools.add(e.name);
      else this.activeTools.delete(e.name);
      this.toolMetrics.push({ name: e.name, phase: e.phase, duration_ms: e.duration_ms });
      if (this.toolMetrics.length > 36) this.toolMetrics.shift();
      this.emit();
    } else if (e.type === "tool.result") {
      const results = this.toolResults[this.utterance] ?? [];
      if (results.length >= 6) { this.fail("tool_result_bound"); return; }
      this.toolResults[this.utterance] = [...results, e.result];
      if (e.result.kind === "places") {
        try { this.backend?.ackPlaces?.(this.current!, e.result.places.map(place => place.ref)); }
        catch { this.fail("context_transport_failed"); return; }
      }
      this.emit();
    } else if (e.type === "personal.result") {
      if (e.conversation_id !== this.conversationId || e.turn_key !== this.turnKeys.get(this.utterance)) return;
      if (!this.personalResults.some(item => item.record_id === e.record_id && item.action === e.action && item.turn_key === e.turn_key)) {
        const { conversation_id, turn_key, record_id, text, action } = e;
        this.personalResults = [...this.personalResults.slice(-31), { conversation_id, turn_key, record_id, text, action, turnId: this.utterance }];
        this.emit();
      }
    } else if (e.type === "progress") {
      const stage = e.tool_round === undefined ? e.stage : `${e.stage}_${e.tool_round}`;
      if (e.server_trace_id) this.trace?.linkServer(e.server_trace_id);
      if (e.server_elapsed_ms !== null)
        this.trace?.mark(stage, "server_elapsed", e.server_elapsed_ms);
      if (e.provider_duration_ms !== undefined)
        this.trace?.mark(
          `${stage}_duration`,
          "provider_duration",
          e.provider_duration_ms,
        );
    } else if (e.type === "text.delta") {
      this.trace?.mark("model_first_delta_received");
      if (this.response.length + e.delta.length > 10000) {
        this.fail("response_bound");
        return;
      }
      this.response += e.delta;
      this.conversation.update(
        this.utterance,
        this.response,
        this.outputStarted ? "partial" : "pending",
      );
      this.emit();
    } else if (e.type === "audio") {
      if (e.audio_sequence !== this.audioSequence + 1) {
        this.fail("audio_sequence_invalid");
        return;
      }
      this.audioSequence = e.audio_sequence;
      this.audioBytes += e.audio_bytes;
      if (this.audioBytes > 4 * 1024 * 1024) {
        this.fail("audio_bound");
        return;
      }
      this.trace?.mark("audio_received");
      if (!this.outputStarted) this.phase = "buffering";
      this.emit();
      this.recognizerSerial++;
      this.recognizer?.close();
      this.recognizer = null;
      this.recognitionReady = false;
      this.continuation = null;
      const id = this.current;
      if (!id) return;
      let preparation: Promise<void> | void;
      try {
        // Register this segment before a subsequent done event can drain the
        // sink. Deferring enqueue to a microtask can falsely complete delivery.
        preparation = this.output.enqueue(e);
      } catch (error) {
        if (this.isCurrent(id))
          this.fail(error instanceof Error ? error.message : "audio_preparation_failed");
        return;
      }
      void bounded(
        Promise.resolve(preparation),
        deadlines.preparation,
        "audio_preparation_timeout",
      ).catch((error) => {
        if (this.isCurrent(id))
          this.fail(
            error instanceof Error ? error.message : "audio_preparation_failed",
          );
      });
    } else if (e.type === "done") {
      if (e.audio_count !== this.audioSequence) {
        this.fail("audio_count_invalid");
        return;
      }
      if (!e.audio_count) this.complete(this.current!);
      else this.output.done(this.current!);
    } else if (e.type === "error") this.fail(e.code);
    else if (e.type === "cancelled") {
      this.cancelGeneration("cancelled");
      this.rearm();
    }
  }
  private started(
    id: TurnIdentity,
    native: boolean | { hostSeconds: number } = false,
  ) {
    if (!this.isCurrent(id)) return;
    this.outputStarted = true;
    this.phase = "speaking";
    this.trace?.mark(
      native ? "first_native_render_observed" : "player_status_playing",
    );
    if (typeof native === "object" && Number.isFinite(native.hostSeconds))
      this.trace?.mark(
        "native_render_host",
        "native_host_seconds",
        native.hostSeconds * 1000,
      );
    this.conversation.update(this.utterance, this.response, "partial");
    // Limited interruption mode: keep capture healthy, but disconnect recognition
    // before output can become a fresh user turn. No echo-control claim.
    this.recognizerSerial++;
    this.recognizer?.close();
    this.recognizer = null;
    this.continuation = null;
    this.emit();
  }
  private complete(id: TurnIdentity) {
    if (!this.isCurrent(id)) return;
    this.conversation.update(this.utterance, this.response, "delivered");
    this.terminal("delivered");
    this.current = null;
    this.clearLocation();
    this.activeTools.clear();
    this.outputStarted = false;
    this.continuation = null;
    this.rearm();
  }
  private rearm() {
    this.partial = "";
    this.partialAt = 0;
    if (this.wanted) {
      const epoch = this.epoch;
      this.phase = "preparing";
      this.emit();
      void this.prepareRecognizer(epoch).catch((e) => {
        if (epoch === this.epoch)
          this.fail(e instanceof Error ? e.message : "recognizer_failed");
      });
    } else {
      this.phase = "idle";
      this.emit();
    }
  }
  interrupt() {
    if (!this.current) return;
    this.cancelGeneration("cancelled");
    this.rearm();
  }
  retryDelivery() {
    const turn = this.conversation.snapshot().at(-1);
    if (
      !turn ||
      turn.input !== "voice" ||
      !turn.assistant ||
      !["failed", "partial", "cancelled"].includes(turn.delivery) ||
      !this.wanted ||
      !this.ready ||
      this.phase !== "listening"
    )
      return;
    this.utterance = turn.id;
    this.commitSequence++;
    this.generation++;
    this.current = this.identity();
    this.trace = new FoundationTrace(this.current, this.now);
    this.conversation.update(turn.id, turn.assistant, "pending");
    this.generate(turn.user, "voice", true, turn.assistant);
  }
  private cancelGeneration(reason: string) {
    this.clearLocation();
    this.activeTools.clear();
    if (this.current) {
      const id = this.current;
      this.current = null;
      this.backend?.cancel(id.generation_id);
      this.output.cancel();
      this.conversation.update(
        id.utterance_id,
        this.response,
        this.outputStarted ? "partial" : "cancelled",
      );
      this.terminal(reason);
    }
    this.outputStarted = false;
  }
  stop() {
    const epoch = ++this.epoch;
    this.wanted = false;
    this.recognizerSerial++;
    this.cancelGeneration("cancelled");
    this.terminal("cancelled");
    this.recognizer?.close();
    this.recognizer = null;
    this.backend?.close();
    this.backend = null;
    const outputRelease = this.output.cancel();
    this.captureReady = false;
    this.captureStarted = false;
    this.ready = false;
    this.recognitionReady = false;
    this.continuation = null;
    this.partial = "";
    this.partialAt = 0;
    this.listeningUtterance = null;
    if (this.watchdog) clearInterval(this.watchdog);
    this.watchdog = null;
    this.phase = "idle";
    this.emit();
    return this.deps.capture
      .stop(outputRelease instanceof Promise ? outputRelease : undefined)
      .catch(() => {
        if (epoch === this.epoch) {
          this.error = "audio_release_failed";
          this.emit();
        }
      });
  }
  private fail(reason: string) {
    const id = this.current;
    this.current = null;
    if (id) {
      this.backend?.cancel(id.generation_id);
      this.conversation.update(id.utterance_id, this.response, "failed");
    }
    this.terminal("failed");
    void this.stop();
    this.error = /^[a-z_]{1,80}$/.test(reason) ? reason : "operation_failed";
    this.phase = "error";
    this.emit();
  }
  newConversation(turns: DialogueTurn[] = [], conversationId?: string) {
    void this.stop();
    this.conversation.clear();
    if (conversationId || turns.length) this.conversation.restore(turns);
    this.utterance = Math.max(this.utterance, ...turns.map(turn => turn.id));
    this.conversationId = conversationId;
    this.turnKeys.clear();
    this.personalResults = [];
    this.toolResults = {};
    this.toolMetrics = [];
    this.emit();
  }
  private armWatchdog() {
    if (this.watchdog) return;
    this.watchdog = setInterval(() => this.tick(), 500);
  }
  tick() {
    const now = this.now();
    if (this.locationRequest && now >= this.locationRequest.expiresAt)
      this.answerLocation({ status: "timeout", fix: null, location: null });
    if (
      this.wanted &&
      this.captureStarted &&
      now - this.captureAt > deadlines.captureMissing
    ) {
      this.fail("capture_buffers_missing");
      return;
    }
    if (
      this.phase === "committing" &&
      now - this.commitAt > deadlines.sttFinal
    ) {
      this.fail("scribe_final_timeout");
      return;
    }
    if (
      this.wanted &&
      (now - this.activityAt > deadlines.idle ||
        now - this.sessionAt > deadlines.session)
    ) {
      void this.stop();
      return;
    }
    if (
      this.partialAt &&
      now - this.partialAt > deadlines.utterance &&
      this.phase === "listening"
    ) {
      this.submit();
      return;
    }
    if (
      this.current &&
      ["thinking", "buffering"].includes(this.phase) &&
      now - this.progressAt > deadlines.generationProgress
    )
      this.fail("generation_progress_timeout");
  }

  private clearLocation() {
    this.locationAbort?.abort();
    this.locationAbort = null;
    this.locationRequest = null;
  }
  private answerLocation(result: LocationReply) {
    const request = this.locationRequest;
    if (!request || !this.isCurrent(request.id)) return;
    this.clearLocation();
    try { this.backend?.contextResponse?.(request.id, request.request_id, result); }
    catch { this.fail("context_transport_failed"); }
    this.progressAt = this.now();
    this.emit();
  }
  async shareLocation() {
    const request = this.locationRequest;
    if (!request || request.acquiring || !this.isCurrent(request.id)) return;
    request.acquiring = true;
    const abort = new AbortController();
    this.locationAbort = abort;
    this.emit();
    let result: LocationReply;
    try {
      result = this.deps.location ? await this.deps.location(abort.signal) : { status: "unavailable", fix: null, location: null };
    } catch { result = { status: "unavailable", fix: null, location: null }; }
    if (!abort.signal.aborted && this.locationRequest === request && this.isCurrent(request.id)) this.answerLocation(result);
  }
  locationPlace(place: string) {
    place = place.trim();
    if (place.length >= 2 && place.length <= 200)
      this.answerLocation({ status: "named_location", location: place, fix: null });
  }
  declineLocation() {
    this.answerLocation({ status: "denied", fix: null, location: null });
  }
}
