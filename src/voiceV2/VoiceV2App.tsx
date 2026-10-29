import { useRef, useState } from "react";
import {
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  SafeAreaView,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import Svg, { Path } from "react-native-svg";
import { JarvisBackground } from "../components/JarvisBackground";
import { VoicePlanet } from "../components/VoicePlanet";
import { VoiceLabScreen } from "../screens/VoiceLabScreen";
import { getVoicePersona } from "../voicePersonas";
import { useReducedMotion } from "../useReducedMotion";
import { useVoicePreference } from "../useVoicePreference";
import { useFoundationSession } from "./useFoundationSession";
import { DIAGNOSTICS_ENABLED } from "./foundationConfig";
import type { FoundationPhase } from "./foundationController";
import type { IsolationMode } from "./audioIsolation";
import { DiagnosticsPanel } from "./DiagnosticsPanel";
import { LocationApproval, ToolResults } from "../tools/ToolResults";
import { privateAccess } from "../privateAccess";

const labels: Record<FoundationPhase, string> = {
  idle: "Ready when you are",
  preparing: "Getting ready…",
  listening: "Listening",
  committing: "Finishing your thought…",
  thinking: "Thinking…",
  buffering: "Getting your answer ready…",
  speaking: "Speaking",
  error: "Let’s try again",
};
function errorCopy(reason: string) {
  if (reason.includes("permission"))
    return "Microphone access is needed. Allow it in Settings, then try again.";
  if (reason === "native_capture_required")
    return "Voice is available in the iPhone app. You can type here.";
  if (reason === "native_clock_patch_missing")
    return "Voice needs the updated app build. You can still type.";
  if (reason.includes("recognition") || reason.includes("scribe"))
    return "Couldn’t hear that. Try again.";
  if (
    reason.includes("audio") ||
    reason.includes("playback") ||
    reason.includes("capture")
  )
    return "Audio couldn’t start. Tap to retry.";
  return "The connection was interrupted. Tap to retry; your conversation is saved.";
}
function Button({
  label,
  onPress,
  disabled = false,
  primary = false,
  testID,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  primary?: boolean;
  testID?: string;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      testID={testID}
      style={({ pressed }) => [
        styles.button,
        primary && styles.primary,
        disabled && styles.disabled,
        pressed && styles.pressed,
      ]}
    >
      <Text style={[styles.buttonText, primary && styles.primaryText]}>
        {label}
      </Text>
    </Pressable>
  );
}
export function VoiceV2App() {
  const preference = useVoicePreference();
  const voice = useFoundationSession(preference.activeId);
  const reducedMotion = useReducedMotion();
  const persona = getVoicePersona(preference.activeId);
  const [composer, setComposer] = useState("");
  const [diagnostics, setDiagnostics] = useState(false);
  const [voiceLab, setVoiceLab] = useState(false);
  const [copied, setCopied] = useState(false);
  const [testing, setTesting] = useState(false);
  const testingRef = useRef(false);
  const [openingVoiceLab, setOpeningVoiceLab] = useState(false);
  const labPending = useRef(false);
  const blocked = testing || openingVoiceLab;
  const conversation = useRef<ScrollView | null>(null);
  const active = voice.wanted;
  const busy = [
    "preparing",
    "committing",
    "thinking",
    "buffering",
    "speaking",
  ].includes(voice.phase);
  const visual =
    voice.phase === "speaking"
      ? "Speaking"
      : ["thinking", "buffering", "committing"].includes(voice.phase)
        ? "Processing"
        : active
          ? "Listening"
          : "Idle";
  function send() {
    if (!composer.trim() || busy || blocked) return;
    const text = composer;
    setComposer("");
    void voice.sendText(text);
  }
  async function signOut() {
    try {
      await privateAccess.signOut();
    } catch {
      Alert.alert("Sign out incomplete",
        "This session is closed, but the saved sign-in could not be removed. Keep the app open and try again before closing it.",
        [{ text: "Try again", onPress: () => void signOut() }]);
    }
  }
  async function openVoiceLab() {
    if (labPending.current || testing) return;
    labPending.current = true;
    setOpeningVoiceLab(true);
    try {
      await voice.stop();
      setVoiceLab(true);
    } finally {
      labPending.current = false;
      setOpeningVoiceLab(false);
    }
  }
  async function copy() {
    const report = JSON.stringify({ schema: 1, ...voice.diagnostics }, null, 2);
    try {
      if (Platform.OS === "web" && typeof navigator !== "undefined")
        await navigator.clipboard.writeText(report);
      else
        await Share.share({
          message: report,
          title: "Jarvis diagnostic report",
        });
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }
  async function run(mode: IsolationMode) {
    if (testingRef.current) return;
    testingRef.current = true;
    setTesting(true);
    try {
      await voice.isolate(mode);
    } finally {
      testingRef.current = false;
      setTesting(false);
    }
  }
  function confirmTest(mode: IsolationMode) {
    if (Platform.OS === "web") {
      if (
        window.confirm(
          "End the voice session and run ten offline audio cycles?",
        )
      )
        void run(mode);
    } else
      Alert.alert(
        "Run audio test?",
        "This ends the current voice session. Your conversation stays saved.",
        [
          { text: "Cancel", style: "cancel" },
          { text: "End session and test", onPress: () => void run(mode) },
        ],
      );
  }
  if (voiceLab)
    return (
      <VoiceLabScreen
        activeId={preference.activeId}
        storageError={preference.storageError}
        onSave={preference.save}
        onBack={() => setVoiceLab(false)}
      />
    );
  return (
    <JarvisBackground state={visual}>
      <SafeAreaView style={styles.safe}>
        <KeyboardAvoidingView
          style={styles.fill}
          behavior={Platform.OS === "ios" ? "padding" : undefined}
        >
          <View style={styles.header}>
            <View>
              <Text style={styles.brand}>JARVIS</Text>
              <Text style={styles.tagline}>A little more within reach.</Text>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Choose Jarvis voice"
              disabled={blocked}
              style={styles.voiceChoice}
              onPress={() => void openVoiceLab()}
            >
              <Text style={styles.voiceName}>{persona.displayName} ↗</Text>
            </Pressable>
          </View>
          {DIAGNOSTICS_ENABLED ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Open Diagnostics"
              onPress={() => setDiagnostics(true)}
              style={styles.diagnosticsButton}
            >
              <Svg width={20} height={20} viewBox="0 0 24 24">
                <Path
                  d="M4 17V7M10 20V4M16 17V7M22 15V9"
                  stroke="#96aac2"
                  strokeWidth={1.6}
                  strokeLinecap="round"
                />
              </Svg>
            </Pressable>
          ) : null}
          <ScrollView
            ref={conversation}
            style={styles.fill}
            contentContainerStyle={styles.content}
            keyboardShouldPersistTaps="handled"
            onContentSizeChange={() => {
              if (voice.turns.length)
                conversation.current?.scrollToEnd({ animated: !reducedMotion });
            }}
          >
            <View style={styles.hero}>
              <VoicePlanet
                persona={persona}
                size={voice.turns.length ? 126 : 210}
                state={visual}
                reducedMotion={reducedMotion}
                hasError={Boolean(voice.error)}
              />
              {!voice.turns.length ? (
                <>
                  <Text style={styles.headline}>What’s on your mind?</Text>
                  <Text style={styles.invitation}>
                    Talk it through. I’m here to help.
                  </Text>
                </>
              ) : null}
              <Text accessibilityLiveRegion="polite" style={styles.status}>
                {voice.toolStatus || labels[voice.phase]}
              </Text>
            </View>
            {voice.turns.map((turn) => (
              <View key={turn.id} style={styles.exchange}>
                <View style={styles.userBubble}>
                  <Text style={styles.userText}>{turn.user}</Text>
                </View>
                {turn.assistant ? (
                  <View style={styles.answer}>
                    <Text style={styles.answerName}>{persona.displayName}</Text>
                    <Text selectable style={styles.answerText}>
                      {turn.assistant}
                    </Text>
                    {["partial", "cancelled", "failed"].includes(
                      turn.delivery,
                    ) ? (
                      <Text style={styles.delivery}>
                        {turn.delivery === "partial"
                          ? "Reply interrupted"
                          : turn.delivery === "failed"
                            ? "Delivery interrupted"
                            : "Reply stopped"}
                      </Text>
                    ) : null}
                  </View>
                ) : null}
                <ToolResults results={voice.toolResults[turn.id] ?? []} />
              </View>
            ))}
            {voice.partial ? (
              <Text style={styles.live}>{voice.partial}</Text>
            ) : null}
            {voice.locationRequest ? <LocationApproval key={voice.locationRequest.request_id}
              acquiring={voice.locationRequest.acquiring} onShare={() => void voice.shareLocation()}
              onPlace={voice.locationPlace} onDecline={voice.declineLocation} /> : null}
            {voice.phase === "listening" &&
            voice.turns.at(-1)?.input === "voice" &&
            voice.turns.at(-1)?.assistant &&
            ["failed", "partial", "cancelled"].includes(
              voice.turns.at(-1)!.delivery,
            ) ? (
              <Button label="Play reply again" onPress={voice.retryDelivery} />
            ) : null}
            {voice.error ? (
              <View style={styles.errorBox}>
                <Text accessibilityRole="alert" style={styles.error}>
                  {errorCopy(voice.error)}
                </Text>
                <Button
                  label={
                    voice.turns.at(-1)?.input === "text" &&
                    voice.turns.at(-1)?.delivery === "failed"
                      ? "Retry reply"
                      : "Retry connection"
                  }
                  onPress={() =>
                    void (voice.turns.at(-1)?.input === "text" &&
                    voice.turns.at(-1)?.delivery === "failed"
                      ? voice.retryText()
                      : voice.start())
                  }
                  disabled={blocked}
                />
              </View>
            ) : null}
          </ScrollView>
          <View style={styles.controls}>
            {!active && ["thinking", "buffering"].includes(voice.phase) ? <Button label="Stop reply" onPress={voice.interrupt} disabled={blocked} /> : null}
            {!active ? (
              <Button
                label="Start conversation"
                primary
                onPress={() => void voice.start()}
                disabled={!preference.ready || busy || blocked}
                testID="start-conversation"
              />
            ) : (
              <>
                {voice.phase === "listening" ? (
                  <Button
                    label="Send now"
                    onPress={voice.submit}
                    disabled={blocked}
                  />
                ) : null}
                {["thinking", "buffering", "speaking"].includes(voice.phase) ? (
                  <Button
                    label="Stop speaking"
                    primary
                    onPress={voice.interrupt}
                    disabled={blocked}
                  />
                ) : null}
                <Button
                  label="End conversation"
                  onPress={() => void voice.stop()}
                  disabled={blocked}
                />
              </>
            )}
          </View>
          <View style={styles.composer}>
            <TextInput
              accessibilityLabel="Message Jarvis"
              placeholder="Or type a message…"
              placeholderTextColor="#8998ac"
              value={composer}
              onChangeText={setComposer}
              style={styles.input}
              multiline
              maxLength={2000}
              editable={!busy && !blocked}
              returnKeyType="default"
            />
            <Button
              label="Send"
              onPress={send}
              disabled={!composer.trim() || busy || blocked}
            />
          </View>
          <View style={styles.footer}>
            <Text style={styles.note}>
              Typed replies appear here. Voice replies are spoken. Google Maps may support answers; detailed sources appear with the reply.
            </Text>
            <View style={styles.accountActions}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="New conversation"
              onPress={voice.newConversation}
              disabled={blocked}
              style={styles.clear}
            >
              <Text style={styles.clearText}>New conversation</Text>
            </Pressable>
            <Pressable accessibilityRole="button" accessibilityLabel="Sign out"
              style={styles.clear} onPress={() => void signOut()}>
              <Text style={styles.clearText}>Sign out</Text>
            </Pressable>
            </View>
          </View>
          {diagnostics ? (
            <Modal
              visible
              transparent
              animationType={reducedMotion ? "none" : "slide"}
              onRequestClose={() => setDiagnostics(false)}
            >
              <View style={styles.scrim}>
                <SafeAreaView style={styles.sheet}>
                  <View style={styles.sheetHeader}>
                    <Text style={styles.sheetTitle}>Diagnostics</Text>
                    <Button
                      label="Close Diagnostics"
                      onPress={() => setDiagnostics(false)}
                    />
                  </View>
                  <ScrollView contentContainerStyle={styles.sheetContent}>
                    <Text style={styles.note}>
                      Metadata only. Timing is unverified until device
                      calibration; player status does not prove audible sound.
                    </Text>
                    <Button
                      label={copied ? "Report copied" : "Copy / share report"}
                      onPress={() => void copy()}
                    />
                    <DiagnosticsPanel report={voice.diagnostics} />
                    <Text style={styles.sectionTitle}>
                      Offline audio isolation
                    </Text>
                    <Text style={styles.note}>
                      Ten cycles of the bundled chime. No provider calls. These
                      tests explicitly end the voice session.
                    </Text>
                    <Button
                      label="Test playback · microphone off"
                      onPress={() => confirmTest("mic_off")}
                      disabled={testing}
                    />
                    <Button
                      label="Test capture · default player"
                      onPress={() => confirmTest("capture_default_player")}
                      disabled={testing}
                    />
                    <Button
                      label="Test capture · retained session"
                      onPress={() => confirmTest("capture_retained_player")}
                      disabled={testing}
                    />
                    {testing ? (
                      <Button
                        label="Cancel audio test"
                        onPress={voice.cancelHarness}
                      />
                    ) : null}
                  </ScrollView>
                </SafeAreaView>
              </View>
            </Modal>
          ) : null}
        </KeyboardAvoidingView>
      </SafeAreaView>
    </JarvisBackground>
  );
}
const styles = StyleSheet.create({
  safe: { flex: 1 },
  fill: { flex: 1 },
  header: {
    paddingHorizontal: 24,
    paddingTop: 16,
    paddingBottom: 8,
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  brand: { fontSize: 13, letterSpacing: 3, color: "#d1e6f6" },
  tagline: { fontSize: 12, color: "#8999ad", marginTop: 6 },
  voiceChoice: {
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: 12,
  },
  voiceName: { fontSize: 14, color: "#b6d2e9" },
  diagnosticsButton: {
    position: "absolute",
    right: 4,
    top: 108,
    width: 44,
    height: 44,
    justifyContent: "center",
    alignItems: "center",
    zIndex: 2,
  },
  content: {
    paddingHorizontal: 24,
    paddingBottom: 22,
    maxWidth: 680,
    width: "100%",
    alignSelf: "center",
  },
  hero: { alignItems: "center", paddingTop: 12, paddingBottom: 24 },
  headline: {
    color: "#f3f5fa",
    fontSize: 29,
    textAlign: "center",
    marginTop: 6,
  },
  invitation: {
    fontSize: 15,
    lineHeight: 24,
    color: "#a2afc2",
    marginTop: 10,
    textAlign: "center",
  },
  status: { color: "#aec6d9", fontSize: 14, marginTop: 16 },
  exchange: { gap: 14, marginBottom: 28 },
  userBubble: {
    alignSelf: "flex-end",
    maxWidth: "90%",
    borderRadius: 20,
    borderBottomRightRadius: 6,
    padding: 16,
    backgroundColor: "#172332",
  },
  userText: { color: "#e9f0f8", fontSize: 16, lineHeight: 24 },
  answer: { paddingRight: 12, gap: 8 },
  answerName: { fontSize: 12, letterSpacing: 1, color: "#89b9d9" },
  answerText: { color: "#dbe5f1", fontSize: 17, lineHeight: 27 },
  delivery: { color: "#acb5c2", fontSize: 12 },
  live: {
    fontSize: 15,
    color: "#8599af",
    fontStyle: "italic",
    paddingVertical: 12,
  },
  controls: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "center",
    gap: 8,
    paddingHorizontal: 20,
    paddingVertical: 10,
  },
  button: {
    minHeight: 44,
    minWidth: 44,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 18,
    paddingVertical: 12,
    borderRadius: 24,
    backgroundColor: "#142030",
    borderWidth: 1,
    borderColor: "#293b4f",
  },
  buttonText: { fontSize: 14, color: "#c6daec" },
  primary: { backgroundColor: "#c1e1f6", borderColor: "#c1e1f6" },
  primaryText: { color: "#071522", fontWeight: "600" },
  disabled: { opacity: 0.4 },
  pressed: { opacity: 0.7 },
  composer: {
    flexDirection: "row",
    gap: 8,
    paddingHorizontal: 20,
    paddingVertical: 8,
    alignItems: "flex-end",
    maxWidth: 720,
    width: "100%",
    alignSelf: "center",
  },
  input: {
    flex: 1,
    minHeight: 48,
    maxHeight: 128,
    padding: 14,
    borderWidth: 1,
    borderColor: "#2a384b",
    borderRadius: 20,
    fontSize: 16,
    color: "#edf3fa",
    backgroundColor: "#0b121c",
  },
  footer: { paddingHorizontal: 24, paddingBottom: 8, alignItems: "center" },
  accountActions: { flexDirection: "row", alignItems: "center" },
  note: { color: "#899caf", fontSize: 12, lineHeight: 19 },
  clear: { minHeight: 44, justifyContent: "center", paddingHorizontal: 12 },
  clearText: { color: "#9aadbf", fontSize: 12 },
  errorBox: {
    gap: 10,
    padding: 16,
    backgroundColor: "#241b1b",
    borderRadius: 16,
  },
  error: { fontSize: 14, lineHeight: 22, color: "#f6c2b6" },
  scrim: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,.55)",
    justifyContent: "flex-end",
  },
  sheet: {
    maxHeight: "88%",
    backgroundColor: "#0a121e",
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
  },
  sheetHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    padding: 20,
  },
  sheetTitle: { color: "#ecf4fc", fontSize: 22 },
  sheetContent: { padding: 20, gap: 16 },
  report: {
    fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace",
    fontSize: 11,
    lineHeight: 17,
    color: "#9eb6ce",
  },
  sectionTitle: { fontSize: 18, color: "#e4effa", marginTop: 12 },
});
