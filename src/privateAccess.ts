import { Platform } from "react-native";
import * as SecureStore from "expo-secure-store";
import { API_BASE_URL } from "./apiConfig";
import { bounded, deadlines } from "./voiceV2/foundationConfig";

type AccessReply = { access_token: string; expires_in_seconds: 1800; principal: string };
type DeviceReply = AccessReply & { device_token: string; device_expires_in_seconds: 7776000 };
const storageKey = "jarvis.private.access.v1";
const refreshWindow = 60_000;
let accessToken: string | null = null;
let expiresAt = 0;
let deviceToken: string | null = null;
let deviceExpiresAt = 0;
let principalId: string | null = null;
let credentialRevision = 0;
let exchangeAbort: AbortController | null = null;
let refreshAbort: AbortController | null = null;
let refreshFlight: { revision: number; promise: Promise<void> } | null = null;
let restoreFlight: Promise<void> | null = null;
let restoring = false;
let restoreAllowed = true;
let refreshRetryAt = 0;
let storageTail: Promise<unknown> = Promise.resolve();
const observers = new Set<() => void>();
function notify() { for (const observer of observers) observer(); }
function storeSerial(work: () => Promise<unknown>) {
  const operation = storageTail.catch(() => {}).then(work);
  storageTail = operation.catch(() => {});
  return operation;
}
function credential(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 3500;
}
function validAccess(value: unknown): value is AccessReply {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return credential(v.access_token) && v.expires_in_seconds === 1800 &&
    typeof v.principal === "string" && v.principal.length > 0 && v.principal.length <= 80;
}
function validDevice(value: unknown): value is DeviceReply {
  return validAccess(value) && credential((value as DeviceReply).device_token) &&
    (value as DeviceReply).device_expires_in_seconds === 7776000;
}
function ready() { return Boolean(accessToken && Date.now() < expiresAt); }
function renewable() { return Boolean(deviceToken && Date.now() < deviceExpiresAt); }
async function persist(revision: number) {
  if (Platform.OS === "web") return; // Neither credential persists in a browser.
  const serialized = JSON.stringify({ token: accessToken, expires: expiresAt, principal: principalId,
    deviceToken, deviceExpires: deviceExpiresAt, apiBase: API_BASE_URL });
  await bounded(storeSerial(() => revision === credentialRevision
    ? SecureStore.setItemAsync(storageKey, serialized) : Promise.resolve()), 1000, "secure_storage_timeout");
}
async function clearSession() {
  ++credentialRevision;
  exchangeAbort?.abort();
  refreshAbort?.abort();
  exchangeAbort = refreshAbort = null;
  refreshFlight = null;
  accessToken = deviceToken = principalId = null;
  expiresAt = deviceExpiresAt = refreshRetryAt = 0;
  restoring = false;
  restoreAllowed = false;
  notify();
  if (Platform.OS !== "web") {
    try {
      await bounded(storeSerial(() => SecureStore.deleteItemAsync(storageKey)), 1000, "secure_storage_timeout");
    } catch {
      // The caller must not report a complete logout if deletion failed/timed
      // out. Memory stays cleared and in-process restoration stays disabled.
      return false;
    }
  }
  return true;
}
export function localDeveloperBackend() {
  if (typeof __DEV__ === "undefined" || !__DEV__ || Platform.OS !== "web") return false;
  try {
    const url = new URL(API_BASE_URL);
    return ["http:", "https:"].includes(url.protocol) &&
      ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) &&
      !url.username && !url.password && url.pathname === "/";
  } catch { return false; }
}

export async function supportsDeveloperLogin(): Promise<boolean> {
  if (!localDeveloperBackend()) return false;
  const controller = new AbortController();
  try {
    return await bounded((async () => {
      const response = await fetch(`${API_BASE_URL}/auth/capabilities`, {
        signal: controller.signal, redirect: "error", cache: "no-store",
      });
      return response.ok && (await response.json()).developer_login === true;
    })(), 2000, "capabilities_timeout");
  } catch { return false; }
  finally { controller.abort(); }
}

