import type { VoicePersonaId } from './voicePersonas';

// Real ElevenLabs samples generated once with the backend's configured model.
// Preview presses are local-only. Provenance/hashes: assets/voice-previews/manifest.json.
export const VOICE_PREVIEWS: Record<VoicePersonaId, { source: number }> = {
  nova: {
    source: require('../assets/voice-previews/nova.mp3'),
  },
  atlas: {
    source: require('../assets/voice-previews/atlas.mp3'),
  },
  lyra: {
    source: require('../assets/voice-previews/lyra.mp3'),
  },
  echo: {
    source: require('../assets/voice-previews/echo.mp3'),
  },
  orion: {
    source: require('../assets/voice-previews/orion.mp3'),
  },
};
