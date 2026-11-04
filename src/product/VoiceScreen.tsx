import { useEffect } from "react";
import { AccessibilityInfo, Platform, ScrollView, StyleSheet, Text, View } from "react-native";
import { VoicePlanet } from "../components/VoicePlanet";
import type { VoicePersona } from "../voicePersonas";
import type { FoundationPhase } from "../voiceV2/foundationController";
import { IconAction, JarvisHeader, QuietButton, ui } from "./ProductUI";
import { voiceStateLabels, voiceVisualState } from "./presentation";
import { product } from "./theme";

export function VoiceStateLabel({ phase, label = voiceStateLabels[phase] }: { phase: FoundationPhase; label?: string }) {
  useEffect(() => { if (Platform.OS === "ios") AccessibilityInfo.announceForAccessibility(label); }, [label]);
  return <Text accessibilityLiveRegion="polite" accessibilityRole="text" style={styles.state}>{label}</Text>;
}
export function VoiceScreen({ phase, wanted, persona, reducedMotion, transcript, error, routeLabel, unavailable = false, onEnd, onRetry, children }: {
  phase: FoundationPhase; wanted: boolean; persona: VoicePersona; reducedMotion: boolean;
  transcript: string; error?: string; routeLabel?: string; unavailable?: boolean;
  onEnd: () => void; onRetry: () => void; children?: React.ReactNode;
}) {
  const label = unavailable ? "Voice on iPhone" : voiceStateLabels[phase];
  return <>
    <JarvisHeader title="Jarvis" left={<IconAction icon="endVoice" label="End voice mode" onPress={onEnd} />} />
    <ScrollView style={ui.fill} contentContainerStyle={styles.content}>
      <View style={styles.orb} accessible accessibilityRole="image" accessibilityLabel={`Jarvis, ${label}`}>
        <VoicePlanet persona={persona} size={220} state={voiceVisualState(phase, wanted)} reducedMotion={reducedMotion} hasError={Boolean(error)} />
      </View>
      <VoiceStateLabel phase={phase} label={label} />
      {transcript ? <Text numberOfLines={3} style={styles.transcript}>“{transcript}”</Text> : null}
      {wanted && phase !== "error" ? <View accessible={false} style={styles.waveform}>
        {[8, 15, 22, 12, 26, 18, 10, 20, 14].map((height, i) => <View key={i} style={[styles.bar, { height, opacity: phase === "listening" || phase === "speaking" ? 0.72 : 0.3 }]} />)}
      </View> : null}
      {error ? <><Text accessibilityRole="alert" style={styles.error}>{error}</Text>
        {!unavailable ? <QuietButton label="Retry connection" onPress={onRetry} /> : null}</> : null}
      {children}
      <View style={styles.end}><QuietButton label="End voice" onPress={onEnd} /></View>
      {routeLabel ? <Text style={styles.route}>{routeLabel}</Text> : null}
    </ScrollView>
  </>;
}
const styles = StyleSheet.create({
  content: { flexGrow: 1, justifyContent: "center", alignItems: "center", gap: 18, paddingHorizontal: 22, paddingVertical: 40 },
  orb: { width: 220, height: 220 }, state: { color: product.text, fontSize: 24, fontWeight: "600", lineHeight: 32, textAlign: "center" },
  transcript: { color: product.muted, fontSize: 16, lineHeight: 23, textAlign: "center" },
  waveform: { height: 26, flexDirection: "row", gap: 4, alignItems: "center" },
  bar: { width: 3, borderRadius: 1.5, backgroundColor: product.blue }, end: { minWidth: 124 },
  route: { fontSize: 12, color: product.muted, lineHeight: 17, textAlign: "center" },
  error: { color: product.error, fontSize: 14, lineHeight: 21, textAlign: "center" },
});
