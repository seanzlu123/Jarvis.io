export type TurnCompletionClass =
  | 'COMPLETE'
  | 'NEUTRAL'
  | 'LIKELY_INCOMPLETE';

export interface TurnCompletionScorer {
  score(transcript: string): TurnCompletionClass;
}

const TRAILING_INCOMPLETE_WORDS = new Set([
  'a',
  'an',
  'and',
  'are',
  'as',
  'at',
  'because',
  'but',
  'by',
  'can',
  'could',
  'did',
  'do',
  'does',
  'for',
  'from',
  'if',
  'in',
  'into',
  'is',
  'may',
  'might',
  'of',
  'on',
  'or',
  'should',
  'that',
  'the',
  'then',
  'to',
  'under',
  'was',
  'were',
  'will',
  'with',
  'would',
]);

const FILLERS = new Set(['ah', 'er', 'hmm', 'like', 'uh', 'um']);
const QUESTION_OPENERS = /^(?:can|could|did|do|does|how|is|may|should|what|when|where|which|who|why|will|would)\b/i;
const IMPERATIVE_OPENERS = /^(?:add|call|cancel|create|find|open|play|remind|send|set|show|stop|tell|turn)\b/i;

function wordsIn(text: string) {
  return text.toLowerCase().match(/[a-z0-9']+/g) ?? [];
}

export const deterministicCompletionScorer: TurnCompletionScorer = {
  score(transcript) {
    const text = transcript.trim();
    if (!text) return 'NEUTRAL';

    const words = wordsIn(text);
    const last = words.at(-1) ?? '';
    const previous = words.at(-2) ?? '';

    if (/\.{2,}$|[—–-]\s*$/.test(text)) return 'LIKELY_INCOMPLETE';
    if (TRAILING_INCOMPLETE_WORDS.has(last) || FILLERS.has(last)) {
      return 'LIKELY_INCOMPLETE';
    }
    if (words.length >= 2 && last === previous) return 'LIKELY_INCOMPLETE';
    if (/\b(?:i|you|we|they)\s*\.\.\.\s*(?:i|you|we|they)?\s*$/i.test(text)) {
      return 'LIKELY_INCOMPLETE';
    }

    if (/[?!]\s*$/.test(text)) return 'COMPLETE';
    if (/\.(?!\.)\s*$/.test(text) && words.length >= 2) return 'COMPLETE';
    if (words.length >= 4 && QUESTION_OPENERS.test(text)) return 'COMPLETE';
    if (words.length >= 4 && IMPERATIVE_OPENERS.test(text)) return 'COMPLETE';
    if (/^(?:that's all|never mind|no thanks|thank you|thanks)$/i.test(text)) {
      return 'COMPLETE';
    }
    return 'NEUTRAL';
  },
};
