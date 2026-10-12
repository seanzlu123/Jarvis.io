import { StyleSheet, Text, View } from "react-native";
type Metadata = Record<string, unknown>;
function object(value: unknown): Metadata {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Metadata)
    : {};
}
function Section({ title, data }: { title: string; data: Metadata }) {
  return (
    <View style={styles.section}>
      <Text style={styles.title}>{title}</Text>
      {Object.entries(data).map(([key, value]) => (
        <View key={key} style={styles.row}>
          <Text style={styles.key}>{key.replace(/_/g, " ")}</Text>
          <Text selectable style={styles.value}>
            {value === null
              ? "Unavailable"
              : typeof value === "object"
                ? JSON.stringify(value)
                : String(value)}
          </Text>
        </View>
      ))}
    </View>
  );
}
export function DiagnosticsPanel({ report }: { report: Metadata }) {
  const capture = object(report.capture),
    environment = object(report.audio_environment),
    build = object(report.build);
  const active = object(report.active_trace);
  const terminals = Array.isArray(report.terminal_traces)
    ? report.terminal_traces
    : [];
  const trace = Object.keys(active).length ? active : object(terminals.at(-1));
  const events = Array.isArray(trace.events) ? trace.events : [];
  return (
    <View style={styles.panel}>
      <Section
        title="Build & capabilities"
        data={{
          app_version: build.app_version,
          revision: build.revision,
          source_fingerprint: build.source_fingerprint,
          dependencies: build.dependencies,
          native_module_present: report.native_pcm_available,
          experimental_pcm_enabled: report.native_pcm_enabled,
          physical_verified: false,
        }}
      />
      <Section
        title="Capture & clock comparison"
        data={{
          readiness: report.capture_ready,
          timing: capture.timing,
          reason: capture.reason,
          actual_rate: capture.sampleRate,
          channels: capture.channels,
          frames: capture.frames,
          captured_duration_ms: capture.sampleDurationMs,
          native_elapsed_ms: capture.nativeElapsedMs,
          difference_ms: capture.differenceMs,
          clock_domain: capture.clockDomain,
          observed_patch: capture.patch,
        }}
      />
      <Section title="Audio environment" data={environment} />
      <Section
        title="Connections & ownership"
        data={{
          backend_ready: report.backend_ready,
          recognizer: report.recognizer,
          controller: report.controller,
          identity: report.identity,
          interruption: report.interruption,
        }}
      />
      <Section title="Output & limits" data={object(report.output)} />
      {report.harness ? (
        <Section
          title="Offline audio test result"
          data={object(report.harness)}
        />
      ) : null}
      <Section
        title="Last safe failure"
        data={{
          reason: report.last_failure ?? null,
          terminal: trace.terminal ?? null,
        }}
      />
      <Section
        title="Latency availability"
        data={{
          stt_finalize: trace.stt_finalize ?? null,
          request_to_player_status: trace.request_to_player_status ?? null,
          acoustic_ttfa: trace.acoustic_ttfa ?? {
            value_ms: null,
            reason: "physical_measurement_required",
          },
        }}
      />
      <View style={styles.section}>
        <Text style={styles.title}>Progress timeline</Text>
        <Text style={styles.note}>
          Each row names its clock or duration domain. Independent clocks are never subtracted.
        </Text>
        {events.length ? (
          events.slice(0, 32).map((event: unknown, index: number) => {
            const e = object(event);
            return (
              <Text key={index} style={styles.timeline}>
                {String(e.stage)} · {String(e.domain)} ·{" "}
                {typeof e.time_ms === "number"
                  ? e.time_ms.toFixed(1)
                  : "unavailable"}{" "}
                ms
              </Text>
            );
          })
        ) : (
          <Text style={styles.note}>No turn trace yet.</Text>
        )}
      </View>
    </View>
  );
}
const styles = StyleSheet.create({
  panel: { gap: 20 },
  section: {
    gap: 8,
    borderBottomColor: "#243142",
    borderBottomWidth: 1,
    paddingBottom: 18,
  },
  title: { fontSize: 16, fontWeight: "600", color: "#dcebf8" },
  row: { gap: 4 },
  key: {
    fontSize: 11,
    color: "#8ba2bb",
    textTransform: "uppercase",
    letterSpacing: 0.5,
  },
  value: { fontSize: 13, lineHeight: 19, color: "#bccfe1" },
  note: { fontSize: 12, color: "#889eb5", lineHeight: 18 },
  timeline: { fontSize: 11, color: "#a9bfd3", lineHeight: 19 },
});
