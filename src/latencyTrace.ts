import type { EndpointingDecision } from './endpointing';

// Observational only: no timers, state transitions, network calls, or user data.
export const TRACE_HEADER = 'X-Jarvis-Trace-Id';
const TRACE_ID = /^jv-[a-f0-9]{32}$/;
export type LatencyEvent =
  | 'speech_started' | 'last_speech_observed' | 'endpoint_detected'
  | 'recording_finalize_started' | 'recording_finalize_completed'
  | 'stt_request_started' | 'stt_response_received'
  | 'llm_request_started' | 'llm_response_received'
  | 'tts_request_started' | 'tts_audio_received' | 'playback_started';
export type ProviderStage = 'stt' | 'llm' | 'tts';
export type LatencyStage = 'recording_prepare' | 'listening' | 'recording_finalize'
  | 'stt_prepare' | ProviderStage | 'playback_prepare' | 'playback';
export type ErrorCategory = 'operation_error' | 'http_error' | 'invalid_response'
  | 'missing_recording' | 'invalid_recording' | 'playback_error' | 'playback_not_observed';
type Source = 'automatic' | 'manual' | 'verified_barge_in';
type CancelReason = 'stop' | 'unmount' | 'superseded' | 'barge_in';
type TraceClock = { now: () => number; source: 'performance' | 'wall_clock_fallback' };

export function createLatencyClock(): TraceClock {
  // Select one time domain for the whole trace. Never mix device/backend clocks.
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return { now: () => performance.now(), source: 'performance' };
  }
  return { now: () => Date.now(), source: 'wall_clock_fallback' };
}

let sequence = 0;
const instanceId = Array.from({ length: 24 }, () => Math.floor(Math.random() * 16).toString(16)).join('');
function nextTraceId() {
  sequence = (sequence + 1) >>> 0;
  // Ephemeral process randomness + counter, never a user/device identifier.
  return `jv-${instanceId}${sequence.toString(16).padStart(8, '0')}`;
}

const round = (value: number) => Math.round(value * 10) / 10;
export type LatencySummary = {
  schemaVersion: number;
  traceId: string;
  requestId: number;
  status: 'active' | 'completed' | 'failed' | 'cancelled';
  source: Source;
  clock: TraceClock['source'];
  elapsed_ms: number;
  failedStage?: LatencyStage;
  errorCategory?: ErrorCategory;
  cancelReason?: CancelReason;
  events_ms: Partial<Record<LatencyEvent, number>>;
  endpoint_delay_ms: number | null;
  recording_finalize_ms: number | null;
  stt_roundtrip_ms: number | null;
  llm_roundtrip_ms: number | null;
  tts_roundtrip_ms: number | null;
  audio_start_delay_ms: number | null;
  post_endpoint_ttfa_ms: number | null;
  ttfa_ms: number | null;
} & Partial<Record<`${ProviderStage}_provider_ms`, number>>;

export function logLatencySummary(summary: LatencySummary) {
  // JSON survives Expo CLI forwarding without collapsed object inspection.
  if (typeof __DEV__ !== 'undefined' && __DEV__) {
    console.log('[jarvis:latency] ' + JSON.stringify(summary));
  }
}

