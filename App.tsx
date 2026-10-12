import { useEffect, useRef, useState } from 'react';
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import {
  AudioModule,
  createAudioPlayer,
  RecordingPresets,
  setAudioModeAsync,
  type AudioPlayer,
  useAudioRecorder,
  useAudioRecorderState,
} from 'expo-audio';
import { File, Paths } from 'expo-file-system';
import { LinearGradient } from 'expo-linear-gradient';

import { classifyAudioMeterReading } from './src/audioMetering';
import { runBargeInControl } from './src/bargeInControl';
import { transition, type SessionState } from './src/sessionMachine';
import {
  createEndpointingState,
  createSpeechStartedEndpointingState,
  observeEndpointing,
} from './src/endpointing';
import type { SpeakerVerificationResult } from './src/speakerVerification';
import {
  discardRecording,
  transcribeRecording,
  verifyRecordingResource,
} from './src/sttClient';
import {
  finalizeRecordingResource,
  type FinalizedRecording,
} from './src/voiceRecordingLifecycle';
import { JarvisBackground } from './src/components/JarvisBackground';
import { VoicePlanet } from './src/components/VoicePlanet';
import { getVoicePersona } from './src/voicePersonas';
import { useReducedMotion } from './src/useReducedMotion';
import { VoiceLabScreen } from './src/screens/VoiceLabScreen';
import { useVoicePreference } from './src/useVoicePreference';
import { createLatencyTrace, type LatencyTrace } from './src/latencyTrace';
import { API_BASE_URL } from './src/apiConfig';
import { createConversationMemory } from './src/conversationMemory';
import { VOICE_ENGINE } from './src/voiceEngine';
import { VoiceV2App } from './src/voiceV2/VoiceV2App';
import { PrivateAccessGate } from './src/PrivateAccessGate';
import { authenticatedFetch } from './src/privateAccess';

const AUDIO_METER_POLL_INTERVAL_MS = 100;
const END_OF_TURN_SILENCE_MS = 1_200;

// Identifies the source of a turn so playback completion chooses the right state.
type TurnKind = 'typed' | 'voice';

// Expo supplies local audio-level readings only while the recorder is active.
const AUTOMATIC_RECORDING_OPTIONS = {
  ...RecordingPresets.HIGH_QUALITY,
  isMeteringEnabled: true,
};

function hasChatResponse(data: unknown): data is { response: string } {
  return (
    typeof data === 'object' &&
    data !== null &&
    'response' in data &&
    typeof data.response === 'string'
  );
}

// This copy is only presentation. Session transitions still live in sessionMachine.ts.
function getHeroCopy(state: SessionState, isRecording: boolean) {
  if (state === 'Listening') {
    return {
      greeting: isRecording ? 'I am listening' : 'Hello Sean',
      headline: isRecording ? 'Take your time.' : 'How can I help\nyou today?',
      status: isRecording ? 'Recording' : 'Tap the waveform to speak',
    };
  }

  if (state === 'Processing') {
    return {
      greeting: 'One moment',
      headline: 'I am thinking\nthis through.',
      status: 'Processing your request',
    };
  }

  if (state === 'Speaking') {
    return {
      greeting: 'Jarvis',
      headline: 'Here is what\nI found.',
      status: 'Speaking',
    };
  }

  return {
    greeting: 'Hello Sean',
    headline: 'How can I help\nyou today?',
    status: '',
  };
}

async function saveAudioForPlayback(
  audioResponse: Response,
  requestId: number,
  trace?: LatencyTrace,
): Promise<{ uri: string; cleanup: () => void }> {
  const audioBlob = await audioResponse.blob();
  trace?.mark('tts_audio_received');

  if (audioBlob.size === 0) {
    trace?.fail('invalid_response');
    throw new Error('The backend returned empty speech audio.');
  }
  trace?.stage('playback_prepare');

  if (Platform.OS === 'web') {
    const uri = URL.createObjectURL(audioBlob);
    return { uri, cleanup: () => URL.revokeObjectURL(uri) };
  }

  const audioFile = new File(Paths.cache, `jarvis-${requestId}.mp3`);
  audioFile.write(new Uint8Array(await audioBlob.arrayBuffer()));

  return {
    uri: audioFile.uri,
    cleanup: () => {
      try {
        audioFile.delete();
      } catch {
        // Cache cleanup is best effort; the OS may clear it later.
      }
    },
  };
}

