import { useState } from 'react';
import { Button, StyleSheet, Text, TextInput, View } from 'react-native';

import { transition, type SessionState } from './src/sessionMachine';

function hasChatResponse(data: unknown): data is { response: string } {
  return (
    typeof data === 'object' &&
    data !== null &&
    'response' in data &&
    typeof data.response === 'string'
  );
}

export default function App() {
  // Store Jarvis's current session state and provide a function to update it.
  const [sessionState, setSessionState] = useState<SessionState>('Idle');
  const [message, setMessage] = useState('');
  const [jarvisResponse, setJarvisResponse] = useState('');
  const [requestError, setRequestError] = useState('');
  const [isRequestPending, setIsRequestPending] = useState(false);

  // Move from Idle to Listening when the user starts a simulated request.
  function handleStartListening() {
    setSessionState((currentState) =>
      transition(currentState, 'START_LISTENING'),
    );
  }

  // Move from Listening to Processing when the user finishes speaking.
  function handleFinishSpeaking() {
    setSessionState((currentState) =>
      transition(currentState, 'USER_FINISHED_SPEAKING'),
    );
  }

  // Move from Processing to Speaking when a simulated response is ready.
  function handleResponseReady() {
    setSessionState((currentState) =>
      transition(currentState, 'RESPONSE_READY'),
    );
  }

  // Move from Speaking to Idle after the simulated response completes.
  function handleFinishResponse() {
    setSessionState((currentState) =>
      transition(currentState, 'SPEAKING_FINISHED'),
    );
  }

  // Cancel any active session and return to Idle.
  function handleStop() {
    setSessionState((currentState) => transition(currentState, 'STOP'));
  }

  // Send the typed message to our FastAPI backend.
  async function handleSendMessage() {
    setRequestError('');
    setIsRequestPending(true);
    setSessionState((currentState) =>
      transition(currentState, 'TEXT_SUBMITTED'),
    );

    try {
      const response = await fetch('http://127.0.0.1:8000/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ message }),
      });

      if (!response.ok) {
        throw new Error('The backend rejected the request.');
      }

      const data: unknown = await response.json();

      if (!hasChatResponse(data)) {
        throw new Error('The backend returned an invalid response.');
      }

      setJarvisResponse(data.response);
      setSessionState((currentState) =>
        transition(currentState, 'RESPONSE_READY'),
      );

      // Text replies do not have real audio yet, so finish speaking shortly after.
      setTimeout(() => {
        setSessionState((currentState) =>
          transition(currentState, 'SPEAKING_FINISHED'),
        );
      }, 1500);
    } catch {
      setRequestError('Jarvis could not reach the backend. Please try again.');
      setSessionState((currentState) =>
        transition(currentState, 'STOP'),
      );
    } finally {
      setIsRequestPending(false);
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
        title="Start listening"
        onPress={handleStartListening}
        disabled={sessionState !== 'Idle'}
      />
      <Button
        title="Finish speaking"
        onPress={handleFinishSpeaking}
        disabled={sessionState !== 'Listening'}
      />
      <Button
        title="Response ready"
        onPress={handleResponseReady}
        disabled={sessionState !== 'Processing'}
      />
      <Button
        title="Finish response"
        onPress={handleFinishResponse}
        disabled={sessionState !== 'Speaking'}
      />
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
