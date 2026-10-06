/// <reference types="node" />
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { VOICE_PERSONAS } from './voicePersonas';
import manifest from '../assets/voice-previews/manifest.json';

describe('real bundled voice previews', () => {
  const assetMap = readFileSync(
    new URL('./voicePreviewAssets.ts', import.meta.url),
    'utf8',
  );

  it('has exactly the five allowed personas, with no demo assets or flags', () => {
    expect(Object.keys(manifest).sort()).toEqual(
      VOICE_PERSONAS.map((persona) => persona.id).sort(),
    );
    expect(assetMap).not.toContain('.wav');
    expect(assetMap).not.toContain('isPlaceholder');
    expect(assetMap.match(/require\(/g)).toHaveLength(5);
  });

  it.each(VOICE_PERSONAS)(
    '$displayName uses the real assigned voice and intact MP3',
    (persona) => {
      const entry = manifest[persona.id];
      expect(entry.provider).toBe('elevenlabs');
      expect(entry.voiceId).toBe(persona.elevenLabsVoiceId);
      expect(entry.text).toBe(persona.previewText);
      expect(entry.file).toBe(`${persona.id}.mp3`);
      expect(assetMap).toContain(
        `require('../assets/voice-previews/${entry.file}')`,
      );
      const bytes = readFileSync(
        new URL(`../assets/voice-previews/${entry.file}`, import.meta.url),
      );
      expect(bytes.length).toBe(entry.bytes);
      expect(bytes.length).toBeGreaterThan(1000);
      expect(
        bytes.subarray(0, 3).toString() === 'ID3' ||
          (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0),
      ).toBe(true);
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(
        entry.sha256,
      );
    },
  );
});
