import personas from '../shared/voice-personas.json';

export type VoicePersonaId = 'nova' | 'atlas' | 'lyra' | 'echo' | 'orion';
export type VoicePersona = {
  id: VoicePersonaId;
  displayName: string;
  description: string;
  elevenLabsVoiceId: string;
  previewText: string;
  color: string;
  highlight: string;
  shadow: string;
  ring: boolean;
};

// This catalog is also the backend allowlist. Preferences and requests carry
// the stable Jarvis persona ID, never a caller-supplied provider voice ID.
export const VOICE_PERSONAS = personas as readonly VoicePersona[];
export const DEFAULT_VOICE_PERSONA_ID: VoicePersonaId = 'nova';

export function isVoicePersonaId(value: unknown): value is VoicePersonaId {
  return VOICE_PERSONAS.some((persona) => persona.id === value);
}

export function getVoicePersona(id: VoicePersonaId): VoicePersona {
  return VOICE_PERSONAS.find((persona) => persona.id === id)!;
}
