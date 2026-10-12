import { describe, expect, it } from 'vitest';
import { runSyntheticTurnBenchmark } from './syntheticBenchmark';

describe('SYNTHETIC BENCHMARK: fixed 1200ms vs adaptive Turn Manager', () => {
  it('reports deterministic scenario-by-scenario outcomes', () => {
    const report = runSyntheticTurnBenchmark();
    expect(report.label).toBe('SYNTHETIC BENCHMARK');
    expect(report.scenarios).toHaveLength(8);
    expect(report.old).toEqual({
      averageEndpointDelayMs: 1_200,
      prematureCommits: 2,
      lateCommits: 0,
    });
    expect(report.adaptive).toEqual({
      averageEndpointDelayMs: 1_071.25,
      prematureCommits: 0,
      lateCommits: 1,
    });
    console.log('SYNTHETIC BENCHMARK ' + JSON.stringify(report));
  });
});
