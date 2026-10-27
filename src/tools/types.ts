export const toolNames = ["get_weather", "get_current_location", "search_places", "compute_routes"] as const;
export type ToolName = typeof toolNames[number];
export type ToolSource = { title: string; url: string };
export type WeatherPoint = { time: string; temperature: number; feels_like: number; conditions: string; precipitation_probability: number | null; wind_speed: number };
export type ToolDisplay =
  | { kind: "weather"; location: string; timezone: string; retrieved_at: string; temperature_unit: "°C" | "°F"; wind_unit: "km/h" | "mph"; current: WeatherPoint; today: { date: string; high: number; low: number; precipitation_probability: number | null; conditions: string }; hourly: WeatherPoint[]; sources: ToolSource[]; current_is_model_estimate: boolean }
  | { kind: "places"; summary: string; places: { ref: string; label: string; source: ToolSource }[]; sources: ToolSource[] }
  | { kind: "route"; destination_ref: string; travel_mode: "WALK" | "DRIVE"; duration_seconds: number; distance_meters: number; estimated: boolean; walking_warning: string | null; sources: ToolSource[] }
  | { kind: "location"; status: "granted" | "named_location"; location: string | null; message: string; sources: ToolSource[] };

export function safeSource(source: unknown): source is ToolSource {
  if (!source || typeof source !== "object") return false;
  const s = source as ToolSource;
  if (typeof s.title !== "string" || !s.title.length || s.title.length > 300 || typeof s.url !== "string" || s.url.length > 2048) return false;
  try {
    const u = new URL(s.url);
    return u.protocol === "https:" && !u.username && !u.password && (!u.port || u.port === "443") &&
      ![...u.searchParams.keys()].some(k => ["key", "api_key", "apikey", "token", "access_token", "authorization"].includes(k.toLowerCase())) &&
      (["open-meteo.com", "www.geonames.org", "maps.google.com", "maps.app.goo.gl"].includes(u.hostname) ||
       (["google.com", "www.google.com"].includes(u.hostname) && (u.pathname.startsWith("/maps") || u.pathname === "/search")));
  } catch { return false; }
}
const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
const text = (v: unknown, max = 300): v is string => typeof v === "string" && v.length <= max;
function weatherPoint(p: WeatherPoint) {
  return p && text(p.time, 40) && finite(p.temperature) && finite(p.feels_like) && text(p.conditions, 80) && finite(p.wind_speed) &&
    (p.precipitation_probability === null || (finite(p.precipitation_probability) && p.precipitation_probability >= 0 && p.precipitation_probability <= 100));
}
export function validToolDisplay(value: unknown): value is ToolDisplay {
  if (!value || typeof value !== "object" || JSON.stringify(value).length > 16384) return false;
  const v = value as ToolDisplay;
  if (!Array.isArray(v.sources) || v.sources.length > 8 || !v.sources.every(safeSource)) return false;
  switch (v.kind) {
    case "weather": return text(v.location, 200) && text(v.timezone, 80) && text(v.retrieved_at, 40) && ["°C", "°F"].includes(v.temperature_unit) && ["km/h", "mph"].includes(v.wind_unit) && weatherPoint(v.current) &&
      v.today && text(v.today.date, 20) && finite(v.today.high) && finite(v.today.low) && text(v.today.conditions, 80) &&
      (v.today.precipitation_probability === null || (finite(v.today.precipitation_probability) && v.today.precipitation_probability >= 0 && v.today.precipitation_probability <= 100)) &&
      Array.isArray(v.hourly) && v.hourly.length <= 6 && v.hourly.every(weatherPoint) && v.sources.length > 0 && v.current_is_model_estimate === true;
    case "places": return text(v.summary, 2500) && Array.isArray(v.places) && v.places.length <= 5 && v.places.every(p => /^place_[a-f0-9]{16}$/.test(p.ref) && text(p.label) && safeSource(p.source));
    case "route": return /^place_[a-f0-9]{16}$/.test(v.destination_ref) && ["WALK", "DRIVE"].includes(v.travel_mode) && finite(v.duration_seconds) && v.duration_seconds >= 0 && v.duration_seconds <= 604800 && finite(v.distance_meters) && v.distance_meters >= 0 && v.distance_meters <= 40000000 && v.estimated === true && (v.walking_warning === null || text(v.walking_warning, 200)) && v.sources.length > 0;
    case "location": return ["granted", "named_location"].includes(v.status) && (v.location === null || text(v.location, 200)) && text(v.message) && v.sources.length === 0;
    default: return false;
  }
}
export const toolLabels: Record<ToolName, string> = {
  get_weather: "Checking weather…", get_current_location: "Checking location…",
  search_places: "Finding nearby places…", compute_routes: "Checking travel time…",
};
