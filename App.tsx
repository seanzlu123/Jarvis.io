import { View } from 'react-native';
import { Text } from 'react-native';
import {StyleSheet} from 'react-native'; 
import {useState} from 'react';
import { Button} from 'react-native';
import { transition, type SessionState} from './src/sessionMachine';

export default function App() {

  //Store Jarvis's current session label and provide a function to update it later
  const [sessionState, setSessionState] = useState<SessionState>('Idle');
  
  //Run when the user asks jarvis to begin listening.
  function handleStartListening() {

    //Ask the state machine which state should follow this event. 
    setSessionState((currentState) =>
      transition(currentState, 'START_LISTENING'),
      );
  }

  //Run when the usr has finished speaking to Jarvis.
  function handleFinishSpeaking(){
    //Ask the state machine which state should follow this event.
    setSessionState((currentState) =>
      transition(currentState, 'USER_FINISHED_SPEAKING'),
    );
  }

  //Run when jarvis has a simulated response ready to deliver.
  function handleResponseReady(){
    //Ask the state machine which state should follow this event.
    setSessionState((currentState) => 
      transition(currentState, 'RESPONSE_READY'),
    ); 
  }

  // Return Jarvis to Idle after its simulated response is complete.
  function handleFinishResponse(){
    // Ask the state machine which state should follow this event.
    setSessionState((currentState) =>
      transition(currentState, 'SPEAKING_FINISHED'),
    );
  }

  //Stop the current session and return to Idle.
  function handleStop(){
    //Ask the state machine which state should follow this event.
    setSessionState((currentState) => 
     transition(currentState,'STOP'),
    ); 
  }

  return (
  <View style={styles.container}> 
    <Text>Jarvis.io</Text>
    <Text>Session: {sessionState}</Text>
    
     {/*Run the handler when this button is pressed */}
    <Button title="Start listening" onPress={handleStartListening} />
    <Button title="Finish speaking" onPress={handleFinishSpeaking} />
    <Button title="Response ready" onPress={handleResponseReady} />
    <Button title="Finish response" onPress={handleFinishResponse} />
    <Button title="Stop" onPress={handleStop} />
  </View>
  );
}

//Define reusable visual rules for components in this file
const styles = StyleSheet.create({
  //Rules for the main screen container
  container: {
    //Make this view fill the avaliable screen. 
    flex: 1,

    //Center its children horizontally.
    alignItems: 'center',

    //Center its children
    justifyContent: 'center',
  }
})
