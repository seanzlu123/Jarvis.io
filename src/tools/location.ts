import { Platform } from "react-native";
import * as Location from "expo-location";

export type LocationFix = { latitude: number; longitude: number; accuracy: number; timestamp: number };
export type LocationReply = {
  status: "granted" | "named_location" | "denied" | "unavailable" | "timeout";
  fix: LocationFix | null;
  location: string | null;
};
export function validFix(fix: LocationFix, now = Date.now()) {
  return [fix.latitude, fix.longitude, fix.accuracy, fix.timestamp].every(Number.isFinite) &&
    Math.abs(fix.latitude) <= 90 && Math.abs(fix.longitude) <= 180 &&
    fix.accuracy >= 0 && fix.accuracy <= 1000 && now - fix.timestamp >= -5000 && now - fix.timestamp <= 60000;
}

// This function is called only from the visible approval action. There is no
// startup lookup, background tracking, storage, IP fallback, or diagnostic data.
export function getCurrentLocation(signal: AbortSignal): Promise<LocationReply> {
  return new Promise((resolve) => {
    let finished = false;
    let dispose: (() => void) | null = null;
    const finish = (result: LocationReply) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", cancelled);
      dispose?.();
      resolve(result);
    };
    const failed = (status: LocationReply["status"]) => finish({ status, fix: null, location: null });
    const cancelled = () => failed("unavailable");
    const timer = setTimeout(() => failed("timeout"), 15000);
    signal.addEventListener("abort", cancelled, { once: true });
    if (signal.aborted) { cancelled(); return; }
    const accept = (position: { coords: { latitude: number; longitude: number; accuracy: number | null }; timestamp: number }) => {
      const fix = { latitude: position.coords.latitude, longitude: position.coords.longitude,
        accuracy: position.coords.accuracy ?? Infinity, timestamp: position.timestamp };
      if (validFix(fix)) finish({ status: "granted", fix, location: null });
      // A stale/poor fix never becomes a silent substitute; keep waiting within
      // the same deadline for a usable fix, then report timeout.
    };
    if (Platform.OS === "web") {
      if (typeof navigator === "undefined" || !navigator.geolocation) { failed("unavailable"); return; }
      try {
        const watch = navigator.geolocation.watchPosition(accept, (error) => failed(error.code === 1 ? "denied" : error.code === 3 ? "timeout" : "unavailable"),
          { enableHighAccuracy: false, maximumAge: 60000, timeout: 12000 });
        dispose = () => navigator.geolocation.clearWatch(watch);
        if (finished) dispose();
      } catch { failed("unavailable"); }
      return;
    }
    void (async () => {
      try {
        const permission = await Location.requestForegroundPermissionsAsync();
        if (finished) return;
        if (!permission.granted) { failed("denied"); return; }
        const cached = await Location.getLastKnownPositionAsync({ maxAge: 60000, requiredAccuracy: 1000 });
        if (finished) return;
        if (cached) accept(cached);
        if (finished) return;
        const subscription = await Location.watchPositionAsync({ accuracy: Location.Accuracy.Balanced, timeInterval: 1000, distanceInterval: 0 }, accept,
          () => failed("unavailable"));
        dispose = () => subscription.remove();
        if (finished) dispose();
      } catch { failed("unavailable"); }
    })();
  });
}
