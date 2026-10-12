import type { AudioActivity } from './activityDetector';
import {
  createPcmSendGateState,
  routePcmFrame,
} from './pcmSendGate';
import {
  createTurnManagerState,
  DEFAULT_TURN_MANAGER_CONFIG,
  observeTurn,
} from './turnManager';

type SyntheticFrame = {
  timestampMs: number;
  activity: AudioActivity;
  oldTranscript: string;
  gatedTranscript?: string;
};

type SyntheticSpeechEndScenario = {
  name: string;
  frames: readonly SyntheticFrame[];
  finalSpeechAtMs: number;
  finalSilenceAtMs: number;
};

type SyntheticSpeechEndResult = {
  commitDelayMs: number;
  framesSent: number;
  framesGated: number;
  prematureCommit: boolean;
};

const pcmFrame = new Uint8Array(3_200);

function silenceFrames(
  fromMs: number,
  throughMs: number,
  transcript: string,
): SyntheticFrame[] {
  const frames: SyntheticFrame[] = [];
  for (let timestampMs = fromMs; timestampMs <= throughMs; timestampMs += 100) {
    frames.push({
      timestampMs,
      activity: timestampMs === fromMs ? 'SILENCE_STARTED' : 'SILENCE_CONTINUES',
      oldTranscript: transcript,
    });
  }
  return frames;
}

const countingPrefix = 'check check check 1 2 3 4 5 6 7 8 9 10';
const countingFrames: SyntheticFrame[] = [
  { timestampMs: 0, activity: 'SPEECH_STARTED', oldTranscript: 'check check check' },
  { timestampMs: 100, activity: 'SPEECH_CONTINUES', oldTranscript: countingPrefix },
];
const hallucinatedNumbers = [11, 12, 13, 20, 50, 100, 121, 150, 180, 212];
for (let timestampMs = 200; timestampMs <= 3_000; timestampMs += 100) {
  const count = Math.floor((timestampMs - 200) / 100) + 1;
  const hallucinated = Array.from({ length: count }, (_, index) =>
    index < hallucinatedNumbers.length
      ? hallucinatedNumbers[index]
      : 213 + index - hallucinatedNumbers.length,
  );
  const oldTranscript = `${countingPrefix} ${hallucinated.join(' ')}`;
  countingFrames.push({
    timestampMs,
    activity: timestampMs === 200 ? 'SILENCE_STARTED' : 'SILENCE_CONTINUES',
    oldTranscript,
    gatedTranscript: timestampMs <= 400 ? oldTranscript : `${countingPrefix} 11 12`,
  });
}

const scenarios: readonly SyntheticSpeechEndScenario[] = [
  {
    name: 'clean question',
    frames: [
      { timestampMs: 0, activity: 'SPEECH_STARTED', oldTranscript: 'What is' },
      { timestampMs: 100, activity: 'SPEECH_CONTINUES', oldTranscript: 'What is two plus two?' },
      ...silenceFrames(200, 1_000, 'What is two plus two?'),
    ],
    finalSpeechAtMs: 100,
    finalSilenceAtMs: 200,
  },
  {
    name: 'counting sequence then silence',
    frames: countingFrames,
    finalSpeechAtMs: 100,
    finalSilenceAtMs: 200,
  },
  {
    name: 'stutter and filler',
    frames: [
      { timestampMs: 0, activity: 'SPEECH_STARTED', oldTranscript: 'Jarvis, uh...' },
      { timestampMs: 100, activity: 'SPEECH_CONTINUES', oldTranscript: 'Jarvis, uh... I...' },
      ...silenceFrames(200, 700, 'Jarvis, uh... I... I was wondering...'),
      { timestampMs: 800, activity: 'SPEECH_STARTED', oldTranscript: "what's two" },
      { timestampMs: 900, activity: 'SPEECH_CONTINUES', oldTranscript: "what's two plus two?" },
      ...silenceFrames(1_000, 1_800, "what's two plus two?"),
    ],
    finalSpeechAtMs: 900,
    finalSilenceAtMs: 1_000,
  },
  {
    name: '900ms thinking pause',
    frames: [
      { timestampMs: 0, activity: 'SPEECH_STARTED', oldTranscript: 'I think' },
      { timestampMs: 100, activity: 'SPEECH_CONTINUES', oldTranscript: 'I think we should...' },
      ...silenceFrames(200, 1_000, 'I think we should...'),
      { timestampMs: 1_100, activity: 'SPEECH_STARTED', oldTranscript: 'maybe change it' },
      { timestampMs: 1_200, activity: 'SPEECH_CONTINUES', oldTranscript: 'Maybe change it tomorrow.' },
      ...silenceFrames(1_300, 2_100, 'Maybe change it tomorrow.'),
    ],
    finalSpeechAtMs: 1_200,
    finalSilenceAtMs: 1_300,
  },
  {
    name: 'stable ambient noise',
    frames: [
      { timestampMs: 0, activity: 'SPEECH_STARTED', oldTranscript: 'Set a timer' },
      { timestampMs: 100, activity: 'SPEECH_CONTINUES', oldTranscript: 'Set a timer for ten minutes.' },
      ...silenceFrames(200, 1_000, 'Set a timer for ten minutes.'),
    ],
    finalSpeechAtMs: 100,
    finalSilenceAtMs: 200,
  },
] as const;

function simulate(
  scenario: SyntheticSpeechEndScenario,
  mode: 'old_ungated' | 'new_gated',
): SyntheticSpeechEndResult {
  let turn = createTurnManagerState();
  let gate = createPcmSendGateState();
  let oldFramesSent = 0;

  for (const frame of scenario.frames) {
    if (mode === 'old_ungated') {
      oldFramesSent += 1;
    } else {
      gate = routePcmFrame(gate, {
        activity: frame.activity,
        timestampMs: frame.timestampMs,
        sampleRate: 16_000,
        pcm: pcmFrame,
      }).state;
    }
    const transcript =
      mode === 'new_gated' ? frame.gatedTranscript ?? frame.oldTranscript : frame.oldTranscript;
    const observed = observeTurn(
      turn,
      {
        audioActivity: frame.activity,
        timestampMs: frame.timestampMs,
        partialTranscript: transcript,
      },
      mode === 'old_ungated'
        ? { ...DEFAULT_TURN_MANAGER_CONFIG, transcriptRevisionGraceMs: Number.POSITIVE_INFINITY }
        : DEFAULT_TURN_MANAGER_CONFIG,
    );
    turn = observed.state;
    if (observed.actions.some((action) => action.type === 'COMMIT_TURN')) {
      return {
        commitDelayMs: frame.timestampMs - scenario.finalSilenceAtMs,
        framesSent:
          mode === 'old_ungated'
            ? oldFramesSent
            : gate.metrics.pcmFramesSentToScribe,
        framesGated:
          mode === 'old_ungated' ? 0 : gate.metrics.pcmFramesGatedForSilence,
        prematureCommit: frame.timestampMs < scenario.finalSpeechAtMs,
      };
    }
  }
  throw new Error(`Synthetic scenario did not commit: ${scenario.name} (${mode})`);
}

export function runSyntheticSpeechEndBenchmark() {
  return {
    label: 'SYNTHETIC SPEECH-END BENCHMARK' as const,
    scenarios: scenarios.map((scenario) => ({
      name: scenario.name,
      old_ungated: simulate(scenario, 'old_ungated'),
      new_gated: simulate(scenario, 'new_gated'),
    })),
  };
}