function VoiceSessionV1App() {
  const { width: viewportWidth } = useWindowDimensions();
  const [screen, setScreen] = useState<'jarvis' | 'voiceLab'>('jarvis');
  const voicePreference = useVoicePreference();
  const reducedMotion = useReducedMotion();
  const activePersona = getVoicePersona(voicePreference.activeId);
  const homePlanetSize = Math.min(viewportWidth - 16, 424);
  const [sessionState, setSessionState] = useState<SessionState>('Idle');
  const [message, setMessage] = useState('');
  const [jarvisResponse, setJarvisResponse] = useState('');
  const [transcript, setTranscript] = useState('');
  const [requestError, setRequestError] = useState('');
  const [isRequestPending, setIsRequestPending] = useState(false);
  const activeRequestId = useRef(0);
  const conversationMemory = useRef(createConversationMemory());
  const activeLatencyTrace = useRef<LatencyTrace | null>(null);
  const activeRequestController = useRef<AbortController | null>(null);
  const activePlayer = useRef<AudioPlayer | null>(null);
  const activeAudioCleanup = useRef<(() => void) | null>(null);
  const activeRecordingId = useRef<number | null>(null);
  const finalizingRecordingId = useRef<number | null>(null);
  const recorderStopPromise = useRef<Promise<string | null> | null>(null);
  const pendingRecordingUri = useRef<string | null>(null);
  const endpointingState = useRef(createEndpointingState());
  const audioRecorder = useAudioRecorder(AUTOMATIC_RECORDING_OPTIONS);
  const recorderState = useAudioRecorderState(
    audioRecorder,
    AUDIO_METER_POLL_INTERVAL_MS,
  );

  function beginVoiceTrace(requestId: number, source: 'automatic' | 'verified_barge_in' = 'automatic') {
    activeLatencyTrace.current?.cancel('superseded');
    activeLatencyTrace.current = createLatencyTrace({
      requestId,
      source,
      isCurrent: () => activeRequestId.current === requestId,
    });
  }

  function traceFor(requestId: number) {
    const trace = activeLatencyTrace.current;
    return trace?.requestId === requestId ? trace : undefined;
  }

  function resetEndpointingMonitor() {
    endpointingState.current = createEndpointingState();
  }

  function stopRecorderAndGetUri(): Promise<string | null> {
    const existingStop = recorderStopPromise.current;
    if (existingStop) {
      return existingStop;
    }

    const stopPromise = audioRecorder.stop().then(() => audioRecorder.uri);
    recorderStopPromise.current = stopPromise;
    void stopPromise
      .finally(() => {
        if (recorderStopPromise.current === stopPromise) {
          recorderStopPromise.current = null;
        }
      })
      .catch(() => {
        // The caller that initiated the stop owns user-facing error handling.
      });

    return stopPromise;
  }

  function disposeActivePlayback() {
    const player = activePlayer.current;
    activePlayer.current = null;
    try {
      player?.removeAllListeners('playbackStatusUpdate');
      player?.pause();
      player?.remove();
    } catch {
      // Request IDs already make any surviving playback callback harmless.
    }
    try {
      activeAudioCleanup.current?.();
    } catch {
      // Playback cache cleanup is best effort.
    }
    activeAudioCleanup.current = null;
  }

  async function finishPlayback(requestId: number, turnKind: TurnKind) {
    // An old/cancelled player must not change the current session.
    if (activeRequestId.current !== requestId) {
      return;
    }

    if (turnKind === 'typed') {
      disposeActivePlayback();
      setSessionState((currentState) =>
        transition(currentState, 'SPEAKING_FINISHED'),
      );
      return;
    }

    // Advance the voice turn before async recorder cleanup so queued callbacks
    // from the completed player are stale immediately.
    traceFor(requestId)?.complete();
    const nextRequestId = requestId + 1;
    activeRequestId.current = nextRequestId;
    const shouldDiscardSpeakingCapture =
      activeRecordingId.current === requestId ||
      recorderStopPromise.current !== null ||
      audioRecorder.getStatus().isRecording;
    activeRecordingId.current = null;
    finalizingRecordingId.current = null;
    resetEndpointingMonitor();
    disposeActivePlayback();
    setSessionState((currentState) =>
      transition(currentState, 'VOICE_RESPONSE_FINISHED'),
    );

    if (shouldDiscardSpeakingCapture) {
      try {
        const uri = await stopRecorderAndGetUri();
        if (uri) {
          discardRecording(uri);
        }
      } catch {
        // A fresh recorder prepare below is the recovery attempt.
      }
    }

    if (activeRequestId.current === nextRequestId) {
      await startRecordingForRequest(nextRequestId, true);
    }
  }

  useEffect(() => {
    // TTS should be audible even when an iOS device is in silent mode.
    void setAudioModeAsync({ playsInSilentMode: true });

    return () => {
      const shouldStopRecorder =
        activeRecordingId.current !== null ||
        recorderStopPromise.current !== null ||
        audioRecorder.getStatus().isRecording;

      activeRequestId.current += 1;
      conversationMemory.current.cancelPendingTurn();
      activeLatencyTrace.current?.cancel('unmount');
      activeRecordingId.current = null;
      finalizingRecordingId.current = null;
      activeRequestController.current?.abort();
      if (shouldStopRecorder) {
        void stopRecorderAndGetUri()
          .then((uri) => {
            if (uri) {
              discardRecording(uri);
            }
          })
          .catch(() => {
            // Component teardown cannot surface a recorder error.
          });
      }
      if (pendingRecordingUri.current) {
        discardRecording(pendingRecordingUri.current);
        pendingRecordingUri.current = null;
      }
      disposeActivePlayback();
    };
  }, []);

  useEffect(() => {
    const recordingId = activeRecordingId.current;
    const rawMeterDb = recorderState.metering;

    // Meter callbacks from stopped or replaced recordings are stale.
    if (
      (sessionState !== 'Listening' && sessionState !== 'Speaking') ||
      !recorderState.isRecording ||
      recordingId === null ||
      activeRequestId.current !== recordingId ||
      rawMeterDb === undefined
    ) {
      return;
    }

    const meterObservation = classifyAudioMeterReading(rawMeterDb);
    if (!meterObservation) {
      return;
    }

    // Recorder duration is monotonic within one recording and gives the policy
    // a stable clock without creating a second timer.
    const observedAtMs = recorderState.durationMillis;

    if (sessionState === 'Speaking') {
      // Speaking-time capture remains active for the future two-stage path:
      // activity detection first, then verification using the recorded audio.
      // Neither this meter reading nor endpointing establishes speaker identity.
      // A real verifier should pass its result and this recordingId to
      // handleVerifiedBargeIn; no activity reading calls it directly.
      return;
    }

    const endpointingResult = observeEndpointing(
      endpointingState.current,
      {
        isSpeech: meterObservation.isSpeech,
        observedAtMs,
      },
      { endOfTurnSilenceMs: END_OF_TURN_SILENCE_MS },
    );
    endpointingState.current = endpointingResult.state;
    // Timestamp receipt in the trace's monotonic domain, not recorder duration.
    // Silence must NOT overwrite the most recent speech-positive observation.
    traceFor(recordingId)?.observeSpeech(meterObservation.isSpeech, endpointingResult.decision);

    if (
      endpointingResult.decision === 'END_UTTERANCE' &&
      finalizingRecordingId.current === null
    ) {
      requestVoiceRecordingFinalization(recordingId);
    }
  }, [
    recorderState.durationMillis,
    recorderState.isRecording,
    recorderState.metering,
    sessionState,
  ]);

  function startPlayback(
    uri: string,
    cleanup: () => void,
    requestId: number,
    turnKind: TurnKind,
  ) {
    const trace = turnKind === 'voice' ? traceFor(requestId) : undefined;
    const player = createAudioPlayer(uri);
    let playbackHasStarted = false;
    activePlayer.current = player;
    activeAudioCleanup.current = cleanup;

    player.addListener('playbackStatusUpdate', (status) => {
      if (activeRequestId.current !== requestId) {
        return;
      }

      if (status.error) {
        trace?.stage('playback');
        trace?.fail('playback_error');
        handleStop();
        setRequestError('Jarvis could not play the speech audio. Please try again.');
        return;
      }

      trace?.observePlayback(status, Platform.OS === 'web');
      if (status.playing && !playbackHasStarted) {
        playbackHasStarted = true;
        setSessionState((currentState) =>
          transition(currentState, 'PLAYBACK_STARTED'),
        );
        if (turnKind === 'voice') {
          void startSpeakingCapture(requestId);
        }
      }

      if (status.didJustFinish) {
        void finishPlayback(requestId, turnKind);
      }
    });

    player.play();
  }

  function handleVerifiedBargeIn(
    speakingRequestId: number,
    verificationResult: SpeakerVerificationResult,
  ) {
    runBargeInControl({
      speakingRequestId,
      verificationResult,
      dependencies: {
        getActiveRequestId: () => activeRequestId.current,
        setActiveRequestId: (requestId) => {
          conversationMemory.current.cancelPendingTurn();
          activeRequestId.current = requestId;
          activeLatencyTrace.current?.cancel('barge_in');
          beginVoiceTrace(requestId, 'verified_barge_in');
          // No fabricated speech timestamp: the adopted capture must produce
          // a real Listening speech observation, otherwise TTFA stays null.
          traceFor(requestId)?.stage('listening');
        },
        abortActiveRequest: () => {
          activeRequestController.current?.abort();
          activeRequestController.current = null;
          setIsRequestPending(false);
        },
        disposeActivePlayback,
        prepareEndpointingForVerifiedSpeech: () => {
          finalizingRecordingId.current = null;
          endpointingState.current = createSpeechStartedEndpointingState();
        },
        getActiveRecordingId: () => activeRecordingId.current,
        isRecorderRecording: () => audioRecorder.getStatus().isRecording,
        setActiveRecordingId: (requestId) => {
          activeRecordingId.current = requestId;
        },
        startRecordingForRequest: (requestId) => {
          void startRecordingForRequest(requestId, true);
        },
        transitionToListening: () => {
          setSessionState((currentState) =>
            transition(currentState, 'BARGE_IN_STARTED'),
          );
        },
      },
    });
  }

  // Stop cancels an in-flight request and immediately releases active audio.
  function handleStop() {
    const shouldStopRecorder =
      activeRecordingId.current !== null ||
      recorderStopPromise.current !== null ||
      audioRecorder.getStatus().isRecording;

    // Invalidate first so every later recorder/network/playback continuation
    // observes a stale request before it can mutate the session.
    activeRequestId.current += 1;
    conversationMemory.current.cancelPendingTurn();
    activeLatencyTrace.current?.cancel('stop');
    activeRecordingId.current = null;
    finalizingRecordingId.current = null;
    resetEndpointingMonitor();
    activeRequestController.current?.abort();
    activeRequestController.current = null;
    if (shouldStopRecorder) {
      void stopRecorderAndGetUri()
        .then((uri) => {
          if (uri) {
            discardRecording(uri);
          }
        })
        .catch(() => {
          // The session is already invalidated and Idle; cleanup is best effort.
        });
    }
    if (pendingRecordingUri.current) {
      discardRecording(pendingRecordingUri.current);
      pendingRecordingUri.current = null;
    }
    disposeActivePlayback();
    setIsRequestPending(false);
    setSessionState((currentState) => transition(currentState, 'STOP'));
  }

  async function handleStartVoiceSession() {
    const sessionStartId = activeRequestId.current + 1;
    activeRequestId.current = sessionStartId;
    setRequestError('');

    try {
      const permission = await AudioModule.requestRecordingPermissionsAsync();
      if (activeRequestId.current !== sessionStartId) {
        return;
      }
      if (!permission.granted) {
        setRequestError('Microphone permission is required for voice sessions.');
        return;
      }

      await setAudioModeAsync({ playsInSilentMode: true, allowsRecording: true });
      if (activeRequestId.current !== sessionStartId) {
        return;
      }
      resetEndpointingMonitor();
      setSessionState((currentState) =>
        transition(currentState, 'VOICE_SESSION_STARTED'),
      );
      await handleStartRecording();
    } catch {
      if (activeRequestId.current !== sessionStartId) {
        return;
      }
      setRequestError('Jarvis could not prepare the microphone. Please try again.');
    }
  }

  async function startRecordingForRequest(
    requestId: number,
    surfaceFailure: boolean,
  ) {
    if (
      activeRequestId.current !== requestId ||
      activeRecordingId.current !== null ||
      finalizingRecordingId.current !== null
    ) {
      return false;
    }

    activeRecordingId.current = requestId;
    resetEndpointingMonitor();
    // Speaking-time capture belongs to the current reply, not a new user turn.
    if (surfaceFailure && activeLatencyTrace.current?.requestId !== requestId) {
      beginVoiceTrace(requestId);
    }
    const trace = surfaceFailure ? traceFor(requestId) : undefined;
    trace?.stage('recording_prepare');

    try {
      const pendingStop = recorderStopPromise.current;
      if (pendingStop) {
        try {
          await pendingStop;
        } catch {
          // A fresh prepare below is the authoritative recovery attempt.
        }
      }
      if (
        activeRequestId.current !== requestId ||
        activeRecordingId.current !== requestId
      ) {
        return false;
      }

      await audioRecorder.prepareToRecordAsync();
      if (
        activeRequestId.current !== requestId ||
        activeRecordingId.current !== requestId
      ) {
        return false;
      }
      audioRecorder.record();
      trace?.stage('listening');
      return true;
    } catch {
      if (activeRequestId.current !== requestId) {
        return false;
      }
      if (activeRecordingId.current === requestId) {
        activeRecordingId.current = null;
      }
      resetEndpointingMonitor();
      if (surfaceFailure) {
        trace?.fail('operation_error');
        setRequestError('Jarvis could not start recording. Please try again.');
      }
      return false;
    }
  }

  async function handleStartRecording() {
    if (
      activeRecordingId.current !== null ||
      finalizingRecordingId.current !== null
    ) {
      return false;
    }

    const requestId = activeRequestId.current + 1;
    activeRequestId.current = requestId;
    return startRecordingForRequest(requestId, true);
  }

  async function startSpeakingCapture(requestId: number) {
    if (activeRequestId.current !== requestId) {
      return;
    }

    const started = await startRecordingForRequest(requestId, false);
    if (!started && activeRequestId.current === requestId) {
      console.warn(
        '[speaking-capture] Microphone capture is unavailable during playback.',
      );
    }
  }

  async function finalizeRecording(
    requestId: number,
  ): Promise<FinalizedRecording | null> {
    if (activeRecordingId.current !== requestId) {
      return null;
    }

    // Meter observations become stale immediately, before the async stop begins.
    activeRecordingId.current = null;
    resetEndpointingMonitor();
    const trace = traceFor(requestId);
    trace?.stage('recording_finalize');
    trace?.mark('recording_finalize_started');

    try {
      const result = await finalizeRecordingResource({
        requestId,
        stopRecording: stopRecorderAndGetUri,
        verifyRecording: verifyRecordingResource,
        isCurrent: (candidateRequestId) =>
          activeRequestId.current === candidateRequestId,
        discardRecording,
      });

      if (result.status === 'ready') {
        // Includes resource verification; only then can UTTERANCE_CAPTURED run.
        trace?.mark('recording_finalize_completed');
        return result.recording;
      }

      if (result.status === 'missing' || result.status === 'invalid') {
        trace?.fail(result.status === 'missing' ? 'missing_recording' : 'invalid_recording');
        setRequestError(
          'Jarvis could not save a valid recording. Listening has resumed.',
        );
      }

      return null;
    } catch {
      if (activeRequestId.current !== requestId) {
        return null;
      }
      trace?.fail('operation_error');
      setRequestError(
        'Jarvis could not finish recording. Listening has resumed.',
      );
      return null;
    }
  }

  function requestVoiceRecordingFinalization(recordingId: number) {
    if (
      finalizingRecordingId.current !== null ||
      activeRecordingId.current !== recordingId ||
      activeRequestId.current !== recordingId
    ) {
      return;
    }

    // Claim synchronously so repeated END_UTTERANCE readings or a manual press
    // cannot launch a second stop for the same recording.
    finalizingRecordingId.current = recordingId;
    void finalizeAndProcessVoiceRecording(recordingId);
  }

  async function finalizeAndProcessVoiceRecording(recordingId: number) {
    const recording = await finalizeRecording(recordingId);

    if (finalizingRecordingId.current === recordingId) {
      finalizingRecordingId.current = null;
    }

    if (!recording) {
      // A current finalization failure recovers in Listening with a fresh recorder.
      // A Stop/newer request fails this check and therefore cannot resurrect work.
      if (activeRequestId.current === recordingId) {
        void handleStartRecording();
      }
      return;
    }

    await processFinalizedVoiceRecording(recording);
  }

  async function processFinalizedVoiceRecording(
    recording: FinalizedRecording,
  ) {
    if (activeRequestId.current !== recording.requestId) {
      discardRecording(recording.uri);
      return;
    }

    // Keep the local URI so Stop can clean up this recording if needed.
    pendingRecordingUri.current = recording.uri;

    // This controller lets Stop cancel the /stt network request.
    const controller = new AbortController();
    activeRequestController.current = controller;

    setRequestError('');
    setIsRequestPending(true);

    // Recording is now complete and has a valid URI.
    // Microphone work ends here and processing begins.
    setSessionState((currentState) =>
      transition(currentState, 'UTTERANCE_CAPTURED'),
    );

    let shouldResumeListening = false;
    const trace = traceFor(recording.requestId);

    try {
      trace?.stage('stt_prepare');
      // Upload the local recording to our backend.
      // The backend returns only recognized transcript text.
      const recognizedTranscript = await transcribeRecording(
        recording.uri,
        controller.signal,
        trace,
      );

      // Stop may have happened while the upload was running.
      // Ignore an old result rather than letting it update the new session.
      if (activeRequestId.current !== recording.requestId) {
        return;
      }

      // Upload helper already deleted the cache file after using it.
      pendingRecordingUri.current = null;

      // Show the recognized words in the app.
      setTranscript(recognizedTranscript);

      // Keep Processing active while the shared Gemini/TTS path handles this voice turn.
      await requestReplyAndPlayback(
        recognizedTranscript,
        recording.requestId,
        controller,
        'voice',
      );
    } catch {
      // Stop or a newer request makes this result stale, so it must not change UI.
      if (
        activeRequestId.current !== recording.requestId ||
        controller.signal.aborted
      ) {
        return;
      }

      // A failed STT, Gemini, or TTS step returns the armed voice session to Listening.
      trace?.fail('operation_error');
      setRequestError('Jarvis could not complete the voice request. Please try again.');
      setSessionState((currentState) =>
        transition(currentState, 'VOICE_TURN_FAILED'),
      );
      shouldResumeListening = true;
    } finally {
      // Only the still-current turn may clear the shared request state.
      if (activeRequestId.current === recording.requestId) {
        activeRequestController.current = null;
        pendingRecordingUri.current = null;
        setIsRequestPending(false);
        if (shouldResumeListening) {
          void handleStartRecording();
        }
      }
    }
  }

  async function handleVoiceMicrophonePress() {
    const recordingId = activeRecordingId.current;

    if (recordingId === null) {
      if (finalizingRecordingId.current === null) {
        await handleStartRecording();
      }
      return;
    }

    // During the brief prepare window, the automatic start already owns this turn.
    if (!recorderState.isRecording) {
      return;
    }

    // Manual early completion remains available as a debugging fallback.
    traceFor(recordingId)?.manual();
    requestVoiceRecordingFinalization(recordingId);
  }

  async function requestReplyAndPlayback(
    text: string,
    requestId: number,
    controller: AbortController,
    turnKind: TurnKind,
  ) {
    // Snapshot the saved persona for this turn, including callbacks created
    // before preferences finished loading. Both typed and voice replies use it.
    const personaId = voicePreference.activeIdRef.current;
    const trace = turnKind === 'voice' ? traceFor(requestId) : undefined;
    const memoryTurn = conversationMemory.current.beginTurn(requestId, text);

    try {
      trace?.stage('llm');
      trace?.mark('llm_request_started');
      // Typed messages and STT transcripts share one provider-neutral request path.
      const chatResponse = await authenticatedFetch(`${API_BASE_URL}/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...trace?.headers() },
        body: JSON.stringify({
          message: text,
          mode: turnKind === 'voice' ? 'voice' : 'text',
          history: memoryTurn.history,
        }),
        signal: controller.signal,
      });

      trace?.providerTiming('llm', chatResponse.headers);
      if (!chatResponse.ok) {
        trace?.fail('http_error');
        throw new Error('Chat request failed.');
      }

      const chatData: unknown = await chatResponse.json();
      trace?.mark('llm_response_received');
      if (!hasChatResponse(chatData)) {
        trace?.fail('invalid_response');
        throw new Error('The backend returned an invalid chat response.');
      }

      // Stop or a newer turn may have invalidated this request while the LLM ran.
      if (activeRequestId.current !== requestId || controller.signal.aborted) {
        conversationMemory.current.cancelPendingTurn(requestId);
        return;
      }

      setJarvisResponse(chatData.response);
      // The current LLM turn is complete. Later speech synthesis failures do
      // not invent an assistant turn; this is the real response already shown.
      conversationMemory.current.completeTurn(requestId, chatData.response);

      trace?.stage('tts');
      trace?.mark('tts_request_started');
      const ttsResponse = await authenticatedFetch(`${API_BASE_URL}/tts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...trace?.headers() },
        body: JSON.stringify({ text: chatData.response, persona_id: personaId }),
        signal: controller.signal,
      });

      trace?.providerTiming('tts', ttsResponse.headers);
      if (!ttsResponse.ok) {
        trace?.fail('http_error');
        throw new Error('Speech request failed.');
      }

      const { uri, cleanup } = await saveAudioForPlayback(ttsResponse, requestId, trace);
      if (activeRequestId.current !== requestId || controller.signal.aborted) {
        cleanup();
        conversationMemory.current.cancelPendingTurn(requestId);
        return;
      }

      // The player carries the source of the turn to its completion callback.
      startPlayback(uri, cleanup, requestId, turnKind);
    } catch (error) {
      conversationMemory.current.cancelPendingTurn(requestId);
      throw error;
    }
  }

  async function handleSendMessage() {
    const text = message.trim();
    if (!text) {
      return;
    }

    const requestId = activeRequestId.current + 1;
    activeRequestId.current = requestId;
    const controller = new AbortController();
    activeRequestController.current = controller;
    setRequestError('');
    setIsRequestPending(true);
    setSessionState((currentState) => transition(currentState, 'TEXT_SUBMITTED'));

    try {
      await requestReplyAndPlayback(text, requestId, controller, 'typed');
    } catch (error) {
      if (activeRequestId.current !== requestId || controller.signal.aborted) {
        return;
      }

      setRequestError(
        error instanceof Error && error.message === 'Speech request failed.'
          ? 'Jarvis could not generate speech. Please try again.'
          : 'Jarvis could not reach the backend. Please try again.',
      );
      setSessionState((currentState) => transition(currentState, 'STOP'));
    } finally {
      if (activeRequestId.current === requestId) {
        activeRequestController.current = null;
        setIsRequestPending(false);
      }
    }
  }

  const heroCopy = getHeroCopy(sessionState, recorderState.isRecording);
  const hasTypedMessage = message.trim() !== '';
  const composerShowsStop =
    sessionState === 'Processing' || sessionState === 'Speaking';

  // The source of truth stays unchanged. This wrapper only maps the single
  // reference-style waveform control to the existing controls users already had.
  function handleComposerAction() {
    if (!voicePreference.ready) return;
    if (composerShowsStop) {
      handleStop();
      return;
    }

    if (sessionState === 'Listening') {
      void handleVoiceMicrophonePress();
      return;
    }

    if (hasTypedMessage) {
      void handleSendMessage();
      return;
    }

    void handleStartVoiceSession();
  }

  const composerActionLabel = composerShowsStop
    ? 'Stop current session'
    : sessionState === 'Listening'
      ? recorderState.isRecording
        ? 'Finish recording'
        : 'Start recording'
      : hasTypedMessage
        ? 'Send message'
        : 'Start voice session';

  function openVoiceLab() {
    // Use the established Stop boundary before previews can take audio focus.
    // This also invalidates a microphone permission request still in flight.
    handleStop();
    setScreen('voiceLab');
  }

  if (screen === 'voiceLab') {
    return (
      <VoiceLabScreen
        activeId={voicePreference.activeId}
        storageError={voicePreference.storageError}
        onSave={voicePreference.save}
        onBack={() => setScreen('jarvis')}
      />
    );
  }

  return (
    <JarvisBackground state={sessionState}>
      <ScrollView
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <View
          style={[
            styles.mobileFrame,
            { width: Math.min(viewportWidth, 480) },
          ]}
        >
          <Pressable
              accessibilityRole="button"
              accessibilityLabel="Open Voice Lab"
              accessibilityHint="Choose Jarvis's voice. Ends any active session before opening."
              disabled={!voicePreference.ready}
              onPress={openVoiceLab}
              testID="home-voice-button"
              style={({ pressed }) => [styles.voiceButton, { top: Platform.OS === 'web' ? 24 : 58 }, pressed && { opacity: 0.65 }]}
            >
              <View pointerEvents="none" style={styles.voiceButtonIcon}>
                {[8, 15, 22, 15, 8].map((height, i) => <View key={i} style={[styles.voiceButtonBar, { height }]} />)}
              </View>
            </Pressable>
          <View style={[styles.hero, { marginTop: Platform.OS === 'web' ? 64 : 98 }]}>
            <View
              pointerEvents="none"
              accessibilityRole="image"
              accessibilityLabel={`${activePersona.displayName} voice planet, ${sessionState}`}
              testID="home-active-planet"
              style={{ width: homePlanetSize, height: homePlanetSize }}
            >
              {voicePreference.ready && <VoicePlanet
                key={activePersona.id}
                persona={activePersona}
                size={homePlanetSize}
                state={sessionState}
                hasError={requestError !== ''}
                reducedMotion={reducedMotion}
              />}
            </View>
            <Text style={styles.greeting}>{heroCopy.greeting}</Text>
            <Text style={styles.headline}>{heroCopy.headline}</Text>
            {heroCopy.status ? (
              <Text style={styles.stateStatus}>{heroCopy.status}</Text>
            ) : null}
          </View>

          <View style={styles.conversationSpace}>
            {transcript || jarvisResponse || requestError ? (
              <View style={styles.conversationPanel}>
                {transcript ? (
                  <View style={styles.transcriptBlock}>
                    <Text style={styles.contentLabel}>YOU SAID</Text>
                    <Text style={styles.transcriptText}>{transcript}</Text>
                  </View>
                ) : null}
                {jarvisResponse ? (
                  <View>
                    <Text style={styles.contentLabel}>JARVIS</Text>
                    <Text style={styles.responseText}>{jarvisResponse}</Text>
                  </View>
                ) : null}
                {requestError ? (
                  <View style={styles.errorRow}>
                    <View style={styles.errorDot} />
                    <Text style={styles.errorText}>{requestError}</Text>
                  </View>
                ) : null}
              </View>
            ) : null}
          </View>

          {sessionState === 'Listening' ? (
            <Pressable
              accessibilityLabel="End voice session"
              onPress={handleStop}
              style={({ pressed }) => [
                styles.endSessionControl,
                pressed && styles.endSessionPressed,
              ]}
            >
              <Text style={styles.endSessionText}>End voice session</Text>
            </Pressable>
          ) : null}

          <View pointerEvents="box-none" style={styles.composerGlow}>
            <LinearGradient
              colors={['rgba(17, 55, 99, 0.68)', 'rgba(30, 113, 199, 0.58)']}
              end={{ x: 1, y: 1 }}
              start={{ x: 0, y: 0 }}
              style={styles.composer}
            >
              <TextInput
                editable={!isRequestPending}
                onChangeText={setMessage}
                onSubmitEditing={() => {
                  if (voicePreference.ready && sessionState === 'Idle' && hasTypedMessage) {
                    void handleSendMessage();
                  }
                }}
                placeholder="Ask anything..."
                placeholderTextColor="#d3e7ff"
                returnKeyType="send"
                style={styles.messageInput}
                value={message}
              />
              <Pressable
                accessibilityLabel={composerActionLabel}
                disabled={!voicePreference.ready || (isRequestPending && !composerShowsStop)}
                onPress={handleComposerAction}
                style={({ pressed }) => [
                  styles.composerAction,
                  recorderState.isRecording && styles.composerActionRecording,
                  pressed && styles.composerActionPressed,
                ]}
              >
                {composerShowsStop ? (
                  <View style={styles.stopSquare} />
                ) : hasTypedMessage && sessionState === 'Idle' ? (
                  <Text style={styles.sendControlText}>↑</Text>
                ) : (
                  <View style={styles.waveform}>
                    <View style={[styles.waveBar, styles.waveBarShort]} />
                    <View style={[styles.waveBar, styles.waveBarTall]} />
                    <View style={[styles.waveBar, styles.waveBarMid]} />
                    <View style={[styles.waveBar, styles.waveBarTall]} />
                    <View style={[styles.waveBar, styles.waveBarShort]} />
                  </View>
                )}
              </Pressable>
            </LinearGradient>
          </View>
        </View>
      </ScrollView>
    </JarvisBackground>
  );
}

