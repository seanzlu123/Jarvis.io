import { describe, expect, it } from 'vitest';
import {
  adaptiveNeutralThreshold,
  createPauseProfile,
  recordIntraTurnPause,
} from './pauseProfile';

describe('PauseProfile', () => {
  it('uses a bounded session-local p90 plus safety margin', () => {
    let profile = createPauseProfile();
    for (const pause of [400, 500, 900, 850, 920]) {
      profile = recordIntraTurnPause(profile, pause);
    }
    expect(adaptiveNeutralThreshold(profile)).toBe(1_170);
  });

  it('clamps learning and bounds the rolling sample', () => {
    let profile = createPauseProfile();
    for (let index = 0; index < 20; index += 1) {
      profile = recordIntraTurnPause(profile, 3_000);
    }
    expect(profile.recentIntraTurnPausesMs).toHaveLength(12);
    expect(adaptiveNeutralThreshold(profile)).toBe(1_600);
  });
});
