import { Platform } from "react-native";
import * as SecureStore from "expo-secure-store";
import { API_BASE_URL } from "./apiConfig";
import { bounded, deadlines } from "./voiceV2/foundationConfig";

let accessToken: string | null = null;
let expiresAt = 0;
let principalId: string | null = null;
let credentialRevision = 0;
let enrollmentAbort: AbortController | null = null;
let storageTail: Promise<unknown> = Promise.resolve();
function storeSerial(work: () => Promise<unknown>) {
  const operation = storageTail.catch(() => {}).then(work);
  storageTail = operation.catch(() => {});
  return operation;
}
const observers = new Set<() => void>();
const storageKey = "jarvis.private.access.v1";
function notify() {
  for (const observer of observers) observer();
}
export const privateAccess = {
  subscribe(observer: () => void) {
    observers.add(observer);
    return () => {
      observers.delete(observer);
    };
  },
  ready() {
    return Boolean(accessToken && Date.now() < expiresAt);
  },
  principal() {
    return principalId;
  },
  expire() {
    if (accessToken && !this.ready()) void this.signOut();
  },
  token() {
    if (!this.ready()) throw new Error("private_access_required");
    return accessToken!;
  },
  async restore() {
    if (Platform.OS === "web") return; // Browser credentials stay in memory.
    const revision = credentialRevision;
    try {
      const stored = await bounded(
        SecureStore.getItemAsync(storageKey),
        1000,
        "secure_storage_timeout",
      );
      if (!stored || revision !== credentialRevision) return;
      const value = JSON.parse(stored);
      if (
        typeof value.token === "string" &&
        typeof value.principal === "string" &&
        typeof value.expires === "number" &&
        value.expires > Date.now()
      ) {
        accessToken = value.token;
        expiresAt = value.expires;
        principalId = value.principal;
        notify();
      }
    } catch {
      /* Missing native secure storage never falls back to plaintext. */
    }
  },
  async enroll(code: string) {
    const revision = ++credentialRevision;
    enrollmentAbort?.abort();
    const controller = new AbortController();
    enrollmentAbort = controller;
    try {
      const result = await bounded(
        (async () => {
          const response = await fetch(`${API_BASE_URL}/auth/enroll`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ code: code.trim() }),
            signal: controller.signal,
          });
          if (!response.ok) throw new Error("enrollment_failed");
          return response.json();
        })(),
        deadlines.token,
        "enrollment_timeout",
      );
      if (revision !== credentialRevision)
        throw new Error("enrollment_cancelled");
      if (
        typeof result.access_token !== "string" ||
        result.expires_in_seconds !== 1800 ||
        typeof result.principal !== "string"
      )
        throw new Error("enrollment_failed");
      accessToken = result.access_token;
      expiresAt = Date.now() + result.expires_in_seconds * 1000;
      principalId = result.principal;
      if (Platform.OS !== "web") {
        const serialized = JSON.stringify({
          token: accessToken,
          expires: expiresAt,
          principal: principalId,
        });
        try {
          await bounded(
            storeSerial(() => SecureStore.setItemAsync(storageKey, serialized)),
            1000,
            "secure_storage_timeout",
          );
        } catch {
          /* An in-memory session is safe; persistent login may be unavailable. */
        }
      }
      if (revision === credentialRevision) notify();
    } finally {
      controller.abort();
      if (enrollmentAbort === controller) enrollmentAbort = null;
    }
  },
  async signOut() {
    ++credentialRevision;
    enrollmentAbort?.abort();
    enrollmentAbort = null;
    accessToken = null;
    expiresAt = 0;
    notify();
    if (Platform.OS !== "web") {
      try {
        await storeSerial(() => SecureStore.deleteItemAsync(storageKey));
      } catch {}
    }
  },
};

export async function authenticatedFetch(
  input: string,
  init: RequestInit = {},
) {
  const headers = new Headers(init.headers);
  const token = privateAccess.token();
  headers.set("Authorization", `Bearer ${token}`);
  const response = await fetch(input, { ...init, headers });
  if (response.status === 401) {
    if (accessToken === token) void privateAccess.signOut();
    throw new Error("private_access_required");
  }
  return response;
}
