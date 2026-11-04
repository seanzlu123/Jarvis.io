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
import { localDeveloperBackend, privateAccess, supportsDeveloperLogin } from "./privateAccess";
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
  const [recoveryMode, setRecoveryMode] = useState(false);
  const [restoring, setRestoring] = useState(Platform.OS !== "web" && !privateAccess.ready());
  useEffect(() => {
    let active = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    async function discover() {
      const available = await supportsDeveloperLogin();
      if (!active) return;
      setDeveloperAvailable(available);
      if (!available) setDeveloperMode(false);
      // Metro can be ready before the backend. Recover without a page reload,
      // and never poll hosted, native or release configurations.
      if (!available && !ready && localDeveloperBackend()) {
        retry = setTimeout(() => void discover(), 3000);
      }
    }
    void discover();
    return () => { active = false; clearTimeout(retry); };
  }, [ready]);
  useEffect(() => {
    const unsubscribe = privateAccess.subscribe(() => {
      setReady(privateAccess.ready());
      setRestoring(privateAccess.restoring());
      if (!privateAccess.ready() && privateAccess.principal() === null) {
        setDeveloperMode(false);
        setRecoveryMode(false);
        setCode("");
      }
    });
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
    if (busy || restoring || !code.trim()) return;
    setBusy(true);
    setError("");
    try {
      if (developerMode) await privateAccess.developerSignIn(code);
      else if (recoveryMode) await privateAccess.enroll(code);
      else await privateAccess.signIn(code);
      setCode("");
    } catch (failure) {
      setCode("");
      setError(
        failure instanceof Error && failure.message === "secure_storage_unavailable"
          ? "Could not securely save your sign-in. Unlock your device and try again."
          : failure instanceof Error && ["developer_login_limited", "private_login_limited"].includes(failure.message)
            ? "Too many attempts. Wait a minute, then try again."
            : developerMode
              ? "Could not sign in. Check your developer passcode and local backend."
              : recoveryMode
                ? "That recovery code could not be used. Ask for a fresh enrollment code."
                : "Could not sign in. Check your private passphrase and connection.",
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
              {restoring ? "Restoring your secure sign-in…" : developerMode
                ? "Use your developer passcode with the backend running locally on this computer."
                : recoveryMode ? "Enter a short-lived enrollment code from your operator."
                  : "Enter your permanent private passphrase to begin."}
            </Text>
            {developerAvailable ? (
              <View style={styles.loginOptions}>
                {([false, true] as const).map((developer) => (
                  <Pressable
                    key={String(developer)}
                    accessibilityRole="button"
                    accessibilityState={{ selected: developerMode === developer }}
                    disabled={busy || restoring}
                    onPress={() => { setDeveloperMode(developer); setRecoveryMode(false); setCode(""); setError(""); }}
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
              accessibilityLabel={developerMode ? "Developer passcode" : recoveryMode ? "Enrollment recovery code" : "Private access code"}
              placeholder={developerMode ? "Developer passcode" : recoveryMode ? "Enrollment recovery code" : "Private access code"}
              placeholderTextColor="#78869c"
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              value={code}
              onChangeText={setCode}
              editable={!busy && !restoring}
              style={styles.input}
              onSubmitEditing={() => void signIn()}
            />
            <Pressable
              accessibilityRole="button"
              disabled={busy || restoring || !code.trim()}
              onPress={() => void signIn()}
              style={styles.button}
            >
              <Text style={styles.buttonText}>
                {restoring ? "Restoring sign-in…" : busy ? "Connecting…" : "Continue"}
              </Text>
            </Pressable>
            {error ? (
              <Text accessibilityRole="alert" style={styles.error}>
                {error}
              </Text>
            ) : null}
            <View>
              <Text style={styles.note}>
                {recoveryMode || developerMode ? "Private testing • session access" : Platform.OS === "web"
                  ? "Private testing • signed in for this browser session"
                  : "Stay signed in on this device for up to 90 days"}
              </Text>
            </View>
            <Pressable accessibilityRole="button" disabled={busy || restoring}
              onPress={() => { setRecoveryMode(!recoveryMode); setDeveloperMode(false); setCode(""); setError(""); }}>
              <Text style={styles.copy}>{recoveryMode ? "Use permanent private code" : "Use an enrollment recovery code"}</Text>
            </Pressable>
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
