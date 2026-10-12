import { authenticatedFetch } from "../privateAccess";
import { API_BASE_URL } from "../apiConfig";
import { arrayBufferToBase64, scribePcmFormat } from "./pcm";
import { bounded, deadlines } from "./foundationConfig";

export type RecognitionFinal = {
  text: string;
  sequence: number;
  manualSequence: number | null;
  lastWordEndSeconds: number;
  nextPartial?: string;
};
export type RecognitionHandlers = {
  partial: (text: string) => void;
  final: (result: RecognitionFinal) => void;
  error: (reason: string) => void;
};
function wordsIn(text: string) {
  return (
    text
      .toLowerCase()
      .match(/[a-z0-9']+/g)
      ?.join(" ") ?? ""
  );
}
export function validateRecognitionFinal(
  text: unknown,
  words: unknown,
  audioSeconds: number,
  nonzeroAudio: boolean,
) {
  if (
    typeof text !== "string" ||
    text.length > 2000 ||
    !text.trim() ||
    !Array.isArray(words) ||
    words.length > 1000 ||
    !nonzeroAudio
  )
    return null;
  const spoken = words.filter((w) => w && w.type === "word");
  if (!spoken.length) return null;
  let end = 0;
  for (const word of spoken) {
    if (
      typeof word.text !== "string" ||
      !Number.isFinite(word.start) ||
      !Number.isFinite(word.end) ||
      word.start < 0 ||
      word.end <= word.start ||
      word.start < end - 0.05 ||
      word.end > audioSeconds + 0.5
    )
      return null;
    end = word.end;
  }
  // Never truncate late text or special-case numbers: reject an unsupported final
  // as a whole. Timing is provider evidence, not a guarantee against hallucination.
  if (wordsIn(spoken.map((w) => w.text).join(" ")) !== wordsIn(text))
    return null;
  return end;
}
export class FoundationScribeClient {
  private socket: WebSocket | null = null;
  private ready = false;
  private closed = false;
  private pendingAudio = new Uint8Array(0);
  private sentBytes = 0;
  private nonzero = false;
  private finalSequence = 0;
  private manualSequence: number | null = null;
  private provisional: {
    text: string;
    sequence: number;
    manualSequence: number | null;
    nextPartial?: string;
    nonzero: boolean;
  } | null = null;
  private lastPartial = "";
  private ignoredEmptyFinal = false;
  private tokenAbort: AbortController | null = null;
  private finalTimer: ReturnType<typeof setTimeout> | null = null;
  private commitTimer: ReturnType<typeof setTimeout> | null = null;
  private progressTimer: ReturnType<typeof setInterval> | null = null;
  private providerAt = 0;
  constructor(
    private readonly rate: number,
    private readonly handlers: RecognitionHandlers,
  ) {}
  async connect() {
    const abort = new AbortController();
    this.tokenAbort = abort;
    let token: string;
    try {
      token = await bounded(
        (async () => {
          const response = await authenticatedFetch(
            `${API_BASE_URL}/voice/v2/scribe-token`,
            { method: "POST", signal: abort.signal },
          );
          if (!response.ok) throw new Error("scribe_token_failed");
          const result = await response.json();
          if (typeof result.token !== "string" || !result.token)
            throw new Error("scribe_token_invalid");
          return result.token as string;
        })(),
        deadlines.token,
        "scribe_token_timeout",
      );
    } finally {
      abort.abort();
      this.tokenAbort = null;
    }
    if (this.closed) throw new Error("scribe_cancelled");
    const query = new URLSearchParams({
      model_id: "scribe_v2_realtime",
      token,
      audio_format: scribePcmFormat(this.rate),
      language_code: "eng",
      commit_strategy: "vad",
      vad_silence_threshold_secs: "0.5",
      vad_threshold: "0.4",
      min_speech_duration_ms: "100",
      min_silence_duration_ms: "100",
      include_timestamps: "true",
      keepalive_interval_ms: "1000",
    });
    const readiness = new Promise<void>((resolve, reject) => {
      const socket = new WebSocket(
        `wss://api.elevenlabs.io/v1/speech-to-text/realtime?${query}`,
      );
      this.socket = socket;
      socket.onmessage = (message) => {
        if (this.closed || this.socket !== socket) return;
        try {
          const raw = String(message.data);
          if (raw.length > 65536) throw new Error();
          const e = JSON.parse(raw);
          this.providerAt = Date.now();
          if (e.message_type === "session_started") {
            if (
              e.config &&
              ((e.config.commit_strategy &&
                e.config.commit_strategy !== "vad") ||
                (e.config.sample_rate && e.config.sample_rate !== this.rate))
            )
              throw new Error();
            this.ready = true;
            resolve();
            return;
          }
          if (e.message_type === "partial_transcript") {
            if (typeof e.text !== "string" || e.text.length > 2000)
              throw new Error();
            this.lastPartial = e.text;
            if (this.provisional && e.text.trim())
              this.provisional.nextPartial = e.text;
            this.handlers.partial(e.text);
            return;
          }
          if (e.message_type === "committed_transcript") {
            if (
              this.provisional ||
              typeof e.text !== "string" ||
              e.text.length > 2000
            )
              throw new Error();
            if (this.commitTimer) clearTimeout(this.commitTimer);
            this.commitTimer = null;
            if (!e.text.trim()) {
              const uncertain =
                this.manualSequence !== null ||
                Boolean(this.lastPartial.trim());
              this.manualSequence = null;
              this.lastPartial = "";
              this.ignoredEmptyFinal = !uncertain;
              if (uncertain) this.handlers.error("recognition_uncertain");
              return;
            }
            this.provisional = {
              text: e.text,
              sequence: ++this.finalSequence,
              manualSequence: this.manualSequence,
              nonzero: this.nonzero,
            };
            this.ignoredEmptyFinal = false;
            this.nonzero = false;
            this.lastPartial = "";
            this.manualSequence = null;
            this.finalTimer = setTimeout(
              () => this.handlers.error("scribe_timestamps_timeout"),
              deadlines.sttFinal,
            );
            return;
          }
          if (e.message_type === "committed_transcript_with_timestamps") {
            if (
              this.ignoredEmptyFinal &&
              e.text === "" &&
              Array.isArray(e.words) &&
              e.words.length === 0
            ) {
              this.ignoredEmptyFinal = false;
              return;
            }
            const pending = this.provisional;
            if (!pending || e.text !== pending.text) throw new Error();
            const lastEnd = validateRecognitionFinal(
              e.text,
              e.words,
              this.sentBytes / 2 / this.rate,
              pending.nonzero,
            );
            if (this.finalTimer) clearTimeout(this.finalTimer);
            this.finalTimer = null;
            this.provisional = null;
            if (lastEnd === null) {
              this.handlers.error("recognition_uncertain");
              return;
            }
            this.handlers.final({
              text: pending.text.trim(),
              sequence: pending.sequence,
              manualSequence: pending.manualSequence,
              lastWordEndSeconds: lastEnd,
              ...(pending.nextPartial
                ? { nextPartial: pending.nextPartial }
                : {}),
            });
            return;
          }
          if (typeof e.message_type !== "string") throw new Error();
          if (e.message_type === "warning") return;
          // Provider errors have several names. Treat documented non-transcript
          // terminal messages as failure; never expose their raw detail.
          if (
            e.error ||
            /error|exceeded|exhausted|limited|overflow|throttled|terms/.test(
              e.message_type,
            )
          ) {
            reject(new Error("scribe_provider_failed"));
            this.handlers.error("scribe_provider_failed");
          }
        } catch {
          reject(new Error("scribe_protocol_invalid"));
          this.handlers.error("scribe_protocol_invalid");
        }
      };
      socket.onerror = () => {
        if (!this.closed) {
          reject(new Error("scribe_connection_failed"));
          this.handlers.error("scribe_connection_failed");
        }
      };
      socket.onclose = () => {
        if (!this.closed) {
          this.ready = false;
          reject(new Error("scribe_disconnected"));
          this.handlers.error("scribe_disconnected");
        }
      };
    });
    try {
      await bounded(
        readiness,
        deadlines.connection,
        "scribe_readiness_timeout",
      );
    } catch (error) {
      this.close();
      throw error;
    }
    if (this.closed) throw new Error("scribe_cancelled");
    this.progressTimer = setInterval(() => {
      if (
        !this.closed &&
        this.ready &&
        Date.now() - this.providerAt > deadlines.recognitionLiveness
      )
        this.handlers.error("scribe_progress_timeout");
    }, 1000);
  }
  send(pcm: Uint8Array) {
    if (
      !this.ready ||
      this.closed ||
      this.socket?.readyState !== WebSocket.OPEN
    )
      throw new Error("scribe_not_ready");
    if (this.socket.bufferedAmount > this.rate * 2 * 0.5)
      throw new Error("scribe_audio_backlog");
    if (pcm.byteLength > this.rate * 2 || pcm.byteLength % 2)
      throw new Error("capture_chunk_invalid");
    const combined = new Uint8Array(this.pendingAudio.length + pcm.length);
    combined.set(this.pendingAudio);
    combined.set(pcm, this.pendingAudio.length);
    this.pendingAudio = combined;
    if (combined.length > this.rate * 2 * 0.4)
      throw new Error("scribe_pending_audio_bound");
    const chunkBytes = Math.round(this.rate * 2 * 0.1);
    while (this.pendingAudio.length >= chunkBytes) {
      const chunk = this.pendingAudio.slice(0, chunkBytes);
      this.pendingAudio = this.pendingAudio.slice(chunkBytes);
      this.transmit(chunk, false);
    }
  }
  commitPending() {
    return this.manualSequence !== null || this.provisional !== null;
  }
  commit(sequence: number) {
    if (this.commitPending())
      throw new Error("scribe_commit_pending");
    if (!this.ready || this.closed) throw new Error("scribe_not_ready");
    this.manualSequence = sequence;
    this.transmit(this.pendingAudio, true);
    this.pendingAudio = new Uint8Array(0);
    this.commitTimer = setTimeout(
      () => this.handlers.error("scribe_final_timeout"),
      deadlines.sttFinal,
    );
  }
  private transmit(pcm: Uint8Array, commit: boolean) {
    if (this.socket?.readyState !== WebSocket.OPEN)
      throw new Error("scribe_not_ready");
    this.sentBytes += pcm.length;
    if (!this.nonzero) this.nonzero = pcm.some((v) => v !== 0);
    this.socket.send(
      JSON.stringify({
        message_type: "input_audio_chunk",
        audio_base_64: arrayBufferToBase64(pcm.buffer),
        sample_rate: this.rate,
        commit,
      }),
    );
  }
  close() {
    this.closed = true;
    this.ready = false;
    this.tokenAbort?.abort();
    for (const timer of [this.finalTimer, this.commitTimer])
      if (timer) clearTimeout(timer);
    if (this.progressTimer) clearInterval(this.progressTimer);
    this.progressTimer = null;
    this.finalTimer = null;
    this.commitTimer = null;
    this.provisional = null;
    this.manualSequence = null;
    this.pendingAudio = new Uint8Array(0);
    const socket = this.socket;
    this.socket = null;
    if (socket && socket.readyState < WebSocket.CLOSING) {
      try {
        socket.close(1000);
      } catch {}
    }
  }
  diagnostic() {
    return {
      ready: this.ready,
      sent_audio_ms: (this.sentBytes / 2 / this.rate) * 1000,
      pending_audio_bytes: this.pendingAudio.length,
      socket_buffered_bytes: this.socket?.bufferedAmount ?? 0,
      commit_pending: this.commitPending(),
      endpoint_authority: "provider_vad",
    };
  }
}