async function refreshAccess(): Promise<void> {
  const revision = credentialRevision;
  if (refreshFlight?.revision === revision) return refreshFlight.promise;
  if (!renewable() || exchangeAbort) throw new Error("private_access_required");
  const token = deviceToken!;
  const principal = principalId;
  const controller = new AbortController();
  refreshAbort = controller;
  const promise = (async () => {
    try {
      const result = await bounded((async () => {
        const response = await fetch(`${API_BASE_URL}/auth/refresh`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ device_token: token }), signal: controller.signal,
          redirect: "error", cache: "no-store",
        });
        if (response.status === 401 || response.status === 403) throw new Error("private_refresh_invalid");
        if (!response.ok) throw new Error("private_refresh_unavailable");
        return response.json();
      })(), deadlines.token, "private_refresh_unavailable");
      if (revision !== credentialRevision || token !== deviceToken) throw new Error("enrollment_cancelled");
      if (!validAccess(result) || result.principal !== principal) throw new Error("private_refresh_invalid");
      accessToken = result.access_token;
      expiresAt = Date.now() + result.expires_in_seconds * 1000;
      refreshRetryAt = 0;
      try { await persist(revision); } catch { /* The existing stored device proof remains usable. */ }
      if (revision !== credentialRevision || token !== deviceToken) throw new Error("enrollment_cancelled");
      notify();
    } catch (error) {
      if (revision === credentialRevision && token === deviceToken) {
        if (error instanceof Error && error.message === "private_refresh_invalid") await clearSession();
        else {
          refreshRetryAt = Date.now() + 30_000;
          if (!ready()) { accessToken = null; expiresAt = 0; notify(); }
        }
      }
      // Never pass through a response body, platform exception, or credential.
      throw new Error("private_access_required");
    } finally {
      controller.abort();
      if (refreshAbort === controller) refreshAbort = null;
    }
  })();
  const flight = { revision, promise };
  refreshFlight = flight;
  try { await promise; }
  finally { if (refreshFlight === flight) refreshFlight = null; }
}

async function exchange(method: "enroll" | "developer" | "private-login", supplied: string) {
  if (method === "developer" && !localDeveloperBackend()) throw new Error("developer_login_unavailable");
  const revision = ++credentialRevision;
  exchangeAbort?.abort();
  refreshAbort?.abort();
  refreshFlight = null;
  const controller = new AbortController();
  exchangeAbort = controller;
  try {
    const result = await bounded((async () => {
      const response = await fetch(`${API_BASE_URL}/auth/${method}`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(method === "developer" ? { passcode: supplied } : { code: supplied }),
        signal: controller.signal, redirect: "error", cache: "no-store",
      });
      if (response.status === 429 && method !== "enroll")
        throw new Error(method === "developer" ? "developer_login_limited" : "private_login_limited");
      if (!response.ok) throw new Error("enrollment_failed");
      return response.json();
    })(), deadlines.token, "enrollment_timeout");
    if (revision !== credentialRevision) throw new Error("enrollment_cancelled");
    if (!validAccess(result) || (method === "private-login" && !validDevice(result)))
      throw new Error("enrollment_failed");
    accessToken = result.access_token;
    expiresAt = Date.now() + result.expires_in_seconds * 1000;
    principalId = result.principal;
    const device = method === "private-login" && validDevice(result) ? result : null;
    deviceToken = device?.device_token ?? null;
    deviceExpiresAt = device ? Date.now() + device.device_expires_in_seconds * 1000 : 0;
    refreshRetryAt = 0;
    try { await persist(revision); }
    catch {
      if (method === "private-login" && revision === credentialRevision) {
        await clearSession();
        throw new Error("secure_storage_unavailable");
      }
      // Recovery enrollment/local browser login can still use an in-memory session.
    }
    if (revision !== credentialRevision) throw new Error("enrollment_cancelled");
    restoreAllowed = true;
    notify();
  } catch (error) {
    const safe = ["developer_login_limited", "private_login_limited", "enrollment_failed",
      "enrollment_timeout", "enrollment_cancelled", "secure_storage_unavailable"];
    throw new Error(error instanceof Error && safe.includes(error.message) ? error.message : "enrollment_failed");
  } finally {
    supplied = "";
    controller.abort();
    if (exchangeAbort === controller) exchangeAbort = null;
  }
}

