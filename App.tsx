import { useState } from 'react';
import { Button, StyleSheet, Text, View } from 'react-native';

import { transition, type SessionState } from './src/sessionMachine';

export default function App() {
  // Store Jarvis's current session state and provide a function to update it.
  const [sessionState, setSessionState] = useState<SessionState>('Idle');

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

  return (
    <View style={styles.container}>
      <Text>Jarvis.io</Text>
      <Text>Session: {sessionState}</Text>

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
});
