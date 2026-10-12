import { describe, expect, it } from 'vitest';
import { runSyntheticSpeechEndBenchmark } from './speechEndBenchmark';

describe('SYNTHETIC SPEECH-END BENCHMARK: ungated vs audio-gated Scribe input', () => {
  it('bounds counting drift without premature commits in pause/filler cases', () => {
    const report = runSyntheticSpeechEndBenchmark();
    expect(report.label).toBe('SYNTHETIC SPEECH-END BENCHMARK');
    expect(report.scenarios.map((scenario) => scenario.name)).toEqual([
      'clean question',
      'counting sequence then silence',
      'stutter and filler',
      '900ms thinking pause',
      'stable ambient noise',
    ]);
    const counting = report.scenarios[1];
    expect(counting.old_ungated.commitDelayMs).toBe(2_800);
    expect(counting.new_gated.commitDelayMs).toBe(900);
    expect(counting.new_gated.framesSent).toBeLessThan(counting.old_ungated.framesSent);
    expect(counting.new_gated.framesGated).toBeGreaterThan(0);
    expect(report.scenarios.every((scenario) => !scenario.new_gated.prematureCommit)).toBe(true);
    console.log('SYNTHETIC SPEECH-END BENCHMARK ' + JSON.stringify(report));
  });
});
