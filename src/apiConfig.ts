import { Platform } from 'react-native';

function resolveApiBaseUrl(): string {
  // Keep direct dot notation: Expo replaces this reference when bundling.
  // This is public configuration, never a place for provider credentials.
  const configured = process.env.EXPO_PUBLIC_API_BASE_URL;

  if (configured === undefined) {
    if (__DEV__ && Platform.OS === 'web') {
      return 'http://127.0.0.1:8000';
    }
    throw new Error(
      'Jarvis: set EXPO_PUBLIC_API_BASE_URL before starting Metro or building the app. ' +
      'Physical devices need the reachable backend host, not localhost or 127.0.0.1.',
    );
  }

  const value = configured.trim();
  const invalidMessage =
    'Jarvis: EXPO_PUBLIC_API_BASE_URL must be an absolute http:// or https:// URL ' +
    'with a host and no credentials, query, or fragment.';
  // Reject inputs URL() would silently repair, including missing scheme slashes.
  // Do not echo the supplied value: a mistaken configuration may contain secrets.
  if (!/^https?:\/\/[^/]/i.test(value) || /[\s\\?#]/.test(value)) {
    throw new Error(invalidMessage);
  }

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(invalidMessage);
  }
  if (!url.hostname || url.username || url.password) {
    throw new Error(invalidMessage);
  }
  const browserLoopback = Platform.OS === 'web' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (!__DEV__ && url.protocol === 'http:' && !browserLoopback) {
    throw new Error('Jarvis: Release builds require an HTTPS backend; loopback HTTP is reserved for local browser checks.');
  }
  return url.href.replace(/\/+$/, '');
}

// All backend calls share this value. Never derive it from the Metro host.
export const API_BASE_URL = resolveApiBaseUrl();
