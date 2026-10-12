import { useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { JarvisBackground } from '../components/JarvisBackground';
import { VoicePlanet } from '../components/VoicePlanet';
import { VoiceLabScreen } from '../screens/VoiceLabScreen';
import type { SessionState } from '../sessionMachine';
import { getVoicePersona } from '../voicePersonas';
import { useReducedMotion } from '../useReducedMotion';
import { useVoicePreference } from '../useVoicePreference';
import { useVoiceSessionV2 } from './useVoiceSessionV2';

function backgroundState(displayState: string): SessionState {
  if (displayState === 'Speaking') return 'Speaking';
  if (displayState === 'Thinking') return 'Processing';
  if (displayState === 'Listening') return 'Listening';
  return 'Idle';
}

export function VoiceV2App() {
  const [screen, setScreen] = useState<'jarvis' | 'voiceLab'>('jarvis');
  const voicePreference = useVoicePreference();
  const reducedMotion = useReducedMotion();
  const voice = useVoiceSessionV2(voicePreference.activeId);
  const persona = getVoicePersona(voicePreference.activeId);
  const visualState = backgroundState(voice.displayState);
  const active = voice.sessionState !== 'IDLE' && voice.sessionState !== 'ERROR';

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
    <JarvisBackground state={visualState}>
      <ScrollView contentContainerStyle={styles.page}>
        <View style={styles.header}>
          <Text style={styles.version}>VOICE V2</Text>
          <Pressable
            accessibilityLabel="Open Voice Lab"
            onPress={() => {
              voice.stop();
              setScreen('voiceLab');
            }}
            style={styles.voiceButton}
          >
            <Text style={styles.voiceButtonText}>{persona.displayName}</Text>
          </Pressable>
        </View>

        <VoicePlanet
          persona={persona}
          size={330}
          state={visualState}
          hasError={Boolean(voice.error)}
          reducedMotion={reducedMotion}
        />
        <Text style={styles.headline}>{voice.displayState}</Text>
        <Text style={styles.status}>
          {voice.isStreaming
            ? voice.actualPcmFormat
              ? `${voice.actualPcmFormat.sampleRate} Hz · ${voice.actualPcmFormat.channels} channel · int16`
              : 'Starting persistent PCM stream…'
            : active
              ? 'Preparing realtime services…'
              : 'Tap Start to arm Jarvis'}
        </Text>

        {!voice.isPcmSupported && Platform.OS === 'web' ? (
          <Text style={styles.notice}>
            Expo 57 realtime PCM capture is native-only. Use an iOS or Android development build for microphone validation.
          </Text>
        ) : null}

        {voice.partialTranscript || voice.transcript || voice.assistantText || voice.error ? (
          <View style={styles.panel}>
            {voice.partialTranscript ? (
              <View>
                <Text style={styles.label}>LIVE TRANSCRIPT</Text>
                <Text style={styles.partial}>{voice.partialTranscript}</Text>
              </View>
            ) : null}
            {voice.transcript ? (
              <View>
                <Text style={styles.label}>YOU SAID</Text>
                <Text style={styles.copy}>{voice.transcript}</Text>
              </View>
            ) : null}
            {voice.assistantText ? (
              <View>
                <Text style={styles.label}>JARVIS · STREAMING</Text>
                <Text style={styles.response}>{voice.assistantText}</Text>
              </View>
            ) : null}
            {voice.probableSpeechDuringPlayback && !voice.unverifiedBargeInEnabled ? (
              <Text style={styles.notice}>
                Probable speech detected during playback; automatic interruption remains off until speaker verification is connected.
              </Text>
            ) : null}
            {voice.error ? <Text style={styles.error}>{voice.error}</Text> : null}
          </View>
        ) : null}

        <View style={styles.controls}>
          <Pressable
            accessibilityLabel={active ? 'Stop Voice Session V2' : 'Start Voice Session V2'}
            disabled={!voicePreference.ready}
            onPress={active ? voice.stop : () => void voice.start()}
            testID="voice-v2-session-toggle"
            style={({ pressed }) => [
              styles.primary,
              !voicePreference.ready && styles.disabled,
              pressed && styles.pressed,
            ]}
          >
            <Text style={styles.primaryText}>{active ? 'Stop' : 'Start Voice V2'}</Text>
          </Pressable>
          {voice.sessionState === 'USER_SPEAKING' || voice.sessionState === 'POSSIBLE_END' ? (
            <Pressable onPress={voice.manualCommit} style={styles.secondary}>
              <Text style={styles.secondaryText}>Commit now</Text>
            </Pressable>
          ) : null}
        </View>
      </ScrollView>
    </JarvisBackground>
  );
}

const styles = StyleSheet.create({
  page: { alignItems: 'center', flexGrow: 1, padding: 24, paddingTop: 54 },
  header: { alignItems: 'center', flexDirection: 'row', justifyContent: 'space-between', maxWidth: 440, width: '100%' },
  version: { color: '#7fd4ff', fontSize: 11, fontWeight: '700', letterSpacing: 1.5 },
  voiceButton: { borderColor: 'rgba(127,212,255,0.3)', borderRadius: 18, borderWidth: 1, paddingHorizontal: 14, paddingVertical: 8 },
  voiceButtonText: { color: '#dcecff', fontSize: 12 },
  headline: { color: '#f8f9fc', fontSize: 36, fontWeight: '500', marginTop: 2 },
  status: { color: '#9fc7df', fontSize: 12, marginTop: 10, textAlign: 'center' },
  notice: { color: '#f3ce8e', fontSize: 12, lineHeight: 18, marginTop: 12, maxWidth: 420, textAlign: 'center' },
  panel: { backgroundColor: 'rgba(4,16,36,0.76)', borderColor: 'rgba(127,201,255,0.24)', borderRadius: 18, borderWidth: 1, gap: 16, marginTop: 24, maxWidth: 440, padding: 18, width: '100%' },
  label: { color: '#7fd4ff', fontSize: 10, fontWeight: '700', letterSpacing: 1.4, marginBottom: 6 },
  partial: { color: '#9fb5c5', fontSize: 14, fontStyle: 'italic', lineHeight: 21 },
  copy: { color: '#c6d6e0', fontSize: 14, lineHeight: 21 },
  response: { color: '#f4f9ff', fontSize: 16, lineHeight: 24 },
  error: { color: '#ffc0c9', fontSize: 13, lineHeight: 19 },
  controls: { alignItems: 'center', flexDirection: 'row', gap: 12, marginTop: 28 },
  primary: { backgroundColor: '#dff6ff', borderRadius: 28, minWidth: 150, paddingHorizontal: 22, paddingVertical: 15 },
  primaryText: { color: '#041321', fontSize: 15, fontWeight: '700', textAlign: 'center' },
  secondary: { borderColor: 'rgba(223,246,255,0.45)', borderRadius: 24, borderWidth: 1, paddingHorizontal: 18, paddingVertical: 13 },
  secondaryText: { color: '#dff6ff', fontSize: 13 },
  disabled: { opacity: 0.35 },
  pressed: { opacity: 0.7, transform: [{ scale: 0.97 }] },
});
