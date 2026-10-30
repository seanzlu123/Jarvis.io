import { useRef, useState } from "react";
import { Alert, Platform, Share, Text } from "react-native";
import { DiagnosticsPanel } from "../voiceV2/DiagnosticsPanel";
import type { useFoundationSession } from "../voiceV2/useFoundationSession";
import type { IsolationMode } from "../voiceV2/audioIsolation";
import { ProductSheet, QuietButton, ui } from "./ProductUI";

export function ProductDiagnostics({ voice, onClose, onTesting }: {
  voice: ReturnType<typeof useFoundationSession>; onClose: () => void; onTesting: (testing: boolean) => void;
}) {
  const [copied, setCopied] = useState(false);
  const [testing, setTesting] = useState(false);
  const running = useRef(false);
  async function copy() {
    const report = JSON.stringify({ schema: 1, ...voice.diagnostics }, null, 2);
    try {
      if (Platform.OS === "web") await navigator.clipboard.writeText(report);
      else await Share.share({ message: report, title: "Jarvis diagnostic report" });
      setCopied(true);
    } catch { setCopied(false); }
  }
  async function run(mode: IsolationMode) {
    if (running.current) return;
    running.current = true; setTesting(true); onTesting(true);
    try { await voice.isolate(mode); }
    finally { running.current = false; setTesting(false); onTesting(false); }
  }
  function confirm(mode: IsolationMode) {
    if (Platform.OS === "web") {
      if (window.confirm("End the voice session and run ten offline audio cycles?")) void run(mode);
    } else Alert.alert("Run audio test?", "This ends the current voice session. Your conversation stays in this session.", [
      { text: "Cancel", style: "cancel" }, { text: "End session and test", onPress: () => void run(mode) },
    ]);
  }
  return <ProductSheet title="Diagnostics" onClose={() => { if (!testing) onClose(); }}>
    <Text style={ui.resourceNotice}>Metadata only. Timing is unverified until device calibration; player status does not prove audible sound.</Text>
    <QuietButton label={copied ? "Report copied" : "Copy / share report"} onPress={() => void copy()} />
    <DiagnosticsPanel report={voice.diagnostics} />
    <Text style={ui.section}>Offline audio isolation</Text>
    <Text style={ui.resourceNotice}>Ten cycles of the bundled chime. No provider calls. These tests explicitly end the voice session.</Text>
    <QuietButton label="Test playback · microphone off" disabled={testing} onPress={() => confirm("mic_off")} />
    <QuietButton label="Test capture · default player" disabled={testing} onPress={() => confirm("capture_default_player")} />
    <QuietButton label="Test capture · retained session" disabled={testing} onPress={() => confirm("capture_retained_player")} />
    {testing ? <QuietButton label="Cancel audio test" onPress={voice.cancelHarness} /> : null}
  </ProductSheet>;
}