const styles = StyleSheet.create({
  scrollContent: {
    alignItems: 'center',
    flexGrow: 1,
    width: '100%',
  },
  mobileFrame: {
    alignSelf: 'center',
    flex: 1,
    maxWidth: 480,
    minHeight: 720,
  },
  hero: {
    alignItems: 'center',
  },
  voiceButton: {
    position: 'absolute',
    right: 24,
    zIndex: 1,
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: 'rgba(147, 177, 201, 0.18)',
    backgroundColor: 'rgba(11, 20, 29, 0.65)',
  },
  voiceButtonIcon: { flexDirection: 'row', gap: 3, alignItems: 'center', height: 22 },
  voiceButtonBar: { width: 2, borderRadius: 1, backgroundColor: '#B5C7D6' },
  greeting: {
    color: '#c9ccd2',
    fontSize: 20,
    fontWeight: '400',
    marginTop: -2,
  },
  headline: {
    color: '#f8f9fc',
    fontSize: 40,
    fontWeight: '500',
    letterSpacing: -1.25,
    lineHeight: 46,
    marginTop: 24,
    textAlign: 'center',
  },
  stateStatus: {
    color: '#a7dffb',
    fontSize: 13,
    marginTop: 14,
  },
  conversationSpace: {
    flex: 1,
    justifyContent: 'center',
    paddingHorizontal: 26,
    paddingVertical: 20,
  },
  conversationPanel: {
    backgroundColor: 'rgba(4, 16, 36, 0.72)',
    borderColor: 'rgba(127, 201, 255, 0.24)',
    borderRadius: 18,
    borderWidth: 1,
    gap: 15,
    padding: 17,
  },
  transcriptBlock: {
    borderBottomColor: 'rgba(127, 201, 255, 0.18)',
    borderBottomWidth: 1,
    paddingBottom: 14,
  },
  contentLabel: {
    color: '#7fd4ff',
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 1.5,
    marginBottom: 7,
  },
  transcriptText: {
    color: '#b9cbd6',
    fontSize: 14,
    lineHeight: 21,
  },
  responseText: {
    color: '#f4f9ff',
    fontSize: 16,
    lineHeight: 24,
  },
  errorRow: {
    alignItems: 'flex-start',
    backgroundColor: 'rgba(79, 21, 38, 0.72)',
    borderRadius: 10,
    flexDirection: 'row',
    gap: 9,
    padding: 11,
  },
  errorDot: {
    backgroundColor: '#fb7185',
    borderRadius: 4,
    height: 8,
    marginTop: 5,
    width: 8,
  },
  errorText: {
    color: '#ffc0c9',
    flex: 1,
    fontSize: 12,
    lineHeight: 18,
  },
  endSessionControl: {
    alignSelf: 'center',
    paddingHorizontal: 18,
    paddingVertical: 8,
  },
  endSessionPressed: {
    opacity: 0.6,
  },
  endSessionText: {
    color: '#8fb8d6',
    fontSize: 12,
  },
  stopSquare: {
    backgroundColor: '#ecf7ff',
    borderRadius: 2,
    height: 13,
    width: 13,
  },
  composerGlow: {
    justifyContent: 'flex-end',
    minHeight: 168,
    paddingBottom: 28,
    paddingHorizontal: 26,
    paddingTop: 42,
  },
  composer: {
    alignItems: 'center',
    borderColor: 'rgba(225, 244, 255, 0.38)',
    borderRadius: 36,
    borderWidth: 1,
    flexDirection: 'row',
    minHeight: 68,
    paddingLeft: 21,
    paddingRight: 8,
    shadowColor: '#9de0ff',
    shadowOpacity: 0.3,
    shadowRadius: 24,
  },
  messageInput: {
    color: '#ffffff',
    flex: 1,
    fontSize: 18,
    minHeight: 58,
    paddingRight: 8,
  },
  composerAction: {
    alignItems: 'center',
    borderRadius: 27,
    height: 54,
    justifyContent: 'center',
    width: 54,
  },
  composerActionRecording: {
    backgroundColor: 'rgba(192, 246, 255, 0.2)',
  },
  composerActionPressed: {
    opacity: 0.72,
    transform: [{ scale: 0.94 }],
  },
  sendControlText: {
    color: '#f2fbff',
    fontSize: 29,
    fontWeight: '300',
    marginTop: -5,
  },
  waveform: {
    alignItems: 'center',
    flexDirection: 'row',
    gap: 4,
    height: 32,
  },
  waveBar: {
    backgroundColor: '#f5fbff',
    borderRadius: 2,
    width: 3,
  },
  waveBarShort: {
    height: 13,
  },
  waveBarMid: {
    height: 22,
  },
  waveBarTall: {
    height: 30,
  },
});

export default function App() {
  return <PrivateAccessGate preserveConversation={VOICE_ENGINE === 'v2'}>{VOICE_ENGINE === 'v2' ? <VoiceV2App /> : <VoiceSessionV1App />}</PrivateAccessGate>;
}
