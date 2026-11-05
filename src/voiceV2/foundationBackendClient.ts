import { API_BASE_URL } from "../apiConfig";
import { privateAccess } from "../privateAccess";
import { bounded, deadlines } from "./foundationConfig";
import type { TurnIdentity } from "./foundationTrace";
import type { ConversationMessage } from "../conversationMemory";
import type { VoicePersonaId } from "../voicePersonas";
import { toolNames, validToolDisplay, type ToolName, type ToolDisplay } from "../tools/types";
import type { LocationReply } from "../tools/location";
import type { PersonalResult } from "../product/types";

export type FoundationEvent = TurnIdentity &
  (
    | { type: "text.delta"; delta: string }
    | { type: "text.done" | "cancelled" }
    | { type: "context.request"; request_id: string; capability: "location" }
    | { type: "context.closed"; request_id: string; duration_ms: number }
    | { type: "tool.status"; name: ToolName; phase: "started" | "completed" | "failed"; duration_ms: number }
    | { type: "tool.result"; name: ToolName; result: ToolDisplay }
    | ({ type: "personal.result" } & PersonalResult)
    | { type: "done"; audio_count: number }
    | {
        type: "progress";
        stage: string;
        server_elapsed_ms: number | null;
        provider_duration_ms?: number;
        tool_round?: number;
        server_trace_id?: string;
      }
    | { type: "error"; code: string; message: string }
    | {
        type: "audio";
        audio_sequence: number;
        encoding: "mp3" | "pcm_s16le";
        sample_rate: number;
        channels: number;
        frames: number | null;
        audio_base64: string;
        audio_bytes: number;
      }
  );
