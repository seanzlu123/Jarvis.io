export type TurnIdentity = {
  session_epoch: number;
  utterance_id: number;
  commit_sequence: number;
  generation_id: number;
};
export type SafeEvent = {
  stage: string;
  domain:
    | "client_monotonic"
    | "capture_samples"
    | "server_elapsed"
    | "native_host_seconds"
    | "provider_audio_seconds"
    | "provider_duration";
  time_ms: number;
  value?: number;
};
export class FoundationTrace {
  private events: SafeEvent[] = [];
  private terminal: string | null = null;
  private serverTraceId: string | null = null;
  linkServer(id: string) {
    if (/^[a-f0-9]{32}$/.test(id)) this.serverTraceId ??= id;
  }
  constructor(
    readonly identity: TurnIdentity,
    private readonly now = () => performance.now(),
  ) {}
  mark(
    stage: string,
    domain: SafeEvent["domain"] = "client_monotonic",
    time = this.now(),
    value?: number,
  ) {
    if (this.terminal) return;
    // Preserve first milestones; repeated chunks/progress cannot evict the turn
    // origin. Queue counters are separate diagnostics, not unbounded events.
    if (
      this.events.some(
        (event) => event.stage === stage && event.domain === domain,
      )
    )
      return;
    if (Number.isFinite(time))
      this.events.push({
        stage,
        domain,
        time_ms: time,
        ...(value === undefined ? {} : { value }),
      });
    if (this.events.length > 120) this.events.shift();
  }
  finish(reason: string) {
    if (this.terminal) return null;
    this.mark(`terminal_${reason}`);
    this.terminal = reason;
    return this.snapshot();
  }
  snapshot() {
    const duration = (start: string, end: string) => {
      const a = this.events.find((e) => e.stage === start),
        b = this.events.find((e) => e.stage === end);
      if (!a || !b) return { value_ms: null, reason: "milestone_unavailable" };
      if (a.domain !== b.domain)
        return { value_ms: null, reason: "different_clock_domains" };
      if (b.time_ms < a.time_ms)
        return { value_ms: null, reason: "invalid_event_order" };
      return { value_ms: b.time_ms - a.time_ms, reason: null };
    };
    return {
      identity: { ...this.identity },
      server_trace_id: this.serverTraceId,
      terminal: this.terminal,
      events: [...this.events],
      stt_finalize: duration("stt_commit_sent", "stt_final_received"),
      request_to_player_status: duration(
        "backend_request_sent",
        "player_status_playing",
      ),
      acoustic_ttfa: {
        value_ms: null,
        reason: "physical_acoustic_measurement_required",
      },
      last_voiced_sample: {
        value_ms: null,
        reason: "provider_vad_does_not_expose_voiced_sample_boundary",
      },
    };
  }
}
