import { deterministicCompletionScorer } from './completionScorer';
import {
  createPauseProfile,
  recordIntraTurnPause,
} from './pauseProfile';
import {
  computeCommitThreshold,
  DEFAULT_TURN_MANAGER_CONFIG,
} from './turnManager';

export type SyntheticTurnScenario = {
  name: string;
  partialBeforePause?: string;
  intraTurnPauseMs?: number;
  finalTranscript: string;
  forceHardMaximum?: boolean;
};

export const SYNTHETIC_TURN_SCENARIOS: readonly SyntheticTurnScenario[] = [
  { name: 'completed arithmetic question', finalTranscript: "What's two plus two?" },
  { name: 'completed timer command', finalTranscript: 'Set a timer for ten minutes.' },
  {
    name: 'name followed by thinking pause',
    partialBeforePause: "What's Robert Downey Jr's...",
    intraTurnPauseMs: 1_300,
    finalTranscript: "What's Robert Downey Jr's net worth?",
  },
  {
    name: 'stutter and false start',
    partialBeforePause: 'I... I... I wanted to ask...',
    intraTurnPauseMs: 800,
    finalTranscript: "What's two plus two?",
  },
  {
    name: 'neutral continuation after 900ms',
    partialBeforePause: 'I think we should...',
    intraTurnPauseMs: 900,
    finalTranscript: 'maybe change it',
  },
  {
    name: 'trailing conjunction with 1400ms pause',
    partialBeforePause: 'I want chicken and...',
    intraTurnPauseMs: 1_400,
    finalTranscript: 'rice please',
  },
  { name: 'speech before first partial', finalTranscript: '' },
  {
    name: 'unfinished transcript with no continuation',
    finalTranscript: 'I wanted to...',
    forceHardMaximum: true,
  },
] as const;

export type SyntheticScenarioResult = {
  name: string;
  old: { endpointDelayMs: number; premature: boolean; late: boolean };
  adaptive: { endpointDelayMs: number; premature: boolean; late: boolean };
};

export function runSyntheticTurnBenchmark(
  scenarios: readonly SyntheticTurnScenario[] = SYNTHETIC_TURN_SCENARIOS,
) {
  const results: SyntheticScenarioResult[] = scenarios.map((scenario) => {
    let profile = createPauseProfile();
    const oldPremature = (scenario.intraTurnPauseMs ?? 0) >= 1_200;
    let adaptivePremature = false;

    if (scenario.partialBeforePause !== undefined && scenario.intraTurnPauseMs !== undefined) {
      const prefixClass = deterministicCompletionScorer.score(scenario.partialBeforePause);
      const prefixThreshold = computeCommitThreshold(
        prefixClass,
        profile,
        scenario.partialBeforePause.length > 0,
      );
      adaptivePremature = scenario.intraTurnPauseMs >= prefixThreshold;
      if (!adaptivePremature) {
        profile = recordIntraTurnPause(profile, scenario.intraTurnPauseMs);
      }
    }

    const completionClass = deterministicCompletionScorer.score(scenario.finalTranscript);
    const adaptiveDelay = adaptivePremature
      ? computeCommitThreshold(
          deterministicCompletionScorer.score(scenario.partialBeforePause ?? ''),
          profile,
          Boolean(scenario.partialBeforePause),
        )
      : scenario.forceHardMaximum
        ? DEFAULT_TURN_MANAGER_CONFIG.hardMaxSilenceMs
        : computeCommitThreshold(
            completionClass,
            profile,
            scenario.finalTranscript.length > 0,
          );

    return {
      name: scenario.name,
      old: {
        endpointDelayMs: 1_200,
        premature: oldPremature,
        late: false,
      },
      adaptive: {
        endpointDelayMs: adaptiveDelay,
        premature: adaptivePremature,
        late: adaptiveDelay > 1_800,
      },
    };
  });

  const summarize = (engine: 'old' | 'adaptive') => ({
    averageEndpointDelayMs:
      results.reduce((total, result) => total + result[engine].endpointDelayMs, 0) /
      results.length,
    prematureCommits: results.filter((result) => result[engine].premature).length,
    lateCommits: results.filter((result) => result[engine].late).length,
  });

  return {
    label: 'SYNTHETIC BENCHMARK' as const,
    scenarios: results,
    old: summarize('old'),
    adaptive: summarize('adaptive'),
  };
}
