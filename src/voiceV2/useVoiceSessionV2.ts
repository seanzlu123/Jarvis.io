import { useEffect, useRef, useState } from 'react';
import type { AudioStreamBuffer } from 'expo-audio';

import { createConversationMemory } from '../conversationMemory';
import type { VoicePersonaId } from '../voicePersonas';
import {
  createActivityDiagnosticState,
  createActivityDetectorState,
  observeActivityDiagnostic,
  observePcmActivity,
} from './activityDetector';
import { AudioOutputManager } from './audioOutputManager';
import { saveWebSocketAudioSegment } from './audioSegmentTransport';
import {
  BackendVoiceClient,
  resolveVoiceAudioUrl,
  type VoiceServerEvent,
} from './backendVoiceClient';
import { createTurnQualityCounters, VoiceV2LatencyTrace } from './metrics';
import { downmixInt16Pcm, normalizeScribePcm, scribeSampleRate } from './pcm';
import {
  createPcmSendGateState,
  pcmTransportDiagnosticMetrics,
  routePcmFrame,
} from './pcmSendGate';
import {
  ScribeRealtimeClient,
  fetchScribeSingleUseToken,
} from './scribeRealtimeClient';
import {
  displayStateForV2,
  transitionVoiceSessionV2,
  type VoiceSessionV2Event,
  type VoiceSessionV2State,
} from './sessionMachine';
import {
  armForNextTurn,
  createTurnManagerState,
  markTurnCommitted,
  observeTurn,
  type TurnManagerAction,
} from './turnManager';
import {
  preparePersistentDuplexPlayback,
  useRealtimeMicrophone,
} from './useRealtimeMicrophone';

const ALLOW_UNVERIFIED_BARGE_IN =
  __DEV__ && process.env.EXPO_PUBLIC_V2_ALLOW_UNVERIFIED_BARGE_IN === 'true';

function logAudioDiagnostic(stage: string, metadata: Record<string, unknown>) {
  if (!__DEV__) return;
  console.info('[voice-v2:audio]', { stage, ...metadata });
}

