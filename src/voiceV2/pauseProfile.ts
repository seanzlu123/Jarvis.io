export type PauseProfile = {
  recentIntraTurnPausesMs: readonly number[];
};

export type PauseProfileConfig = {
  maxSamples: number;
  coldStartMs: number;
  safetyMarginMs: number;
  minNeutralMs: number;
  maxNeutralMs: number;
};

export const DEFAULT_PAUSE_PROFILE_CONFIG: PauseProfileConfig = {
  maxSamples: 12,
  coldStartMs: 900,
  safetyMarginMs: 250,
  minNeutralMs: 650,
  maxNeutralMs: 1_600,
};

export function createPauseProfile(): PauseProfile {
  return { recentIntraTurnPausesMs: [] };
}

export function recordIntraTurnPause(
  profile: PauseProfile,
  durationMs: number,
  config = DEFAULT_PAUSE_PROFILE_CONFIG,
): PauseProfile {
  if (!Number.isFinite(durationMs) || durationMs < 0) return profile;
  return {
    recentIntraTurnPausesMs: [
      ...profile.recentIntraTurnPausesMs,
      Math.round(durationMs),
    ].slice(-config.maxSamples),
  };
}

export function percentile(values: readonly number[], quantile: number) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.max(
    0,
    Math.min(sorted.length - 1, Math.ceil(quantile * sorted.length) - 1),
  );
  return sorted[index];
}

export function adaptiveNeutralThreshold(
  profile: PauseProfile,
  config = DEFAULT_PAUSE_PROFILE_CONFIG,
) {
  if (profile.recentIntraTurnPausesMs.length === 0) {
    return config.coldStartMs;
  }
  const learned =
    percentile(profile.recentIntraTurnPausesMs, 0.9) + config.safetyMarginMs;
  return Math.max(config.minNeutralMs, Math.min(config.maxNeutralMs, learned));
}
