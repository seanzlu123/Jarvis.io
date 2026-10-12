const SCRIBE_PCM_SAMPLE_RATES = new Set([8_000, 16_000, 22_050, 24_000, 44_100, 48_000]);

export function scribeSampleRate(actualSampleRate: number) {
  const rounded = Math.round(actualSampleRate);
  return SCRIBE_PCM_SAMPLE_RATES.has(rounded) ? rounded : 16_000;
}

export function scribePcmFormat(sampleRate: number) {
  if (!SCRIBE_PCM_SAMPLE_RATES.has(sampleRate)) {
    throw new Error(`Unsupported realtime PCM sample rate: ${sampleRate}`);
  }
  return `pcm_${sampleRate}`;
}

export function downmixInt16Pcm(data: ArrayBuffer, channels: number) {
  if (!Number.isInteger(channels) || channels < 1) {
    throw new Error('PCM channel count must be a positive integer.');
  }
  const input = new Int16Array(data);
  if (channels === 1) return input;
  const frames = Math.floor(input.length / channels);
  const output = new Int16Array(frames);
  for (let frame = 0; frame < frames; frame += 1) {
    let sum = 0;
    for (let channel = 0; channel < channels; channel += 1) {
      sum += input[frame * channels + channel];
    }
    output[frame] = Math.max(-32_768, Math.min(32_767, Math.round(sum / channels)));
  }
  return output;
}

export function arrayBufferToBase64(data: ArrayBufferLike) {
  const bytes = new Uint8Array(data);
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let result = '';
  for (let index = 0; index < bytes.length; index += 3) {
    const first = bytes[index];
    const second = bytes[index + 1];
    const third = bytes[index + 2];
    const triplet = (first << 16) | ((second ?? 0) << 8) | (third ?? 0);
    result += alphabet[(triplet >> 18) & 63];
    result += alphabet[(triplet >> 12) & 63];
    result += second === undefined ? '=' : alphabet[(triplet >> 6) & 63];
    result += third === undefined ? '=' : alphabet[triplet & 63];
  }
  return result;
}

export function normalizeScribePcm(
  buffer: { data: ArrayBuffer; channels: number; sampleRate: number },
  targetSampleRate = scribeSampleRate(buffer.sampleRate),
) {
  const mono = downmixInt16Pcm(buffer.data, buffer.channels);
  const actualSampleRate = Math.round(buffer.sampleRate);
  if (actualSampleRate === targetSampleRate) {
    return new Uint8Array(mono.buffer, mono.byteOffset, mono.byteLength);
  }
  const outputLength = Math.max(
    1,
    Math.round((mono.length * targetSampleRate) / actualSampleRate),
  );
  const output = new Int16Array(outputLength);
  const ratio = actualSampleRate / targetSampleRate;
  for (let index = 0; index < outputLength; index += 1) {
    const position = index * ratio;
    const left = Math.min(mono.length - 1, Math.floor(position));
    const right = Math.min(mono.length - 1, left + 1);
    const fraction = position - left;
    output[index] = Math.round(mono[left] * (1 - fraction) + mono[right] * fraction);
  }
  return new Uint8Array(output.buffer);
}
