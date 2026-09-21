import { useEffect, useRef, useState } from 'react';
import { Button, Platform, StyleSheet, Text, TextInput, View } from 'react-native';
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

import { transition, type SessionState } from './src/sessionMachine';
import { discardRecording, transcribeRecording } from './src/sttClient';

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

  return (
    <View style={styles.container}>
      <Text>Jarvis.io</Text>
      <Text>Session: {sessionState}</Text>
      <TextInput
        value={message}
        onChangeText={setMessage}
        placeholder="Type your message here"
        editable={!isRequestPending}
        style={styles.messageInput}
      />
      <Text>Jarvis: {jarvisResponse}</Text>
      {transcript ? <Text>Transcript: {transcript}</Text> : null}
      {requestError ? <Text style={styles.errorText}>{requestError}</Text> : null}
      <Button
        title="Send message"
        onPress={handleSendMessage}
        disabled={
          message.trim() === '' || sessionState !== 'Idle' || isRequestPending
        }
      />
      <View style={{ height: 20 }} />
      <Button
        title="Start voice session"
        onPress={handleStartVoiceSession}
        disabled={sessionState !== 'Idle' || isRequestPending}
      />
      {sessionState === 'Listening' ? (
        <Button
          title={
            recorderState.isRecording ? 'Finish recording' : 'Start recording'
          }
          onPress={handleVoiceMicrophonePress}
        />
      ) : null}
      <Button
        title="Stop"
        onPress={handleStop}
        disabled={sessionState === 'Idle'}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  messageInput: {
    height: 40,
    width: '80%',
    marginBottom: 10,
    borderWidth: 1,
    borderColor: 'gray',
    paddingHorizontal: 10,
  },
  errorText: {
    color: 'crimson',
  },
});
