import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLatencyClock, createLatencyTrace, logLatencySummary, TRACE_HEADER, type LatencyEvent } from './latencyTrace';
import { createEndpointingState, observeEndpointing } from './endpointing';
import { transition, type SessionState } from './sessionMachine';

function harness() {
  let time = 10_000;
  let current = true;
  const report = vi.fn();
  const trace = createLatencyTrace({ requestId: 3, isCurrent: () => current,
    clock: { now: () => time, source: 'performance' }, report });
  return { trace, report, at: (offset: number) => { time = 10_000 + offset; },
    invalidate: () => { current = false; } };
}
afterEach(() => vi.unstubAllGlobals());

describe('voice latency trace', () => {
  it('measures the complete sequence from LAST speech, not endpoint, and emits once at completion', () => {
    const h = harness();
    h.at(100); h.trace.observeSpeech(false, 'WAITING_FOR_SPEECH');
    h.at(200); h.trace.observeSpeech(true, 'SPEECH_STARTED');
    h.at(800); h.trace.observeSpeech(false, 'CONTINUE_UTTERANCE');
    h.at(1000); h.trace.observeSpeech(true, 'CONTINUE_UTTERANCE');
    h.at(1100); h.trace.observeSpeech(false, 'CONTINUE_UTTERANCE');
    h.at(2300); h.trace.observeSpeech(false, 'END_UTTERANCE');
    const events: [LatencyEvent, number][] = [
      ['recording_finalize_started', 2300], ['recording_finalize_completed', 2347],
      ['stt_request_started', 2350], ['stt_response_received', 2760],
      ['llm_request_started', 2761], ['llm_response_received', 3291],
      ['tts_request_started', 3292], ['tts_audio_received', 3612],
    ];
    for (const [event, at] of events) { h.at(at); h.trace.mark(event); }
    h.at(3647); h.trace.observePlayback({ playing: true, isBuffering: false, currentTime: 0.01 });
    h.at(3800); h.trace.observePlayback({ playing: true, isBuffering: false, currentTime: 0.2 });
    expect(h.report).not.toHaveBeenCalled();
    h.at(5000); h.trace.complete(); h.trace.complete(); h.trace.cancel('stop');
    expect(h.report).toHaveBeenCalledOnce();
    const summary = h.report.mock.calls[0][0];
    expect(summary).toMatchObject({ status: 'completed', endpoint_delay_ms: 1300,
      recording_finalize_ms: 47, stt_roundtrip_ms: 410, llm_roundtrip_ms: 530,
      tts_roundtrip_ms: 320, audio_start_delay_ms: 35, ttfa_ms: 2647,
      post_endpoint_ttfa_ms: 1347, elapsed_ms: 5000 });
    const stamps = Object.values(summary.events_ms) as number[];
    expect(stamps).toEqual([...stamps].sort((a, b) => a - b));
    expect(summary.events_ms.last_speech_observed).toBe(1000);
  });

  it('does not treat silence, manual completion, or verified speech without meter evidence as speech end', () => {
    const h = harness();
    h.trace.manual(); h.trace.mark('recording_finalize_started');
    h.trace.mark('recording_finalize_completed'); h.trace.mark('playback_started');
    h.trace.complete();
    expect(h.report.mock.calls[0][0]).toMatchObject({ source: 'manual', ttfa_ms: null,
      endpoint_delay_ms: null, post_endpoint_ttfa_ms: null });
  });

  it('does not count creation, play requests, buffering or web onplay as playback start', () => {
    const h = harness();
    h.trace.observePlayback({ playing: false, isBuffering: false, currentTime: 0 });
    h.trace.observePlayback({ playing: true, isBuffering: true, currentTime: 0 });
    h.trace.observePlayback({ playing: true, isBuffering: false, currentTime: 0 }, true);
    expect(h.trace.snapshot().events_ms.playback_started).toBeUndefined();
    h.at(50); h.trace.observePlayback({ playing: true, isBuffering: false, currentTime: 0.01 }, true);
    expect(h.trace.snapshot().events_ms.playback_started).toBe(50);
  });

  it.each(['stop', 'barge_in', 'unmount', 'superseded'] as const)('invalidates before %s cleanup; stale events cannot emit success', (reason) => {
    const h = harness();
    h.trace.mark('speech_started'); h.invalidate(); h.trace.cancel(reason);
    h.trace.mark('playback_started'); h.trace.complete(); h.trace.fail('operation_error');
    expect(h.report).toHaveBeenCalledOnce();
    expect(h.report.mock.calls[0][0]).toMatchObject({ status: 'cancelled', cancelReason: reason });
    expect(h.trace.snapshot().events_ms.playback_started).toBeUndefined();
    expect(h.trace.headers()).toEqual({});
  });

  it('ignores a stale completion even without an explicit cancellation callback', () => {
    const h = harness(); h.trace.mark('playback_started'); h.invalidate(); h.trace.complete();
    expect(h.report).not.toHaveBeenCalled();
  });

  it('reports a failed stage and available durations without accepting raw error content', () => {
    const h = harness(); h.trace.observeSpeech(true, 'SPEECH_STARTED');
    h.at(1300); h.trace.observeSpeech(false, 'END_UTTERANCE');
    h.trace.stage('stt'); h.trace.mark('stt_request_started');
    h.at(1600); h.trace.fail('http_error'); h.trace.complete();
    expect(h.report).toHaveBeenCalledOnce();
    expect(h.report.mock.calls[0][0]).toMatchObject({ status: 'failed', failedStage: 'stt',
      errorCategory: 'http_error', endpoint_delay_ms: 1300, elapsed_ms: 1600, stt_roundtrip_ms: null });
    expect(JSON.stringify(h.report.mock.calls[0][0])).not.toMatch(/transcript|prompt|responseText|audioUri|apiKey/);
  });

  it('refuses a normal completion when no real playback event was observed', () => {
    const h = harness(); h.trace.stage('playback_prepare'); h.trace.complete();
    expect(h.report.mock.calls[0][0]).toMatchObject({ status: 'failed', errorCategory: 'playback_not_observed' });
  });

  it('correlates all provider metrics by one controlled header; rejects unrelated/malformed data', () => {
    const h = harness();
    expect(h.trace.traceId).toMatch(/^jv-[a-f0-9]{32}$/);
    expect(h.trace.headers()).toEqual({ [TRACE_HEADER]: h.trace.traceId });
    for (const stage of ['stt', 'llm', 'tts'] as const) {
      h.trace.providerTiming(stage, new Headers({ [TRACE_HEADER]: h.trace.traceId,
        'Server-Timing': `${stage}_provider;dur=123.45` }));
    }
    h.trace.providerTiming('stt', new Headers({ [TRACE_HEADER]: 'private-invalid-input', 'Server-Timing': 'stt_provider;dur=900' }));
    h.trace.providerTiming('llm', new Headers({ [TRACE_HEADER]: h.trace.traceId, 'Server-Timing': 'llm_provider;dur=-5' }));
    expect(h.trace.snapshot()).toMatchObject({ stt_provider_ms: 123.5, llm_provider_ms: 123.5, tts_provider_ms: 123.5 });
    expect(harness().trace.traceId).not.toBe(h.trace.traceId);
  });

  it('uses the monotonic clock when available; fallback is labeled and backward jumps cannot invert events', () => {
    vi.stubGlobal('performance', { now: () => 123 });
    expect(createLatencyClock().source).toBe('performance');
    expect(createLatencyClock().now()).toBe(123);
    vi.stubGlobal('performance', undefined);
    expect(createLatencyClock().source).toBe('wall_clock_fallback');
    const h = harness(); h.at(100); h.trace.mark('speech_started');
    h.at(50); h.trace.mark('last_speech_observed');
    expect(h.trace.snapshot().events_ms.last_speech_observed).toBe(100);
  });

  it('logging/clock failures cannot escape into control flow', () => {
    const trace = createLatencyTrace({ requestId: 1, isCurrent: () => true,
      clock: { now: () => { throw new Error('clock failed'); }, source: 'performance' },
      report: () => { throw new Error('logger failed'); } });
    expect(() => { trace.mark('playback_started'); trace.complete(); }).not.toThrow();
  });

  it('has no effect on endpoint or state-machine decisions', () => {
    const h = harness();
    let endpoint = createEndpointingState();
    let session: SessionState = transition('Idle', 'VOICE_SESSION_STARTED');
    for (const [at, isSpeech] of [[0, false], [200, true], [400, false], [650, true], [1000, false], [2200, false]] as const) {
      h.at(at);
      const result = observeEndpointing(endpoint, { observedAtMs: at, isSpeech }, { endOfTurnSilenceMs: 1200 });
      h.trace.observeSpeech(isSpeech, result.decision);
      endpoint = result.state;
      expect(session).toBe('Listening');
    }
    session = transition(session, 'UTTERANCE_CAPTURED'); expect(session).toBe('Processing');
    h.trace.mark('playback_started');
    session = transition(session, 'PLAYBACK_STARTED'); expect(session).toBe('Speaking');
    h.trace.complete();
    session = transition(session, 'VOICE_RESPONSE_FINISHED'); expect(session).toBe('Listening');
  });

  it('logs one JSON summary in development only', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.stubGlobal('__DEV__', true); logLatencySummary(harness().trace.snapshot());
    expect(log).toHaveBeenCalledOnce();
    expect(log.mock.calls[0][0]).toMatch(/^\[jarvis:latency\] \{/);
    vi.stubGlobal('__DEV__', false); logLatencySummary(harness().trace.snapshot());
    expect(log).toHaveBeenCalledOnce(); log.mockRestore();
  });
});
