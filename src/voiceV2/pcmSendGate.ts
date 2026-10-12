import type { AudioActivity } from './activityDetector';

export type PcmSendGateConfig = {
  trailingSilenceMs: number;
  preRollMs: number;
};

export const DEFAULT_PCM_SEND_GATE_CONFIG: PcmSendGateConfig = {
  trailingSilenceMs: 240,
  preRollMs: 200,
};

export type PcmTransportMetrics = {
  pcmFramesReceived: number;
  pcmFramesSentToScribe: number;
  pcmFramesGatedForSilence: number;
  prerollFramesFlushed: number;
  silenceGatingStartedMs: number | null;
  speechResumedAfterGate: number;
};

export type PcmSendGateState = {
  silenceStartedAtMs: number | null;
  gated: boolean;
  preRoll: readonly Uint8Array[];
  preRollBytes: number;
  metrics: PcmTransportMetrics;
};

export type PcmSendGateObservation = {
  activity: AudioActivity;
  timestampMs: number;
  sampleRate: number;
  pcm: Uint8Array;
};

export function createPcmSendGateState(): PcmSendGateState {
  return {
    silenceStartedAtMs: null,
    gated: false,
    preRoll: [],
    preRollBytes: 0,
    metrics: {
      pcmFramesReceived: 0,
      pcmFramesSentToScribe: 0,
      pcmFramesGatedForSilence: 0,
      prerollFramesFlushed: 0,
      silenceGatingStartedMs: null,
      speechResumedAfterGate: 0,
    },
  };
}

function appendBoundedPreRoll(
  current: readonly Uint8Array[],
  incoming: Uint8Array,
  sampleRate: number,
  preRollMs: number,
) {
  const maxBytes = Math.max(0, Math.round(sampleRate * 2 * preRollMs / 1_000));
  if (maxBytes === 0 || incoming.byteLength === 0) {
    return { chunks: [] as Uint8Array[], bytes: 0 };
  }
  const chunks = [...current, incoming];
  let bytes = chunks.reduce((total, chunk) => total + chunk.byteLength, 0);
  while (chunks.length > 1 && bytes > maxBytes) {
    bytes -= chunks.shift()!.byteLength;
  }
  if (bytes > maxBytes) {
    const newest = chunks[0];
    chunks[0] = newest.slice(newest.byteLength - maxBytes);
    bytes = maxBytes;
  }
  return { chunks, bytes };
}

export function routePcmFrame(
  current: PcmSendGateState,
  observation: PcmSendGateObservation,
  config = DEFAULT_PCM_SEND_GATE_CONFIG,
): { state: PcmSendGateState; chunksToSend: readonly Uint8Array[] } {
  const state: PcmSendGateState = {
    ...current,
    preRoll: [...current.preRoll],
    metrics: {
      ...current.metrics,
      pcmFramesReceived: current.metrics.pcmFramesReceived + 1,
    },
  };
  const send = (chunks: readonly Uint8Array[]) => {
    state.metrics.pcmFramesSentToScribe += chunks.length;
    return { state, chunksToSend: chunks };
  };
  const holdForPreRoll = (countAsGated: boolean) => {
    const buffered = appendBoundedPreRoll(
      state.preRoll,
      observation.pcm,
      observation.sampleRate,
      config.preRollMs,
    );
    state.preRoll = buffered.chunks;
    state.preRollBytes = buffered.bytes;
    if (countAsGated) state.metrics.pcmFramesGatedForSilence += 1;
    return { state, chunksToSend: [] as Uint8Array[] };
  };

  if (observation.activity === 'SPEECH_STARTED') {
    const preRoll = state.preRoll;
    if (state.gated) state.metrics.speechResumedAfterGate += 1;
    state.metrics.prerollFramesFlushed += preRoll.length;
    state.silenceStartedAtMs = null;
    state.gated = false;
    state.preRoll = [];
    state.preRollBytes = 0;
    return send([...preRoll, observation.pcm]);
  }

  if (observation.activity === 'SPEECH_CONTINUES') {
    state.silenceStartedAtMs = null;
    state.gated = false;
    state.preRoll = [];
    state.preRollBytes = 0;
    return send([observation.pcm]);
  }

  if (observation.activity === 'SILENCE_STARTED') {
    state.silenceStartedAtMs = observation.timestampMs;
    state.gated = false;
    state.preRoll = [];
    state.preRollBytes = 0;
    return send([observation.pcm]);
  }

  if (observation.activity === 'SILENCE_CONTINUES') {
    state.silenceStartedAtMs ??= observation.timestampMs;
    const silenceMs = observation.timestampMs - state.silenceStartedAtMs;
    if (silenceMs < config.trailingSilenceMs) return send([observation.pcm]);
    if (!state.gated) {
      state.gated = true;
      state.metrics.silenceGatingStartedMs ??= observation.timestampMs;
    }
    return holdForPreRoll(true);
  }

  return holdForPreRoll(state.gated);
}

export function pcmTransportDiagnosticMetrics(state: PcmSendGateState) {
  return {
    pcm_frames_received: state.metrics.pcmFramesReceived,
    pcm_frames_sent_to_scribe: state.metrics.pcmFramesSentToScribe,
    pcm_frames_gated_for_silence: state.metrics.pcmFramesGatedForSilence,
    preroll_frames_flushed: state.metrics.prerollFramesFlushed,
    silence_gating_started_ms: state.metrics.silenceGatingStartedMs,
    speech_resumed_after_gate: state.metrics.speechResumedAfterGate,
  };
}
