export type TranscriptDeltaKind =
  | 'NO_CHANGE'
  | 'REVISION'
  | 'SMALL_EXTENSION'
  | 'LARGE_EXTENSION';

function normalize(text: string) {
  return text.trim().replace(/\s+/g, ' ');
}

function commonPrefixLength(left: string, right: string) {
  const limit = Math.min(left.length, right.length);
  let index = 0;
  while (index < limit && left[index].toLowerCase() === right[index].toLowerCase()) {
    index += 1;
  }
  return index;
}

export function classifyTranscriptDelta(
  previousText: string,
  nextText: string,
): TranscriptDeltaKind {
  const previous = normalize(previousText);
  const next = normalize(nextText);
  if (previous === next) return 'NO_CHANGE';
  if (!previous) {
    return next.length <= 24 ? 'SMALL_EXTENSION' : 'LARGE_EXTENSION';
  }

  const directExtension = next.toLowerCase().startsWith(previous.toLowerCase());
  const prefixLength = commonPrefixLength(previous, next);
  const mostlySamePrefix = prefixLength / previous.length >= 0.75;
  const added = Math.max(0, next.length - previous.length);
  const addedWords = next.slice(prefixLength).match(/[a-z0-9']+/gi)?.length ?? 0;
  if (directExtension || (mostlySamePrefix && added > 0)) {
    return added > 24 || addedWords > 4 ? 'LARGE_EXTENSION' : 'SMALL_EXTENSION';
  }
  return 'REVISION';
}