export const privateAccess = {
  subscribe(observer: () => void) { observers.add(observer); return () => { observers.delete(observer); }; },
  ready,
  principal() { return principalId; },
  restoring() { return restoring; },
  token() {
    if (!ready()) throw new Error("private_access_required");
    return accessToken!;
  },
  async freshToken(minimumValidity = refreshWindow): Promise<string> {
    if (ready() && (!renewable() || expiresAt - Date.now() > minimumValidity)) return this.token();
    if (renewable()) await refreshAccess();
    if (!ready()) {
      if (!renewable()) await clearSession();
      throw new Error("private_access_required");
    }
    return this.token();
  },
  expire() {
    if (exchangeAbort) return;
    if ((accessToken && !ready()) || (deviceToken && !renewable() && !ready())) {
      if (!renewable()) { void clearSession(); return; }
      accessToken = null; expiresAt = 0; notify();
    }
    if (renewable() && (!ready() || expiresAt - Date.now() <= refreshWindow) && Date.now() >= refreshRetryAt)
      void refreshAccess().catch(() => {});
  },
  async restore(): Promise<void> {
    if (Platform.OS === "web" || ready() || !restoreAllowed) return;
    if (restoreFlight) return restoreFlight;
    const revision = credentialRevision;
    restoring = true;
    const promise = (async () => {
      try {
        const stored = await bounded(SecureStore.getItemAsync(storageKey), 1000, "secure_storage_timeout");
        if (!stored || revision !== credentialRevision) return;
        if (stored.length > 12_288) throw new Error();
        const value = JSON.parse(stored);
        if (!value || typeof value !== "object" || typeof value.principal !== "string" ||
            !value.principal || value.principal.length > 80 ||
            (value.apiBase !== undefined && value.apiBase !== API_BASE_URL)) throw new Error();
        const hasDevice = credential(value.deviceToken) && Number.isFinite(value.deviceExpires) &&
          value.deviceExpires > Date.now() && value.deviceExpires <= Date.now() + 7776000_000 &&
          value.apiBase === API_BASE_URL;
        if (hasDevice) { deviceToken = value.deviceToken; deviceExpiresAt = value.deviceExpires; }
        if (credential(value.token) && Number.isFinite(value.expires) && value.expires > Date.now()) {
          accessToken = value.token; expiresAt = value.expires;
        }
        if (!accessToken && !hasDevice) throw new Error();
        principalId = value.principal;
        if (hasDevice && (!ready() || expiresAt - Date.now() <= refreshWindow)) await refreshAccess();
      } catch {
        if (revision === credentialRevision && !deviceToken && !accessToken) await clearSession();
      } finally {
        if (revision === credentialRevision) { restoring = false; notify(); }
      }
    })();
    restoreFlight = promise;
    try { await promise; }
    finally { if (restoreFlight === promise) restoreFlight = null; }
  },
  async signIn(passphrase: string) { return exchange("private-login", passphrase); },
  async enroll(code: string) { return exchange("enroll", code.trim()); },
  async developerSignIn(passcode: string) { return exchange("developer", passcode); },
  exchange,
  async signOut() {
    if (!await clearSession()) throw new Error("secure_storage_unavailable");
  },
};

export async function authenticatedFetch(input: string, init: RequestInit = {}) {
  const revision = credentialRevision;
  const token = ready() && (!renewable() || expiresAt - Date.now() > refreshWindow)
    ? privateAccess.token() : await privateAccess.freshToken();
  if (revision !== credentialRevision || init.signal?.aborted) throw new Error("private_access_required");
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${token}`);
  const response = await fetch(input, { ...init, headers });
  if (response.status === 401) {
    if (revision === credentialRevision && accessToken === token) {
      if (renewable()) { try { await refreshAccess(); } catch {} }
      else await clearSession();
    }
    // Refresh future requests, but never replay potentially paid work.
    throw new Error("private_access_required");
  }
  return response;
}
