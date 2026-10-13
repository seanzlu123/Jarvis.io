import { useEffect, useRef, useState, type PropsWithChildren } from "react";
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  SafeAreaView,
  StyleSheet,
  Text,
  TextInput,
  View,
  Modal,
  ScrollView,
  Share,
} from "react-native";
import { privateAccess, supportsDeveloperLogin } from "./privateAccess";
import { DIAGNOSTICS_ENABLED } from "./voiceV2/foundationConfig";
import { useFoundationSession } from "./voiceV2/useFoundationSession";
import { DiagnosticsPanel } from "./voiceV2/DiagnosticsPanel";

function OfflineDiagnostics({ onClose }: { onClose: () => void }) {
  const session = useFoundationSession("nova");
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  async function run(mode: Parameters<typeof session.isolate>[0]) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      await session.isolate(mode);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }
  async function report() {
    const text = JSON.stringify({ schema: 1, ...session.diagnostics }, null, 2);
    try {
      if (Platform.OS === "web") await navigator.clipboard.writeText(text);
      else
        await Share.share({
          message: text,
          title: "Offline audio diagnostics",
        });
    } catch {}
  }
  return (
    <SafeAreaView style={styles.offline}>
      <ScrollView contentContainerStyle={styles.offlineContent}>
        <Text style={styles.title}>Offline diagnostics</Text>
        <Text style={styles.copy}>
          No sign-in or provider connection is needed. Audio tests use only the
          bundled chime and your microphone.
        </Text>
        <Pressable
          style={styles.button}
          accessibilityRole="button"
          accessibilityLabel="Close offline diagnostics"
          onPress={onClose}
        >
          <Text style={styles.buttonText}>Close</Text>
        </Pressable>
        <Pressable
          style={styles.button}
          accessibilityRole="button"
          accessibilityLabel="Copy offline diagnostic report"
          onPress={() => void report()}
        >
          <Text style={styles.buttonText}>Copy / share report</Text>
        </Pressable>
        <DiagnosticsPanel report={session.diagnostics} />
        {(
          [
            "mic_off",
            "capture_default_player",
            "capture_retained_player",
          ] as const
        ).map((mode) => (
          <Pressable
            key={mode}
            style={styles.button}
            disabled={busy}
            accessibilityRole="button"
            accessibilityLabel={`Offline audio test ${mode}`}
            onPress={() => void run(mode)}
          >
            <Text style={styles.buttonText}>
              {mode.replace(/_/g, " ")} · ten cycles
            </Text>
          </Pressable>
        ))}
        {busy ? (
          <Pressable
            style={styles.button}
            accessibilityRole="button"
            onPress={session.cancelHarness}
          >
            <Text style={styles.buttonText}>Cancel audio test</Text>
          </Pressable>
        ) : null}
        {!session.diagnostics.harness ? (
          <Text style={styles.copy}>No audio test run yet.</Text>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

export function PrivateAccessGate({
  children,
  preserveConversation = false,
}: PropsWithChildren<{ preserveConversation?: boolean }>) {
  const [ready, setReady] = useState(privateAccess.ready());
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [offline, setOffline] = useState(false);
  const [developerAvailable, setDeveloperAvailable] = useState(false);
  const [developerMode, setDeveloperMode] = useState(false);
  useEffect(() => {
    let active = true;
    void supportsDeveloperLogin().then((available) => {
      if (active) {
        setDeveloperAvailable(available);
        if (!available) setDeveloperMode(false);
      }
    });
    return () => { active = false; };
  }, [ready]);
  useEffect(() => {
    const unsubscribe = privateAccess.subscribe(() =>
      setReady(privateAccess.ready()),
    );
    void privateAccess.restore();
    const timer = setInterval(() => {
      privateAccess.expire();
      setReady(privateAccess.ready());
    }, 1000);
    return () => {
      unsubscribe();
      clearInterval(timer);
    };
  }, []);
  async function signIn() {
    if (busy || !code.trim()) return;
    setBusy(true);
    setError("");
    try {
      if (developerMode) await privateAccess.developerSignIn(code);
      else await privateAccess.enroll(code);
      setCode("");
    } catch (failure) {
      setCode("");
      setError(
        developerMode
          ? failure instanceof Error && failure.message === "developer_login_limited"
            ? "Too many attempts. Wait a minute, then try again."
            : "Could not sign in. Check your developer passcode and local backend."
          : "That code could not be used. Ask for a fresh private access code.",
      );
    } finally {
      setBusy(false);
    }
  }
  // Keep the conversation mounted through credential renewal. Hidden children
  // cannot receive user input; the controller also stops when access expires.
  return (
    <View style={styles.page}>
      <View style={{ flex: 1, display: ready ? "flex" : "none" }}>
        {ready || preserveConversation ? children : null}
      </View>
      {!ready ? (
        <SafeAreaView style={styles.page}>
          <KeyboardAvoidingView
            behavior={Platform.OS === "ios" ? "padding" : undefined}
            style={styles.center}
          >
            <Text style={styles.brand}>Jarvis</Text>
            <Text style={styles.title}>{"Your assistant,\nwithin reach."}</Text>
            <Text style={styles.copy}>
              {developerMode
                ? "Use your developer passcode with the backend running locally on this computer."
                : "Enter your private access code to begin."}
            </Text>
            {developerAvailable ? (
              <View style={styles.loginOptions}>
                {([false, true] as const).map((developer) => (
                  <Pressable
                    key={String(developer)}
                    accessibilityRole="button"
                    accessibilityState={{ selected: developerMode === developer }}
                    disabled={busy}
                    onPress={() => { setDeveloperMode(developer); setCode(""); setError(""); }}
                    style={styles.loginOption}
                  >
                    <Text style={developerMode === developer ? styles.selectedOption : styles.copy}>
                      {developer ? "Developer sign in" : "Private access"}
                    </Text>
                  </Pressable>
                ))}
              </View>
            ) : null}
            <TextInput
              accessibilityLabel={developerMode ? "Developer passcode" : "Private access code"}
              placeholder={developerMode ? "Developer passcode" : "Private access code"}
              placeholderTextColor="#78869c"
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              value={code}
              onChangeText={setCode}
              editable={!busy}
              style={styles.input}
              onSubmitEditing={() => void signIn()}
            />
            <Pressable
              accessibilityRole="button"
              disabled={busy || !code.trim()}
              onPress={() => void signIn()}
              style={styles.button}
            >
              <Text style={styles.buttonText}>
                {busy ? "Connecting…" : "Continue"}
              </Text>
            </Pressable>
            {error ? (
              <Text accessibilityRole="alert" style={styles.error}>
                {error}
              </Text>
            ) : null}
            <View>
              <Text style={styles.note}>
                Private testing • access expires after 30 minutes
              </Text>
            </View>
            {DIAGNOSTICS_ENABLED ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Open offline Diagnostics"
                style={styles.offlineEntry}
                onPress={() => setOffline(true)}
              >
                <Text style={styles.copy}>Diagnostics ↗</Text>
              </Pressable>
            ) : null}
          </KeyboardAvoidingView>
        </SafeAreaView>
      ) : null}
      {offline ? (
        <Modal visible onRequestClose={() => setOffline(false)}>
          <OfflineDiagnostics onClose={() => setOffline(false)} />
        </Modal>
      ) : null}
    </View>
  );
}
const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: "#02050b" },
  center: {
    flex: 1,
    justifyContent: "center",
    padding: 28,
    gap: 20,
    maxWidth: 520,
    width: "100%",
    alignSelf: "center",
  },
  brand: { color: "#a5d5f5", fontSize: 16, letterSpacing: 3 },
  title: { color: "#f3f6fb", fontSize: 36, lineHeight: 44 },
  copy: { color: "#aab8cc", fontSize: 16, lineHeight: 24 },
  loginOptions: { flexDirection: "row", gap: 16 },
  loginOption: { minHeight: 44, justifyContent: "center" },
  selectedOption: { color: "#badff7", fontSize: 16, lineHeight: 24, fontWeight: "600" },
  input: {
    minHeight: 52,
    borderColor: "#293a50",
    borderWidth: 1,
    borderRadius: 16,
    color: "#fff",
    padding: 16,
  },
  button: {
    minHeight: 52,
    backgroundColor: "#badff7",
    borderRadius: 16,
    justifyContent: "center",
    alignItems: "center",
  },
  buttonText: { fontSize: 16, color: "#061421", fontWeight: "600" },
  error: { color: "#ffc7bc", lineHeight: 22 },
  note: { color: "#8192a8", fontSize: 12, textAlign: "center" },
  offlineEntry: {
    alignSelf: "flex-end",
    minHeight: 44,
    justifyContent: "center",
  },
  offline: { flex: 1, backgroundColor: "#0a121e" },
  offlineContent: { padding: 24, gap: 20 },
});
