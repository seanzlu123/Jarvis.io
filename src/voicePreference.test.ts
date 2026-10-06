import { describe, expect, it, vi } from 'vitest';
import {
  createVoicePreferenceStore,
  VOICE_PREFERENCE_KEY,
} from './voicePreference';
import { VOICE_PERSONAS, type VoicePersonaId } from './voicePersonas';

describe('voice preference', () => {
  it.each([null, '', 'unknown', 'kdmDKE6EkgrWrrykO9Qt'])(
    'restores Nova for missing or invalid stored value %s',
    async (value) => {
      const store = createVoicePreferenceStore({
        getItem: async () => value,
        setItem: vi.fn(),
      });
      expect(await store.load()).toBe('nova');
    },
  );

  it.each(VOICE_PERSONAS)(
    'persists and reloads $displayName by persona ID',
    async (persona) => {
      let stored: string | null = null;
      const storage = {
        getItem: async () => stored,
        setItem: vi.fn(async (_key: string, value: string) => {
          stored = value;
        }),
      };
      await createVoicePreferenceStore(storage).save(persona.id);
      expect(storage.setItem).toHaveBeenCalledWith(
        VOICE_PREFERENCE_KEY,
        persona.id,
      );
      expect(await createVoicePreferenceStore(storage).load()).toBe(persona.id);
    },
  );

  it('propagates a failed write instead of reporting a successful save', async () => {
    const store = createVoicePreferenceStore({
      getItem: async () => 'nova',
      setItem: async () => {
        throw new Error('Storage full');
      },
    });
    await expect(store.save('atlas')).rejects.toThrow('Storage full');
    expect(await store.load()).toBe('nova');
  });

  it('rejects arbitrary provider IDs before writing', async () => {
    const setItem = vi.fn();
    const store = createVoicePreferenceStore({
      getItem: async () => null,
      setItem,
    });
    await expect(
      store.save('provider-voice-id' as VoicePersonaId),
    ).rejects.toThrow();
    expect(setItem).not.toHaveBeenCalled();
  });
});
