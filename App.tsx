import { useEffect, useRef, useState } from 'react';
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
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

import { transition, type SessionState } from './src/sessionMachine';
import { discardRecording, transcribeRecording } from './src/sttClient';
import { AmbientParticles } from './src/components/AmbientParticles';
import { JarvisOrb } from './src/components/JarvisOrb';

const BACKEND_URL = 'http://127.0.0.1:8000';

type FinalizedRecording = {
  requestId: number;
  uri: string;
};

// Identifies the source of a turn so playback completion chooses the right state.
type TurnKind = 'typed' | 'voice';

// Expo supplies local audio-level readings only while the recorder is active.
// Endpointing logic will later consume recorderState.metering through this setting.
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
): Promise<{ uri: string; cleanup: () => void }> {
  const audioBlob = await audioResponse.blob();

  if (audioBlob.size === 0) {
    throw new Error('The backend returned empty speech audio.');
  }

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

export default function App() {
  const [sessionState, setSessionState] = useState<SessionState>('Idle');
  const [message, setMessage] = useState('');
  const [jarvisResponse, setJarvisResponse] = useState('');
  const [transcript, setTranscript] = useState('');
  const [requestError, setRequestError] = useState('');
  const [isRequestPending, setIsRequestPending] = useState(false);
  const activeRequestId = useRef(0);
  const activeRequestController = useRef<AbortController | null>(null);
  const activePlayer = useRef<AudioPlayer | null>(null);
  const activeAudioCleanup = useRef<(() => void) | null>(null);
  const activeRecordingId = useRef<number | null>(null);
  const pendingRecordingUri = useRef<string | null>(null);
  // Existing push-to-talk recording keeps working; metering simply adds observations.
  const audioRecorder = useAudioRecorder(AUTOMATIC_RECORDING_OPTIONS);
  const recorderState = useAudioRecorderState(audioRecorder);

  function disposeActivePlayback() {
    const player = activePlayer.current;
    activePlayer.current = null;
    player?.removeAllListeners('playbackStatusUpdate');
    player?.pause();
    player?.remove();
    activeAudioCleanup.current?.();
    activeAudioCleanup.current = null;
  }

  function finishPlayback(requestId: number, turnKind: TurnKind) {
    // An old/cancelled player must not change the current session.
    if (activeRequestId.current !== requestId) {
      return;
    }

    // Typed replies end the interaction; voice replies return to armed Listening.
    const completionEvent =
      turnKind === 'voice'
        ? 'VOICE_RESPONSE_FINISHED'
        : 'SPEAKING_FINISHED';

    disposeActivePlayback();
    // The state machine owns the next phase decision.
    setSessionState((currentState) =>
      transition(currentState, completionEvent),
    );
  }

  useEffect(() => {
    // TTS should be audible even when an iOS device is in silent mode.
    void setAudioModeAsync({ playsInSilentMode: true });

    return () => {
      activeRequestId.current += 1;
      activeRequestController.current?.abort();
      disposeActivePlayback();
    };
  }, []);

  function startPlayback(
    uri: string,
    cleanup: () => void,
    requestId: number,
    turnKind: TurnKind,
  ) {
    const player = createAudioPlayer(uri);
    let playbackHasStarted = false;
    activePlayer.current = player;
    activeAudioCleanup.current = cleanup;

    player.addListener('playbackStatusUpdate', (status) => {
      if (activeRequestId.current !== requestId) {
        return;
      }

      if (status.error) {
        disposeActivePlayback();
        setRequestError('Jarvis could not play the speech audio. Please try again.');
        setSessionState((currentState) => transition(currentState, 'STOP'));
        return;
      }

      if (status.playing && !playbackHasStarted) {
        playbackHasStarted = true;
        setSessionState((currentState) =>
          transition(currentState, 'PLAYBACK_STARTED'),
        );
      }

      if (status.didJustFinish) {
        finishPlayback(requestId, turnKind);
      }
    });

    player.play();
  }

  // Stop cancels an in-flight request and immediately releases active audio.
  function handleStop() {
    activeRequestId.current += 1;
    activeRecordingId.current = null;
    activeRequestController.current?.abort();
    activeRequestController.current = null;
    if (recorderState.isRecording) {
      void audioRecorder.stop();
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
    setRequestError('');

    try {
      const permission = await AudioModule.requestRecordingPermissionsAsync();
      if (!permission.granted) {
        setRequestError('Microphone permission is required for voice sessions.');
        return;
      }

      await setAudioModeAsync({ playsInSilentMode: true, allowsRecording: true });
      setSessionState((currentState) =>
        transition(currentState, 'VOICE_SESSION_STARTED'),
      );
    } catch {
      setRequestError('Jarvis could not prepare the microphone. Please try again.');
    }
  }

  async function handleStartRecording() {
    const requestId = activeRequestId.current + 1;
    activeRequestId.current = requestId;
    activeRecordingId.current = requestId;

    try {
      await audioRecorder.prepareToRecordAsync();
      if (activeRequestId.current !== requestId) {
        return;
      }
      audioRecorder.record();
    } catch {
      if (activeRequestId.current !== requestId) {
        return;
      }
      activeRecordingId.current = null;
      setRequestError('Jarvis could not start recording. Please try again.');
    }
  }

  async function finalizeRecording(): Promise<FinalizedRecording | null> {
    const requestId = activeRecordingId.current;
    if (requestId === null) {
      setRequestError('Jarvis could not identify the recording. Please try again.');
      return null;
    }

    try {
      await audioRecorder.stop();
      const recordingUri = audioRecorder.uri;

      if (activeRequestId.current !== requestId) {
        if (recordingUri) {
          discardRecording(recordingUri);
        }
        return null;
      }

      if (!recordingUri) {
        setRequestError('Jarvis could not save the recording. Please try again.');
        return null;
      }

      activeRecordingId.current = null;
      return { requestId, uri: recordingUri };
    } catch {
      if (activeRequestId.current !== requestId) {
        return null;
      }
      activeRecordingId.current = null;
      setRequestError('Jarvis could not finish recording. Please try again.');
      return null;
    }
  }

  async function handleVoiceMicrophonePress() {
    if (!recorderState.isRecording) {
      await handleStartRecording();
      return;
    }

    // Wait for Expo to finish writing the audio file locally
    const recording = await finalizeRecording();

    if (!recording) {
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

    try {
      // Upload the local recording to our backend.
      // The backend returns only recognized transcript text.
      const recognizedTranscript = await transcribeRecording(
        recording.uri,
        controller.signal,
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
      setRequestError('Jarvis could not complete the voice request. Please try again.');
      setSessionState((currentState) =>
        transition(currentState, 'VOICE_TURN_FAILED'),
      );
    } finally {
      // Only the still-current turn may clear the shared request state.
      if (activeRequestId.current === recording.requestId) {
        activeRequestController.current = null;
        pendingRecordingUri.current = null;
        setIsRequestPending(false);
      }
    }
  }

  async function requestReplyAndPlayback(
    text: string,
    requestId: number,
    controller: AbortController,
    turnKind: TurnKind,
  ) {
    // Both typed messages and STT transcripts use this one Gemini request path.
    const chatResponse = await fetch(`${BACKEND_URL}/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: text }),
      signal: controller.signal,
    });

    if (!chatResponse.ok) {
      throw new Error('Chat request failed.');
    }

    const chatData: unknown = await chatResponse.json();
    if (!hasChatResponse(chatData)) {
      throw new Error('The backend returned an invalid chat response.');
    }

    // Stop or a newer turn may have invalidated this request while Gemini ran.
    if (activeRequestId.current !== requestId) {
      return;
    }

    setJarvisResponse(chatData.response);

    const ttsResponse = await fetch(`${BACKEND_URL}/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: chatData.response }),
      signal: controller.signal,
    });

    if (!ttsResponse.ok) {
      throw new Error('Speech request failed.');
    }

    const { uri, cleanup } = await saveAudioForPlayback(ttsResponse, requestId);
    if (activeRequestId.current !== requestId) {
      cleanup();
      return;
    }

    // The player carries the source of the turn to its completion callback.
    startPlayback(uri, cleanup, requestId, turnKind);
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

  return (
    <LinearGradient
      colors={['#010207', '#02040d', '#020817', '#041737']}
      locations={[0, 0.42, 0.72, 1]}
      style={styles.appBackground}
    >
      <StatusBar style="light" />
      <View pointerEvents="none" style={styles.orbHaze} />
      <AmbientParticles />
      <View pointerEvents="none" style={styles.bottomAtmosphere} />
      <ScrollView
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.mobileFrame}>
          <View style={styles.hero}>
            <JarvisOrb hasError={requestError !== ''} state={sessionState} />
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

          <LinearGradient
            colors={['rgba(5, 62, 151, 0)', 'rgba(15, 103, 201, 0.22)', 'rgba(80, 164, 239, 0.54)']}
            locations={[0, 0.38, 1]}
            pointerEvents="box-none"
            style={styles.composerGlow}
          >
            <LinearGradient
              colors={['rgba(19, 66, 120, 0.92)', 'rgba(37, 132, 225, 0.76)']}
              end={{ x: 1, y: 1 }}
              start={{ x: 0, y: 0 }}
              style={styles.composer}
            >
              <TextInput
                editable={!isRequestPending}
                onChangeText={setMessage}
                onSubmitEditing={() => {
                  if (sessionState === 'Idle' && hasTypedMessage) {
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
                disabled={isRequestPending && !composerShowsStop}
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
          </LinearGradient>
        </View>
      </ScrollView>
    </LinearGradient>
  );
}

const styles = StyleSheet.create({
  appBackground: {
    flex: 1,
  },
  orbHaze: {
    backgroundColor: '#0e65d1',
    borderRadius: 260,
    height: 290,
    left: '50%',
    marginLeft: -250,
    opacity: 0.1,
    position: 'absolute',
    top: 48,
    width: 500,
  },
  bottomAtmosphere: {
    backgroundColor: '#197ee1',
    borderRadius: 500,
    bottom: -280,
    height: 440,
    left: '50%',
    marginLeft: -360,
    opacity: 0.18,
    position: 'absolute',
    width: 720,
  },
  scrollContent: {
    alignItems: 'center',
    flexGrow: 1,
  },
  mobileFrame: {
    alignSelf: 'stretch',
    flex: 1,
    maxWidth: 480,
    minHeight: 720,
    width: '100%',
  },
  hero: {
    alignItems: 'center',
    marginTop: 58,
  },
  greeting: {
    color: '#c9ccd2',
    fontSize: 22,
    fontWeight: '400',
    marginTop: -3,
  },
  headline: {
    color: '#f8f9fc',
    fontSize: 46,
    fontWeight: '600',
    letterSpacing: -1.7,
    lineHeight: 52,
    marginTop: 34,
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
    minHeight: 210,
    paddingBottom: 28,
    paddingHorizontal: 26,
    paddingTop: 68,
  },
  composer: {
    alignItems: 'center',
    borderColor: 'rgba(225, 244, 255, 0.48)',
    borderRadius: 36,
    borderWidth: 1,
    flexDirection: 'row',
    minHeight: 68,
    paddingLeft: 21,
    paddingRight: 8,
    shadowColor: '#9de0ff',
    shadowOpacity: 0.45,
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
