import {
  DEFAULT_VOICE_PERSONA_ID,
  isVoicePersonaId,
  type VoicePersonaId,
} from './voicePersonas';

export const VOICE_PREFERENCE_KEY = 'jarvis.voice-persona.v1';

type PreferenceStorage = {
  getItem: (key: string) => Promise<string | null>;
  setItem: (key: string, value: string) => Promise<unknown>;
};

export function createVoicePreferenceStore(storage: PreferenceStorage) {
  return {
    async load(): Promise<VoicePersonaId> {
      const value = await storage.getItem(VOICE_PREFERENCE_KEY);
      return isVoicePersonaId(value) ? value : DEFAULT_VOICE_PERSONA_ID;
    },
    async save(id: VoicePersonaId): Promise<void> {
      if (!isVoicePersonaId(id)) throw new Error('Unknown voice persona.');
      await storage.setItem(VOICE_PREFERENCE_KEY, id);
    },
  };
}
