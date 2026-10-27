import { useState } from "react";
import { Linking, Platform, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import type { ToolDisplay } from "./types";

function GoogleMapsCredit() {
  return <Text numberOfLines={1} style={styles.google} ref={node => {
    if (Platform.OS === "web") (node as unknown as HTMLElement | null)?.setAttribute?.("translate", "no");
  }}>Google Maps</Text>;
}

export function LocationApproval({ acquiring, onShare, onPlace, onDecline }: {
  acquiring: boolean; onShare: () => void; onPlace: (place: string) => void; onDecline: () => void;
}) {
  const [place, setPlace] = useState("");
  return <View style={styles.card}>
    <Text style={styles.title}>Use your current location?</Text>
    <Text style={styles.copy}>Use it for this request with the weather or maps provider, or enter a city or address instead.</Text>
    <Pressable accessibilityRole="button" disabled={acquiring} onPress={onShare} style={styles.action}>
      <Text style={styles.link}>{acquiring ? "Getting your location…" : "Use current location"}</Text>
    </Pressable>
    <TextInput accessibilityLabel="City or address" placeholder="City or address" placeholderTextColor="#8998ac" value={place} onChangeText={setPlace} maxLength={200} style={styles.input} />
    <Pressable accessibilityRole="button" disabled={place.trim().length < 2} onPress={() => onPlace(place)} style={styles.action}>
      <Text style={styles.link}>Use this place</Text>
    </Pressable>
    <Pressable accessibilityRole="button" onPress={onDecline} style={styles.action}><Text style={styles.copy}>Don’t share location</Text></Pressable>
  </View>;
}

export function ToolResults({ results }: { results: ToolDisplay[] }) {
  return <>{results.filter(result => result.kind !== "location").map((result, index) => <View key={index} style={styles.card}>
    {result.kind === "weather" ? <>
      <Text style={styles.title}>{result.location}</Text>
      <Text style={styles.copy}>{result.current.temperature}{result.temperature_unit} · feels like {result.current.feels_like}{result.temperature_unit} · {result.current.conditions}</Text>
      <Text style={styles.copy}>Wind {result.current.wind_speed} {result.wind_unit}. Today: {result.today.low}–{result.today.high}{result.temperature_unit}{result.today.precipitation_probability !== null ? ` · ${result.today.precipitation_probability}% chance of precipitation` : ""}.</Text>
      <Text style={styles.note}>Current model estimate · {result.current.time} · {result.timezone}. Today’s values are forecasts.</Text>
    </> : result.kind === "places" ? <>
      <GoogleMapsCredit />
      <Text style={styles.copy}>This answer may include Google Maps information. Detailed sources are below.</Text>
      {result.places.map((place, i) => <Text style={styles.copy} key={place.ref}>{i + 1}. {place.label}</Text>)}
    </> : result.kind === "route" ? <>
      <GoogleMapsCredit />
      <Text style={styles.copy}>This answer may include Google Maps information. Detailed sources are below.</Text>
      <Text style={styles.title}>Estimated {result.travel_mode === "WALK" ? "walking" : "driving"} time</Text>
      <Text style={styles.copy}>{result.duration_seconds < 60 ? "Under 1 min" : `About ${Math.round(result.duration_seconds / 60)} min`} · {result.distance_meters < 1000 ? `${Math.round(result.distance_meters)} m` : `${(result.distance_meters / 1000).toFixed(1)} km`}</Text>
      <Text style={styles.note}>Estimate · no live traffic or navigation. {result.walking_warning}</Text>
    </> : null}
    {result.sources.map((source, i) => <Pressable key={i} accessibilityRole="link" accessibilityLabel={source.title} style={styles.action} onPress={() => { void Linking.openURL(source.url).catch(() => {}); }}>
      <Text style={styles.link}>{source.title} ↗</Text>
    </Pressable>)}
  </View>)}</>;
}
const styles = StyleSheet.create({
  card: { padding: 16, borderWidth: 1, borderColor: "#293a50", borderRadius: 16, gap: 8 },
  title: { color: "#eef6ff", fontSize: 16, fontWeight: "600" },
  copy: { color: "#aab8cc", lineHeight: 22 },
  note: { color: "#8192a8", lineHeight: 19, fontSize: 12 },
  link: { color: "#badff7", lineHeight: 22 },
  action: { minHeight: 44, justifyContent: "center" },
  google: { color: "#fff", fontSize: 14, fontWeight: "400", flexShrink: 0 },
  input: { minHeight: 48, color: "#fff", padding: 12, borderWidth: 1, borderColor: "#293a50", borderRadius: 12 },
});
