export type SpeechChunkerConfig = {
  firstChunkMinChars: number;
  laterChunkMinChars: number;
  hardMaxChars: number;
};

export const DEFAULT_SPEECH_CHUNKER_CONFIG: SpeechChunkerConfig = {
  firstChunkMinChars: 36,
  laterChunkMinChars: 72,
  hardMaxChars: 180,
};

const ABBREVIATION = /(?:\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|etc)|\b[A-Z])\.$/;

function isSafeSentenceBoundary(text: string, index: number) {
  const char = text[index];
  if (!'.?!;:'.includes(char)) return false;
  if (
    char === '.' &&
    /\d/.test(text[index - 1] ?? '') &&
    /\d/.test(text[index + 1] ?? '')
  ) return false;
  if (char === '.' && ABBREVIATION.test(text.slice(0, index + 1))) return false;
  return index === text.length - 1 || /\s/.test(text[index + 1]);
}

export class SpeechPhraseChunker {
  private buffer = '';
  private emitted = 0;

  constructor(private readonly config = DEFAULT_SPEECH_CHUNKER_CONFIG) {}

  push(delta: string) {
    this.buffer += delta;
    return this.drain(false);
  }

  flush() {
    return this.drain(true);
  }

  private drain(force: boolean) {
    const chunks: string[] = [];
    while (this.buffer.trim()) {
      const minChars =
        this.emitted === 0
          ? this.config.firstChunkMinChars
          : this.config.laterChunkMinChars;
      let splitAt = -1;
      for (let index = 0; index < this.buffer.length; index += 1) {
        if (index + 1 >= minChars && isSafeSentenceBoundary(this.buffer, index)) {
          splitAt = index + 1;
          break;
        }
      }

      if (splitAt < 0 && this.buffer.length >= this.config.hardMaxChars) {
        const window = this.buffer.slice(0, this.config.hardMaxChars + 1);
        splitAt = Math.max(window.lastIndexOf(', '), window.lastIndexOf(' '));
        if (splitAt > 0) splitAt += window[splitAt] === ',' ? 1 : 0;
      }
      if (splitAt < 0 && force) splitAt = this.buffer.length;
      if (splitAt < 0) break;

      const chunk = this.buffer.slice(0, splitAt).trim();
      this.buffer = this.buffer.slice(splitAt).trimStart();
      if (chunk) {
        chunks.push(chunk);
        this.emitted += 1;
      }
    }
    return chunks;
  }
}
