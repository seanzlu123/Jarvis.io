import { describe, expect, it } from 'vitest';
import { VoiceV2LatencyTrace } from './metrics';

describe('VoiceV2LatencyTrace', () => {
  it('resets turn events while preserving the real microphone start', () => {
    const trace = new VoiceV2LatencyTrace();
    trace.mark('mic_stream_started', 10);
    trace.mark('speech_started', 20);
    trace.mark('first_stt_partial', 30);
    trace.beginTurn();
    trace.mark('speech_started', 100);
    trace.mark('first_stt_partial', 140);
    expect(trace.snapshot().stt_first_partial_latency_ms).toBe(40);
  });

  it('replaces commit milestones after a recovered false commit', () => {
    const trace = new VoiceV2LatencyTrace();
    trace.mark('last_speech_observed', 100);
    trace.mark('turn_commit_decided', 500, true);
    trace.mark('last_speech_observed', 900);
    trace.mark('turn_commit_decided', 1_200, true);
    expect(trace.snapshot().turn_commit_delay_ms).toBe(300);
  });

  it('exposes milestone presence when playback never starts', () => {
    const trace = new VoiceV2LatencyTrace();
    trace.mark('tts_first_audio_received', 100);
    trace.mark('audio_stream_ready', 110);
    expect(trace.snapshot()).toMatchObject({
      tts_first_audio_received: true,
      audio_stream_ready: true,
      playback_started: false,
      post_commit_ttfa_ms: null,
    });
  });
});
