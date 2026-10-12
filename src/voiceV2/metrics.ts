export type VoiceV2MetricEvent =
  | 'mic_stream_started'
  | 'speech_started'
  | 'last_speech_observed'
  | 'first_stt_partial'
  | 'last_stt_partial_change'
  | 'turn_commit_decided'
  | 'stt_commit_sent'
  | 'committed_transcript_received'
  | 'llm_request_started'
  | 'llm_first_delta'
  | 'llm_completed'
  | 'tts_first_text_sent'
  | 'tts_first_audio_received'
  | 'audio_stream_ready'
  | 'playback_started';

export type TurnQualityCounters = {
  prematureCommits: number;
  lateContinuations: number;
  resumeAfterCommit: number;
  commitDelayTotalMs: number;
  commitCount: number;
  falseSpeechStarts: number;
  reopenedTurns: number;
  interruptions: number;
};

export function createTurnQualityCounters(): TurnQualityCounters {
  return {
    prematureCommits: 0,
    lateContinuations: 0,
    resumeAfterCommit: 0,
    commitDelayTotalMs: 0,
    commitCount: 0,
    falseSpeechStarts: 0,
    reopenedTurns: 0,
    interruptions: 0,
  };
}

export class VoiceV2LatencyTrace {
  private readonly events = new Map<VoiceV2MetricEvent, number>();

  beginTurn() {
    const microphoneStartedAt = this.events.get('mic_stream_started');
    this.events.clear();
    if (microphoneStartedAt !== undefined) {
      this.events.set('mic_stream_started', microphoneStartedAt);
    }
  }

  mark(event: VoiceV2MetricEvent, timestampMs = performance.now(), replace = false) {
    if (
      replace ||
      !this.events.has(event) ||
      event === 'last_speech_observed' ||
      event === 'last_stt_partial_change'
    ) {
      this.events.set(event, timestampMs);
    }
  }

  snapshot() {
    const duration = (start: VoiceV2MetricEvent, end: VoiceV2MetricEvent) => {
      const startAt = this.events.get(start);
      const endAt = this.events.get(end);
      return startAt === undefined || endAt === undefined ? null : Math.max(0, endAt - startAt);
    };
    return {
      // Metadata only: no transcript, prompt, response text, audio, or key data.
      turn_commit_delay_ms: duration('last_speech_observed', 'turn_commit_decided'),
      stt_first_partial_latency_ms: duration('speech_started', 'first_stt_partial'),
      stt_commit_finalize_ms: duration('stt_commit_sent', 'committed_transcript_received'),
      turn_commit_to_request_ms: duration('turn_commit_decided', 'llm_request_started'),
      llm_ttft_ms: duration('llm_request_started', 'llm_first_delta'),
      llm_total_ms: duration('llm_request_started', 'llm_completed'),
      tts_first_byte_ms: duration('tts_first_text_sent', 'tts_first_audio_received'),
      tts_first_audio_received: this.events.has('tts_first_audio_received'),
      audio_stream_ready: this.events.has('audio_stream_ready'),
      playback_started: this.events.has('playback_started'),
      post_commit_ttfa_ms: duration('turn_commit_decided', 'playback_started'),
      ttfa_ms: duration('last_speech_observed', 'playback_started'),
    };
  }
}