const stages = new Set([
  "backend_turn_received",
  "model_request_started",
  "model_first_delta",
  "speakable_text",
  "tts_connected",
  "tts_request_started",
  "tts_provider_first_byte",
  "audio_sent",
  "tts_audio_usable",
  "tool_selection", "tool_result_processing", "tool_additional_model_first_delta", "location_waiting",
  "tool_execution_started",
]);
export function validateFoundationEvent(
  value: unknown,
): value is FoundationEvent {
  if (!value || typeof value !== "object") return false;
  const e = value as Record<string, unknown>;
  if (
    ![
      "session_epoch",
      "utterance_id",
      "commit_sequence",
      "generation_id",
    ].every((k) => Number.isSafeInteger(e[k]) && (e[k] as number) > 0)
  )
    return false;
  switch (e.type) {
    case "personal.result": return typeof e.conversation_id === "string" && /^[0-9a-f-]{36}$/i.test(e.conversation_id)
      && typeof e.turn_key === "string" && /^[A-Za-z0-9_-]{8,80}$/.test(e.turn_key)
      && typeof e.record_id === "string" && /^[0-9a-f-]{36}$/i.test(e.record_id)
      && ["remember_memory", "update_memory", "remove_memory", "create_task", "update_task", "complete_task"].includes(e.action as string)
      && typeof e.text === "string" && e.text.length > 0 && e.text.length <= 240;
    case "context.request": return typeof e.request_id === "string" && /^[a-f0-9]{32}$/.test(e.request_id) && e.capability === "location";
    case "context.closed": return typeof e.request_id === "string" && /^[a-f0-9]{32}$/.test(e.request_id) && typeof e.duration_ms === "number" && Number.isFinite(e.duration_ms) && e.duration_ms >= 0 && e.duration_ms <= 90000;
    case "tool.status": return toolNames.includes(e.name as ToolName) && ["started", "completed", "failed"].includes(e.phase as string) && typeof e.duration_ms === "number" && Number.isFinite(e.duration_ms) && e.duration_ms >= 0 && e.duration_ms <= 90000;
    case "tool.result": return toolNames.includes(e.name as ToolName) && validToolDisplay(e.result) && e.result.kind === ({ get_weather: "weather", get_current_location: "location", search_places: "places", compute_routes: "route" } as const)[e.name as ToolName];
    case "text.delta":
      return (
        typeof e.delta === "string" &&
        e.delta.length > 0 &&
        e.delta.length <= 10000
      );
    case "text.done":
    case "cancelled":
      return true;
    case "done":
      return (
        Number.isInteger(e.audio_count) &&
        (e.audio_count as number) >= 0 &&
        (e.audio_count as number) <= 4096
      );
    case "error":
      return (
        typeof e.code === "string" &&
        /^[a-z_]{1,80}$/.test(e.code) &&
        typeof e.message === "string" &&
        e.message.length <= 200
      );
    case "progress":
      return (
        typeof e.stage === "string" &&
        stages.has(e.stage) &&
        (e.tool_round === undefined || (Number.isInteger(e.tool_round) && (e.tool_round as number) >= 1 && (e.tool_round as number) <= 4)) &&
        (e.server_trace_id === undefined ||
          (typeof e.server_trace_id === "string" &&
            /^[a-f0-9]{32}$/.test(e.server_trace_id))) &&
        (e.server_elapsed_ms === null ||
          (typeof e.server_elapsed_ms === "number" &&
            Number.isFinite(e.server_elapsed_ms) &&
            e.server_elapsed_ms >= 0)) &&
        (e.provider_duration_ms === undefined ||
          (typeof e.provider_duration_ms === "number" &&
            Number.isFinite(e.provider_duration_ms) &&
            e.provider_duration_ms >= 0))
      );
    case "audio":
      return (
        Number.isInteger(e.audio_sequence) &&
        (e.audio_sequence as number) > 0 &&
        ((e.encoding === "mp3" &&
          e.sample_rate === 44100 &&
          e.frames === null) ||
          (e.encoding === "pcm_s16le" &&
            e.sample_rate === 24000 &&
            Number.isInteger(e.frames) &&
            (e.frames as number) > 0 &&
            (e.frames as number) <= 960 &&
            e.audio_bytes === (e.frames as number) * 2)) &&
        e.channels === 1 &&
        typeof e.audio_base64 === "string" &&
        /^[A-Za-z0-9+/]+={0,2}$/.test(e.audio_base64) &&
        e.audio_base64.length <= 512000 &&
        e.audio_base64.length % 4 === 0 &&
        e.audio_bytes ===
          (e.audio_base64.length / 4) * 3 -
            (e.audio_base64.endsWith("==")
              ? 2
              : e.audio_base64.endsWith("=")
                ? 1
                : 0) &&
        Number.isInteger(e.audio_bytes) &&
        (e.audio_bytes as number) > 0 &&
        (e.audio_bytes as number) <= 384000
      );
    default:
      return false;
  }
}
export class FoundationBackendClient {
  private socket: WebSocket | null = null;
  private closed = false;
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private pongAt = 0;
  constructor(
    private readonly onEvent: (event: FoundationEvent) => void,
    private readonly onError: (reason: string) => void,
  ) {}
  async connect(
    persona: VoicePersonaId,
    output: "completed_mp3" | "pcm_24000",
  ) {
    const url = new URL(API_BASE_URL);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.pathname = `${url.pathname.replace(/\/$/, "")}/voice/v3`;
    this.closed = false;
    // A socket can live for twenty minutes and is authenticated once. Obtain
    // enough access lifetime before opening; never replay/reconnect voice work.
    const token = await privateAccess.freshToken(21 * 60_000);
    if (this.closed) throw new Error("backend_cancelled");
    const ready = new Promise<void>((resolve, reject) => {
      const socket = new WebSocket(url.toString());
      this.socket = socket;
      socket.onopen = () => {
        if (this.closed) return;
        socket.send(
          JSON.stringify({ type: "authenticate", access_token: token }),
        );
        socket.send(
          JSON.stringify({
            type: "session.start",
            persona_id: persona,
            output,
          }),
        );
      };
      socket.onmessage = (message) => {
        if (this.closed || this.socket !== socket) return;
        try {
          const raw = String(message.data);
          if (raw.length > 600000) throw new Error();
          const event = JSON.parse(raw);
          if (
            event.type === "session.error" &&
            event.code === "provider_configuration_missing" &&
            Object.keys(event).length === 2
          ) {
            reject(new Error("provider_configuration_missing"));
            return;
          }
          if (
            event.type === "session.ready" &&
            event.protocol_version === 3 &&
            event.output === output
          ) {
            this.pongAt = Date.now();
            resolve();
            return;
          }
          if (event.type === "pong" && Object.keys(event).length === 1) {
            this.pongAt = Date.now();
            return;
          }
          if (!validateFoundationEvent(event)) throw new Error();
          this.onEvent(event);
        } catch {
          this.onError("backend_protocol_invalid");
        }
      };
      socket.onerror = () => {
        if (!this.closed && this.socket === socket) {
          reject(new Error("backend_connection_failed"));
          this.onError("backend_connection_failed");
        }
      };
      socket.onclose = () => {
        if (!this.closed && this.socket === socket) {
          reject(new Error("backend_disconnected"));
          this.onError("backend_disconnected");
        }
      };
    });
    try {
      await bounded(ready, deadlines.connection, "backend_readiness_timeout");
    } catch (error) {
      this.close();
      throw error;
    }
    if (this.closed) throw new Error("backend_cancelled");
    this.heartbeat = setInterval(() => {
      if (Date.now() - this.pongAt > 45000) {
        this.onError("backend_liveness_timeout");
        return;
      }
      try {
        this.send({ type: "ping" });
      } catch {
        this.onError("backend_disconnected");
      }
    }, 15000);
  }
  request(
    identity: TurnIdentity,
    transcript: string,
    history: ConversationMessage[],
    mode: "voice" | "text",
    speak: boolean,
    response?: string,
    persistence?: { conversation_id: string; turn_key: string },
  ) {
    this.send({
      type: response === undefined ? "user_turn" : "audio_retry",
      ...identity,
      transcript,
      history,
      mode,
      speak,
      ...(response === undefined ? {} : { response }),
      ...persistence,
    });
  }
  cancel(generation: number) {
    try {
      this.send({ type: "cancel", generation_id: generation });
    } catch {}
  }
  contextResponse(identity: TurnIdentity, request_id: string, result: LocationReply) {
    this.send({ type: "context.result", ...identity, request_id, result });
  }
  ackPlaces(identity: TurnIdentity, refs: string[]) {
    this.send({ type: "tool.references", ...identity, refs });
  }
  ack(generation: number, sequence: number) {
    this.send({
      type: "audio.ack",
      generation_id: generation,
      audio_sequence: sequence,
    });
  }
  close() {
    this.closed = true;
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = null;
    const socket = this.socket;
    this.socket = null;
    if (socket && socket.readyState < WebSocket.CLOSING) {
      try {
        socket.close(1000);
      } catch {}
    }
  }
  private send(event: object) {
    if (this.closed || this.socket?.readyState !== WebSocket.OPEN)
      throw new Error("backend_not_ready");
    if (this.socket.bufferedAmount > 65536) throw new Error("backend_backlog");
    this.socket.send(JSON.stringify(event));
  }
}