export function useVoiceSessionV2(personaId: VoicePersonaId) {
  const [sessionState, setSessionState] = useState<VoiceSessionV2State>('IDLE');
  const [partialTranscript, setPartialTranscript] = useState('');
  const [transcript, setTranscript] = useState('');
  const [assistantText, setAssistantText] = useState('');
  const [error, setError] = useState('');
  const [probableSpeechDuringPlayback, setProbableSpeechDuringPlayback] = useState(false);

  const sessionStateRef = useRef<VoiceSessionV2State>('IDLE');
  const activityRef = useRef(createActivityDetectorState());
  const activityDiagnosticRef = useRef(createActivityDiagnosticState());
  const pcmSendGateRef = useRef(createPcmSendGateState());
  const turnManagerRef = useRef(createTurnManagerState());
  const memoryRef = useRef(createConversationMemory());
  const qualityRef = useRef(createTurnQualityCounters());
  const traceRef = useRef(new VoiceV2LatencyTrace());
  const scribeRef = useRef<ScribeRealtimeClient | null>(null);
  const scribeTokenRef = useRef<string | null>(null);
  const scribeSampleRateRef = useRef<number | null>(null);
  const backendRef = useRef<BackendVoiceClient | null>(null);
  const startAttemptRef = useRef(0);
  const turnIdRef = useRef(0);
  const generationIdRef = useRef(0);
  const assistantTextRef = useRef('');
  const committedPrefixRef = useRef('');
  const awaitingCommittedPrefixRef = useRef(false);
  const partialTranscriptRef = useRef('');
  const lastPcmTimestampMsRef = useRef(0);
  const serverMetricsRef = useRef<Record<string, number | null>>({});
  const commitDiagnosticRef = useRef<{
    completionClass: 'COMPLETE' | 'NEUTRAL' | 'LIKELY_INCOMPLETE';
    thresholdMs: number;
    reason: 'adaptive_threshold' | 'hard_max' | 'manual';
  }>({ completionClass: 'NEUTRAL', thresholdMs: 0, reason: 'manual' });

  function transition(event: VoiceSessionV2Event) {
    const next = transitionVoiceSessionV2(sessionStateRef.current, event);
    sessionStateRef.current = next;
    setSessionState(next);
  }

  function isCurrent(turnId: number, generationId: number) {
    return turnId === turnIdRef.current && generationId === generationIdRef.current;
  }

  function fail(message: string, failureStage = 'session_error') {
    logTurnDiagnostics(failureStage);
    stopInternal();
    setError(message);
    transition('FAIL');
  }

  function logTurnDiagnostics(failureStage?: string) {
    const quality = qualityRef.current;
    const turn = turnManagerRef.current;
    console.info('[voice-v2:turn-metrics]', {
      ...traceRef.current.snapshot(),
      ...serverMetricsRef.current,
      ...pcmTransportDiagnosticMetrics(pcmSendGateRef.current),
      completion_class: commitDiagnosticRef.current.completionClass,
      adaptive_threshold_ms: commitDiagnosticRef.current.thresholdMs,
      commit_reason: commitDiagnosticRef.current.reason,
      premature_commits: quality.prematureCommits,
      late_continuations: quality.lateContinuations,
      resume_after_commit: quality.resumeAfterCommit,
      average_commit_delay_ms:
        quality.commitCount > 0
          ? Math.round((quality.commitDelayTotalMs / quality.commitCount) * 10) / 10
          : null,
      false_speech_starts: quality.falseSpeechStarts,
      reopened_turns: quality.reopenedTurns,
      interruptions: quality.interruptions,
      last_real_speech_at_ms: turn.lastRealSpeechAtMs,
      silence_duration_ms:
        turn.silenceStartedAtMs === null
          ? null
          : Math.max(0, lastPcmTimestampMsRef.current - turn.silenceStartedAtMs),
      transcript_change_after_speech_ms: turn.transcriptChangeAfterSpeechMs,
      suspicious_silence_revision_count: turn.suspiciousSilenceRevisionCount,
      transcript_delta_kind: turn.lastTranscriptDeltaKind,
      failure_stage: failureStage ?? null,
    });
  }

  function finishPlayback(turnId: number, generationId: number) {
    if (!isCurrent(turnId, generationId)) return;
    const response = assistantTextRef.current.trim();
    if (response) memoryRef.current.completeTurn(turnId, response);
    else memoryRef.current.cancelPendingTurn(turnId);
    logTurnDiagnostics();
    // The completed generation must not affect the newly armed turn.
    generationIdRef.current += 1;
    transition('ASSISTANT_DONE');
    turnManagerRef.current = armForNextTurn(turnManagerRef.current);
    activityRef.current = createActivityDetectorState(
      activityRef.current.noiseFloorRms,
    );
    activityDiagnosticRef.current = createActivityDiagnosticState();
    pcmSendGateRef.current = createPcmSendGateState();
    committedPrefixRef.current = '';
    awaitingCommittedPrefixRef.current = false;
    serverMetricsRef.current = {};
    partialTranscriptRef.current = '';
    setPartialTranscript('');
    setProbableSpeechDuringPlayback(false);
  }

  const outputRef = useRef<AudioOutputManager | null>(null);
  if (!outputRef.current) {
    outputRef.current = new AudioOutputManager({
      beforePlayback: async ({ turnId, generationId, segmentId, queueLength }) => {
        logAudioDiagnostic('duplex_mode_reapply_started', {
          turn_id: turnId,
          generation_id: generationId,
          segment_id: segmentId,
          queue_length: queueLength,
        });
        await preparePersistentDuplexPlayback();
        logAudioDiagnostic('duplex_mode_reapplied', {
          turn_id: turnId,
          generation_id: generationId,
          segment_id: segmentId,
          queue_length: queueLength,
          allows_recording: true,
          route_preference: 'speaker',
        });
      },
      onPlaybackStarted: (turnId, generationId) => {
        if (!isCurrent(turnId, generationId)) return;
        traceRef.current.mark('playback_started');
        transition('PLAYBACK_STARTED');
      },
      onTurnPlaybackComplete: finishPlayback,
      onError: (message, failureStage) => fail(message, failureStage),
    });
  }

  function cancelActiveTurn(
    reason: 'late_continuation' | 'stop' | 'interruption' | 'superseded',
  ) {
    const cancelledTurnId = turnIdRef.current;
    const cancelledGenerationId = generationIdRef.current;
    if (cancelledTurnId && cancelledGenerationId) {
      try {
        backendRef.current?.cancelTurn(
          cancelledTurnId,
          cancelledGenerationId,
          reason,
        );
      } catch {
        // Closing the session is already a stronger cancellation boundary.
      }
    }
    logTurnDiagnostics(`cancel_${reason}`);
    outputRef.current?.cancel(reason);
    memoryRef.current.cancelPendingTurn(cancelledTurnId || undefined);
    // A final server event may already be in flight when cancel_turn arrives.
    // Advance the client generation immediately so that event is stale here.
    if (cancelledGenerationId) generationIdRef.current += 1;
  }

  function reopenCommittedTurn() {
    const priorTranscript = committedPrefixRef.current || transcript.trim();
    committedPrefixRef.current = priorTranscript;
    qualityRef.current.prematureCommits += 1;
    qualityRef.current.lateContinuations += 1;
    qualityRef.current.resumeAfterCommit += 1;
    qualityRef.current.reopenedTurns += 1;
    cancelActiveTurn('late_continuation');
    assistantTextRef.current = '';
    setAssistantText('');
    transition('SPEECH_STARTED');
    transition('RECOVER');
  }

  function reopenCommittingTurn() {
    awaitingCommittedPrefixRef.current = true;
    qualityRef.current.prematureCommits += 1;
    qualityRef.current.lateContinuations += 1;
    qualityRef.current.resumeAfterCommit += 1;
    qualityRef.current.reopenedTurns += 1;
    transition('SPEECH_STARTED');
    transition('RECOVER');
  }

  function handleTurnActions(actions: TurnManagerAction[]) {
    for (const action of actions) {
      if (action.type === 'ENTER_POSSIBLE_END') {
        transition('POSSIBLE_END');
      } else if (action.type === 'RESUME_SPEAKING') {
        transition('SPEECH_RESUMED');
      } else if (action.type === 'REOPEN_COMMITTED_TURN') {
        reopenCommittedTurn();
      } else if (action.type === 'REOPEN_COMMITTING_TURN') {
        reopenCommittingTurn();
      } else if (action.type === 'COMMIT_TURN') {
        commitDiagnosticRef.current = {
          completionClass: action.completionClass,
          thresholdMs: action.thresholdMs,
          reason: action.reason,
        };
        traceRef.current.mark('turn_commit_decided', performance.now(), true);
        const observedDelay = traceRef.current.snapshot().turn_commit_delay_ms;
        qualityRef.current.commitCount += 1;
        qualityRef.current.commitDelayTotalMs += observedDelay ?? action.thresholdMs;
        try {
          scribeRef.current?.commit();
        } catch {
          fail('Realtime speech recognition is not connected.');
          return;
        }
        traceRef.current.mark('stt_commit_sent', performance.now(), true);
        activityRef.current = createActivityDetectorState(
          activityRef.current.noiseFloorRms,
        );
        transition('COMMIT_SENT');
      }
    }
  }

  function ensureScribe(sampleRate: number) {
    if (scribeRef.current) {
      if (scribeSampleRateRef.current !== sampleRate) {
        fail('The microphone PCM format changed during the session.');
      }
      return scribeRef.current;
    }
    const token = scribeTokenRef.current;
    if (!token) return null;
    const client = new ScribeRealtimeClient(token, sampleRate, {
      onPartial: (text) => {
        partialTranscriptRef.current = text;
        setPartialTranscript(text);
        traceRef.current.mark('first_stt_partial');
        if (text.trim() !== turnManagerRef.current.lastPartialTranscript) {
          traceRef.current.mark('last_stt_partial_change');
        }
        const observed = observeTurn(turnManagerRef.current, {
          audioActivity: 'NO_ACTIVITY',
          timestampMs: lastPcmTimestampMsRef.current,
          partialTranscript: text,
          assistantAudioStarted: outputRef.current?.isPlaybackStarted(),
        });
        turnManagerRef.current = observed.state;
      },
      onCommitted: handleCommittedTranscript,
      onError: fail,
    });
    scribeRef.current = client;
    scribeSampleRateRef.current = sampleRate;
    client.connect();
    return client;
  }

  function handleCommittedTranscript(text: string) {
    traceRef.current.mark('committed_transcript_received', performance.now(), true);
    const continuation = text.trim();
    if (awaitingCommittedPrefixRef.current) {
      awaitingCommittedPrefixRef.current = false;
      committedPrefixRef.current = [committedPrefixRef.current, continuation]
        .filter(Boolean)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
      setTranscript(committedPrefixRef.current);
      partialTranscriptRef.current = '';
      setPartialTranscript('');
      return;
    }
    const fullTranscript = [committedPrefixRef.current, continuation]
      .filter(Boolean)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!fullTranscript) {
      qualityRef.current.falseSpeechStarts += 1;
      turnManagerRef.current = armForNextTurn(turnManagerRef.current);
      transition('RECOVER');
      return;
    }

    turnManagerRef.current = markTurnCommitted(turnManagerRef.current);
    committedPrefixRef.current = fullTranscript;
    turnIdRef.current += 1;
    generationIdRef.current += 1;
    const turnId = turnIdRef.current;
    const generationId = generationIdRef.current;
    const memoryTurn = memoryRef.current.beginTurn(turnId, fullTranscript);
    outputRef.current?.beginTurn(turnId, generationId);
    assistantTextRef.current = '';
    serverMetricsRef.current = {};
    setAssistantText('');
    setTranscript(fullTranscript);
    partialTranscriptRef.current = '';
    setPartialTranscript('');
    transition('TRANSCRIPT_COMMITTED');
    traceRef.current.mark('llm_request_started', performance.now(), true);
    const diagnostic = commitDiagnosticRef.current;
    try {
      backendRef.current?.sendUserTurn({
        turnId,
        generationId,
        transcript: fullTranscript,
        history: memoryTurn.history,
        completionClass: diagnostic.completionClass,
        adaptiveThresholdMs: diagnostic.thresholdMs,
        commitReason: diagnostic.reason,
      });
    } catch {
      memoryRef.current.cancelPendingTurn(turnId);
      fail('Jarvis Voice V2 is not connected.');
    }
  }

  function handleServerEvent(event: VoiceServerEvent) {
    if (event.type === 'error') {
      memoryRef.current.cancelPendingTurn(turnIdRef.current || undefined);
      outputRef.current?.cancel();
      logAudioDiagnostic('provider_error', {
        code: event.code,
        failure_stage: event.failure_stage ?? 'provider_error',
        recoverable: event.recoverable,
      });
      fail(event.message, event.failure_stage ?? 'provider_error');
      return;
    }
    if (!('turn_id' in event) || !('generation_id' in event)) return;
    if (!isCurrent(event.turn_id, event.generation_id)) return;

    if (event.type === 'assistant.generation_started') {
      traceRef.current.mark('llm_request_started');
    } else if (event.type === 'assistant.text.delta') {
      traceRef.current.mark('llm_first_delta');
      assistantTextRef.current += event.delta;
      setAssistantText(assistantTextRef.current);
    } else if (event.type === 'assistant.text.done') {
      traceRef.current.mark('llm_completed');
    } else if (event.type === 'assistant.audio_stream_ready') {
      traceRef.current.mark('tts_first_audio_received');
      traceRef.current.mark('audio_stream_ready');
      transition('AUDIO_READY');
      const resolvedAudioUrl = resolveVoiceAudioUrl(event.audio_url);
      logAudioDiagnostic('audio_stream_ready_received', {
        turn_id: event.turn_id,
        generation_id: event.generation_id,
        segment_id: event.segment_id,
      });
      logAudioDiagnostic('audio_url_resolved', {
        turn_id: event.turn_id,
        generation_id: event.generation_id,
        segment_id: event.segment_id,
        is_local_url: resolvedAudioUrl.startsWith('file:'),
      });

      let uri = resolvedAudioUrl;
      let cleanup: (() => void) | undefined;
      let transport = 'https_url';
      if (event.audio_base64 && event.audio_byte_length) {
        try {
          const prepared = saveWebSocketAudioSegment({
            turnId: event.turn_id,
            generationId: event.generation_id,
            segmentId: event.segment_id,
            audioBase64: event.audio_base64,
            audioByteLength: event.audio_byte_length,
          });
          uri = prepared.uri;
          cleanup = prepared.cleanup;
          transport = 'websocket_base64_local_file';
        } catch {
          logAudioDiagnostic('websocket_audio_cache_failed', {
            turn_id: event.turn_id,
            generation_id: event.generation_id,
            segment_id: event.segment_id,
            fallback: 'https_url',
          });
        }
      }
      const enqueued = outputRef.current?.enqueue({
        turnId: event.turn_id,
        generationId: event.generation_id,
        segmentId: event.segment_id,
        uri,
        cleanup,
      });
      logAudioDiagnostic('segment_enqueue_result', {
        turn_id: event.turn_id,
        generation_id: event.generation_id,
        segment_id: event.segment_id,
        transport,
        enqueued: Boolean(enqueued),
      });
    } else if (event.type === 'assistant.done') {
      serverMetricsRef.current = event.metrics;
      outputRef.current?.markServerDone(event.turn_id, event.generation_id);
    }
  }

  function handlePcmBuffer(buffer: AudioStreamBuffer) {
    lastPcmTimestampMsRef.current = buffer.timestamp * 1_000;
    const mono = downmixInt16Pcm(buffer.data, buffer.channels);
    const targetSampleRate = scribeSampleRate(buffer.sampleRate);
    const scribePcm = normalizeScribePcm(buffer, targetSampleRate);
    const assistantIsPlaying = sessionStateRef.current === 'ASSISTANT_SPEAKING';

    const activity = observePcmActivity(
      activityRef.current,
      mono,
      lastPcmTimestampMsRef.current,
    );
    activityRef.current = activity.state;
    const diagnostic = observeActivityDiagnostic(
      activityDiagnosticRef.current,
      activity.activity,
      lastPcmTimestampMsRef.current,
    );
    activityDiagnosticRef.current = diagnostic.state;
    if (__DEV__ && diagnostic.shouldLog) {
      console.info('[voice-v2:activity]', {
        rms: Math.round(activity.rms * 1_000_000) / 1_000_000,
        noise_floor_rms:
          Math.round(activity.state.noiseFloorRms * 1_000_000) / 1_000_000,
        speech_on_threshold:
          Math.round(activity.speechOnThreshold * 1_000_000) / 1_000_000,
        speech_off_threshold:
          Math.round(activity.speechOffThreshold * 1_000_000) / 1_000_000,
        activity: activity.activity,
        is_speaking: activity.state.isSpeaking,
      });
    }
    if (!assistantIsPlaying) {
      const routed = routePcmFrame(pcmSendGateRef.current, {
        activity: activity.activity,
        timestampMs: lastPcmTimestampMsRef.current,
        sampleRate: targetSampleRate,
        pcm: scribePcm,
      });
      pcmSendGateRef.current = routed.state;
      if (routed.chunksToSend.length > 0) {
        const scribe = ensureScribe(targetSampleRate);
        for (const chunk of routed.chunksToSend) scribe?.sendPcm(chunk);
      }
    }
    if (
      activity.activity === 'SPEECH_STARTED' &&
      !assistantIsPlaying &&
      sessionStateRef.current === 'ARMED'
    ) {
      traceRef.current.beginTurn();
    }
    const speech =
      activity.activity === 'SPEECH_STARTED' ||
      activity.activity === 'SPEECH_CONTINUES';
    if (speech) traceRef.current.mark('last_speech_observed');
    if (activity.activity === 'SPEECH_STARTED') {
      traceRef.current.mark('speech_started');
      if (assistantIsPlaying) {
        setProbableSpeechDuringPlayback(true);
        if (!ALLOW_UNVERIFIED_BARGE_IN) return;
        qualityRef.current.interruptions += 1;
        cancelActiveTurn('interruption');
        transition('INTERRUPT');
        turnManagerRef.current = armForNextTurn(turnManagerRef.current);
        transition('RECOVER');
      } else if (sessionStateRef.current === 'ARMED') {
        transition('SPEECH_STARTED');
      }
    }

    if (assistantIsPlaying && !ALLOW_UNVERIFIED_BARGE_IN) return;
    const turnTimestampMs =
      activity.activity === 'SILENCE_STARTED'
        ? activity.state.silenceCandidateAtMs ?? lastPcmTimestampMsRef.current
        : lastPcmTimestampMsRef.current;
    const observed = observeTurn(turnManagerRef.current, {
      audioActivity: activity.activity,
      timestampMs: turnTimestampMs,
      partialTranscript: partialTranscriptRef.current,
      assistantAudioStarted: outputRef.current?.isPlaybackStarted(),
    });
    turnManagerRef.current = observed.state;
    handleTurnActions(observed.actions);
  }

  const microphone = useRealtimeMicrophone(handlePcmBuffer);

  async function start() {
    if (sessionStateRef.current !== 'IDLE' && sessionStateRef.current !== 'ERROR') return;
    const attemptId = startAttemptRef.current + 1;
    startAttemptRef.current = attemptId;
    setError('');
    setProbableSpeechDuringPlayback(false);
    traceRef.current = new VoiceV2LatencyTrace();
    activityDiagnosticRef.current = createActivityDiagnosticState();
    pcmSendGateRef.current = createPcmSendGateState();
    transition('START');
    try {
      const backend = new BackendVoiceClient(handleServerEvent, fail);
      backendRef.current = backend;
      const [token] = await Promise.all([
        fetchScribeSingleUseToken(),
        backend.connect(personaId),
      ]);
      if (attemptId !== startAttemptRef.current) {
        backend.close();
        return;
      }
      scribeTokenRef.current = token;
      await microphone.start();
      if (attemptId !== startAttemptRef.current) {
        microphone.stop();
        backend.close();
        return;
      }
      traceRef.current.mark('mic_stream_started');
    } catch (startError) {
      if (attemptId !== startAttemptRef.current) return;
      fail(startError instanceof Error ? startError.message : 'Voice V2 could not start.');
    }
  }

  function manualCommit() {
    if (
      turnManagerRef.current.phase !== 'USER_SPEAKING' &&
      turnManagerRef.current.phase !== 'POSSIBLE_END'
    ) return;
    commitDiagnosticRef.current = {
      completionClass: 'NEUTRAL',
      thresholdMs: 0,
      reason: 'manual',
    };
    traceRef.current.mark('turn_commit_decided', performance.now(), true);
    const observedDelay = traceRef.current.snapshot().turn_commit_delay_ms;
    qualityRef.current.commitCount += 1;
    qualityRef.current.commitDelayTotalMs += observedDelay ?? 0;
    try {
      scribeRef.current?.commit();
    } catch {
      fail('Realtime speech recognition is not connected.');
      return;
    }
    traceRef.current.mark('stt_commit_sent', performance.now(), true);
    activityRef.current = createActivityDetectorState(
      activityRef.current.noiseFloorRms,
    );
    turnManagerRef.current = { ...turnManagerRef.current, phase: 'COMMITTING' };
    transition('COMMIT_SENT');
  }

  function stopInternal() {
    startAttemptRef.current += 1;
    const cancelledTurnId = turnIdRef.current;
    const cancelledGenerationId = generationIdRef.current;
    if (cancelledTurnId && cancelledGenerationId) {
      try {
        backendRef.current?.cancelTurn(
          cancelledTurnId,
          cancelledGenerationId,
          'stop',
        );
      } catch {
        // Closing the session below is a stronger cancellation boundary.
      }
    }
    outputRef.current?.cancel('stop');
    memoryRef.current.cancelPendingTurn(cancelledTurnId || undefined);
    if (cancelledGenerationId) generationIdRef.current += 1;
    microphone.stop();
    scribeRef.current?.close();
    scribeRef.current = null;
    scribeTokenRef.current = null;
    scribeSampleRateRef.current = null;
    backendRef.current?.close();
    backendRef.current = null;
    turnManagerRef.current = createTurnManagerState();
    activityRef.current = createActivityDetectorState();
    activityDiagnosticRef.current = createActivityDiagnosticState();
    pcmSendGateRef.current = createPcmSendGateState();
    committedPrefixRef.current = '';
    awaitingCommittedPrefixRef.current = false;
    serverMetricsRef.current = {};
    sessionStateRef.current = 'IDLE';
    setSessionState('IDLE');
    partialTranscriptRef.current = '';
    setPartialTranscript('');
    setProbableSpeechDuringPlayback(false);
  }

  function stop() {
    if (sessionStateRef.current !== 'IDLE') logTurnDiagnostics('stop');
    stopInternal();
  }

  useEffect(() => () => stop(), []);

  return {
    sessionState,
    displayState: displayStateForV2(sessionState),
    partialTranscript,
    transcript,
    assistantText,
    error,
    probableSpeechDuringPlayback,
    actualPcmFormat: microphone.actualFormat,
    isPcmSupported: microphone.isSupported,
    isStreaming: microphone.isStreaming,
    unverifiedBargeInEnabled: ALLOW_UNVERIFIED_BARGE_IN,
    start,
    stop,
    manualCommit,
  };
}