export function createLatencyTrace({
  requestId,
  isCurrent,
  source: initialSource = 'automatic',
  clock = createLatencyClock(),
  report = logLatencySummary,
}: {
  requestId: number;
  isCurrent: () => boolean;
  source?: Source;
  clock?: TraceClock;
  report?: (summary: LatencySummary) => void;
}) {
  const traceId = nextTraceId();
  let lastNow = 0;
  function now() {
    try {
      const value = clock.now();
      if (Number.isFinite(value)) lastNow = Math.max(lastNow, value);
    } catch { /* A diagnostic clock must not break a voice turn. */ }
    return lastNow;
  }
  const started = now();
  const events: Partial<Record<LatencyEvent, number>> = {};
  const provider: Partial<Record<`${ProviderStage}_provider_ms`, number>> = {};
  let stage: LatencyStage = 'recording_prepare';
  let source = initialSource;
  let status: 'active' | 'completed' | 'failed' | 'cancelled' = 'active';
  let ended: number | undefined;
  let failedStage: LatencyStage | undefined;
  let errorCategory: ErrorCategory | undefined;
  let cancelReason: CancelReason | undefined;
  function live() {
    try { return status === 'active' && isCurrent(); } catch { return false; }
  }
  function delta(end: LatencyEvent, start: LatencyEvent) {
    const a = events[start];
    const b = events[end];
    return a !== undefined && b !== undefined && b >= a ? round(b - a) : null;
  }
  function snapshot() {
    return {
      schemaVersion: 1, traceId, requestId, status, source, clock: clock.source,
      elapsed_ms: round((ended ?? now()) - started),
      failedStage, errorCategory, cancelReason,
      events_ms: { ...events }, ...provider,
      endpoint_delay_ms: delta('endpoint_detected', 'last_speech_observed'),
      recording_finalize_ms: delta('recording_finalize_completed', 'recording_finalize_started'),
      stt_roundtrip_ms: delta('stt_response_received', 'stt_request_started'),
      llm_roundtrip_ms: delta('llm_response_received', 'llm_request_started'),
      tts_roundtrip_ms: delta('tts_audio_received', 'tts_request_started'),
      audio_start_delay_ms: delta('playback_started', 'tts_audio_received'),
      post_endpoint_ttfa_ms: delta('playback_started', 'endpoint_detected'),
      ttfa_ms: delta('playback_started', 'last_speech_observed'),
    };
  }
  function emit() {
    ended = now();
    try { report(snapshot()); } catch { /* Logging never owns control flow. */ }
  }
  function mark(event: LatencyEvent) {
    if (!live()) return;
    if (event === 'last_speech_observed') {
      // Finalization closes the speech window, even for manual submission.
      if (events.recording_finalize_started !== undefined || events.endpoint_detected !== undefined) return;
    } else if (events[event] !== undefined) return;
    events[event] = now() - started;
  }
  function fail(category: ErrorCategory) {
    if (!live()) return;
    status = 'failed';
    failedStage = stage;
    errorCategory = category;
    emit();
  }
  return {
    requestId, traceId, snapshot, mark, fail,
    stage(next: LatencyStage) { if (live()) stage = next; },
    manual() { if (live()) source = 'manual'; },
    observeSpeech(isSpeech: boolean, decision: EndpointingDecision) {
      if (decision === 'SPEECH_STARTED') mark('speech_started');
      if (isSpeech) mark('last_speech_observed');
      if (decision === 'END_UTTERANCE') mark('endpoint_detected');
    },
    observePlayback(status: { playing: boolean; isBuffering: boolean; currentTime: number }, requireProgress = false) {
      // Native iOS `playing` reflects AVPlayer.timeControlStatus. Web's
      // onplay can precede decoded audio; wait for media progress there.
      if (status.playing && !status.isBuffering && (!requireProgress || status.currentTime > 0)) {
        mark('playback_started');
        if (live()) stage = 'playback';
      }
    },
    headers(): Record<string, string> {
      return live() ? { [TRACE_HEADER]: traceId } : {};
    },
    providerTiming(providerStage: ProviderStage, headers: Pick<Headers, 'get'>) {
      if (!live()) return;
      try {
        // Never trust an unrelated response's timing, or log raw header data.
        const echoedId = headers.get(TRACE_HEADER);
        if (!echoedId || !TRACE_ID.test(echoedId) || echoedId !== traceId) return;
        const timing = headers.get('Server-Timing') ?? '';
        const match = timing.match(new RegExp(`(?:^|,)\\s*${providerStage}_provider;dur=(\\d+(?:\\.\\d+)?)(?:\\s*(?:,|$))`));
        if (!match) return;
        const value = Number(match[1]);
        if (Number.isFinite(value) && value >= 0 && value <= 86_400_000) {
          provider[`${providerStage}_provider_ms`] = round(value);
        }
      } catch { /* A missing/malformed timing header cannot fail audio. */ }
    },
    complete() {
      if (!live()) return;
      if (events.playback_started === undefined) { fail('playback_not_observed'); return; }
      status = 'completed';
      emit();
    },
    cancel(reason: CancelReason) {
      // Stop invalidates ownership FIRST, so cancellation may run while stale.
      if (status !== 'active') return;
      status = 'cancelled';
      cancelReason = reason;
      emit();
    },
  };
}

export type LatencyTrace = ReturnType<typeof createLatencyTrace>;
