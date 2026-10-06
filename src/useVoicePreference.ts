import { useEffect, useRef, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';

import { createVoicePreferenceStore } from './voicePreference';
import { DEFAULT_VOICE_PERSONA_ID, type VoicePersonaId } from './voicePersonas';

const store = createVoicePreferenceStore(AsyncStorage);

export function useVoicePreference() {
  const [activeId, setActiveId] = useState(DEFAULT_VOICE_PERSONA_ID);
  const activeIdRef = useRef<VoicePersonaId>(DEFAULT_VOICE_PERSONA_ID);
  const [ready, setReady] = useState(false);
  const [storageError, setStorageError] = useState('');

  useEffect(() => {
    let mounted = true;
    void store
      .load()
      .then((id) => {
        if (!mounted) return;
        activeIdRef.current = id;
        setActiveId(id);
      })
      .catch(() => {
        if (mounted)
          setStorageError(
            'Your saved voice could not be loaded. Nova is active for now.',
          );
      })
      .finally(() => {
        if (mounted) setReady(true);
      });
    return () => {
      mounted = false;
    };
  }, []);

  async function save(id: VoicePersonaId) {
    // A failed write must never appear as a successfully saved preference.
    await store.save(id);
    activeIdRef.current = id;
    setActiveId(id);
    setStorageError('');
  }

  return { activeId, activeIdRef, ready, storageError, save };
}
