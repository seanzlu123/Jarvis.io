export type VoiceEngine = 'v1' | 'v2';

export function resolveVoiceEngine(value: string | undefined): VoiceEngine {
  return value?.trim().toLowerCase() === 'v2' ? 'v2' : 'v1';
}

// Expo statically substitutes direct EXPO_PUBLIC_* references at bundle time.
export const VOICE_ENGINE = resolveVoiceEngine(
  process.env.EXPO_PUBLIC_VOICE_ENGINE,
);
