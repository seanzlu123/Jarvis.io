export type AudioMeteringConfig = {
  noiseFloorDb: number;
  maximumDb: number;
  speechThresholdDb: number;
};

export type AudioMeterObservation = {
  rawDb: number;
  normalizedLevel: number;
  isSpeech: boolean;
};

export const DEFAULT_AUDIO_METERING_CONFIG: AudioMeteringConfig = {
  noiseFloorDb: -60,
  maximumDb: 0,
  speechThresholdDb: -40,
};

export function classifyAudioMeterReading(
  rawDb: number,
  config: AudioMeteringConfig = DEFAULT_AUDIO_METERING_CONFIG,
): AudioMeterObservation | null {
  if (!Number.isFinite(rawDb)) {
    return null;
  }

  const clampedDb = Math.min(
    config.maximumDb,
    Math.max(config.noiseFloorDb, rawDb),
  );
  const normalizedLevel =
    (clampedDb - config.noiseFloorDb) /
    (config.maximumDb - config.noiseFloorDb);

  return {
    rawDb,
    normalizedLevel,
    isSpeech: rawDb >= config.speechThresholdDb,
  };
}
