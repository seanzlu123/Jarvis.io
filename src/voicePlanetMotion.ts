import type { VoicePersonaId } from './voicePersonas';
import type { SessionState } from './sessionMachine';

export type PlanetMotion = {
  rotationMs: number;
  currentMs: number;
  orbitMs: number;
  breathMs: number;
  breathDepth: number;
  particleCount: number;
  atmosphere: number;
  body: number;
  tilt: number;
  waveWidth: number;
  glistenMs: number;
};

// Presentation only: these profiles never influence audio, identity, or VAD.
export const PLANET_MOTION: Record<VoicePersonaId, PlanetMotion> = {
  nova: {
    rotationMs: 48_000,
    currentMs: 7_600,
    orbitMs: 32_000,
    breathMs: 6_200,
    breathDepth: 0.13,
    particleCount: 256,
    atmosphere: 0.26,
    body: 0.4,
    tilt: -0.22,
    waveWidth: 0.13,
    glistenMs: 10_800,
  },
  atlas: {
    rotationMs: 92_000,
    currentMs: 12_000,
    orbitMs: 64_000,
    breathMs: 7_000,
    breathDepth: 0.17,
    particleCount: 320,
    atmosphere: 0.23,
    body: 0.62,
    tilt: 0.14,
    waveWidth: 0.19,
    glistenMs: 13_800,
  },
  lyra: {
    rotationMs: 38_000,
    currentMs: 5_800,
    orbitMs: 26_000,
    breathMs: 5_100,
    breathDepth: 0.115,
    particleCount: 240,
    atmosphere: 0.3,
    body: 0.36,
    tilt: -0.4,
    waveWidth: 0.18,
    glistenMs: 9_600,
  },
  echo: {
    rotationMs: 44_000,
    currentMs: 5_400,
    orbitMs: 30_000,
    breathMs: 4_800,
    breathDepth: 0.05,
    particleCount: 216,
    atmosphere: 0.19,
    body: 0.42,
    tilt: 0.3,
    waveWidth: 0.065,
    glistenMs: 11_600,
  },
  orion: {
    rotationMs: 80_000,
    currentMs: 11_600,
    orbitMs: 54_000,
    breathMs: 6_800,
    breathDepth: 0.15,
    particleCount: 272,
    atmosphere: 0.32,
    body: 0.43,
    tilt: -0.16,
    waveWidth: 0.11,
    glistenMs: 14_400,
  },
};

export const PLANET_SIZE = 320;
export const PLANET_CENTER = PLANET_SIZE / 2;
export const PLANET_RADIUS = 126;
export const FLOW_FRAMES = Array.from({ length: 33 }, (_, i) => i / 32);
export const WAVE_FRAMES = Array.from({ length: 25 }, (_, i) => i / 24);
const TAU = Math.PI * 2;

// Shared inhale / hold / exhale / rest envelope, driven by ONE linear clock.
// Sine easing makes the phase boundaries smooth, including the two plateaus.
export function breathEnvelope(progress: number) {
  if (progress < 0.38) return (1 - Math.cos((Math.PI * progress) / 0.38)) / 2;
  if (progress < 0.47) return 1;
  if (progress < 0.88)
    return (1 + Math.cos((Math.PI * (progress - 0.47)) / 0.41)) / 2;
  return 0;
}
export const BREATH_INPUT = Array.from({ length: 101 }, (_, i) => i / 100);
export const BREATH_OUTPUT = BREATH_INPUT.map(breathEnvelope);

// This is presentation state only. No recorder or request lifecycle decisions.
export function planetStateMotion(state: SessionState, hasError = false) {
  if (hasError)
    return { energy: 0.12, expansion: 0.99, flowBlend: 0, opacity: 0.84 };
  switch (state) {
    case 'Listening':
      return { energy: 0.35, expansion: 1.025, flowBlend: 0.15, opacity: 1 };
    case 'Processing':
      return { energy: 0.56, expansion: 1, flowBlend: 1, opacity: 1 };
    case 'Speaking':
      return { energy: 1, expansion: 1.075, flowBlend: 0.3, opacity: 1 };
    default:
      return { energy: 0, expansion: 1, flowBlend: 0, opacity: 1 };
  }
}

// Broad specular pass, followed by more than half a cycle of calm. No glitter.
export function glistenEnvelope(progress: number) {
  if (progress < 0.08 || progress > 0.52) return 0;
  return Math.sin((Math.PI * (progress - 0.08)) / 0.44) ** 2;
}

export function particleGlisten(progress: number, phase: number) {
  const distance = progress - (0.16 + phase * 0.26);
  return (
    glistenEnvelope(progress) *
    Math.exp(-(distance * distance) / (2 * 0.075 ** 2))
  );
}

export function energyWave(progress: number, phase: number, width: number) {
  const distance = Math.abs(progress - phase);
  const wrapped = Math.min(distance, 1 - distance);
  return Math.exp(-(wrapped * wrapped) / (2 * width * width));
}

// Project a coherent 3D shell through a complete rotation. Every last frame
// matches its first frame, so the shared clock can loop without a jump.
export function createPlanetParticles(id: VoicePersonaId, miniature = false) {
  const profile = PLANET_MOTION[id];
  const count = miniature ? 74 : profile.particleCount;
  const currents = miniature ? 30 : 156;
  return Array.from({ length: count + currents }, (_, i) => {
    const isCurrent = i >= count;
    const isInterior = !isCurrent && i % 3 === 0;
    // Different depth layers open at different rates. This cannot reduce to
    // scaling the whole sphere: the shell stays put while its volume breathes.
    const breathGain =
      profile.breathDepth *
      (isInterior ? 0.75 + (i % 7) * 0.09 : isCurrent ? 0.22 : 0.075);
    const stream = Math.floor((i - count) / (currents / 3));
    const baseLongitude = isCurrent
      ? (((i - count) % (currents / 3)) / (currents / 3)) * TAU
      : id === 'echo'
        ? ((i % 18) / 18) * TAU
        : i * 2.39996323;
    const shellY =
      id === 'echo'
        ? 0.94 -
          (Math.floor(i / 18) / Math.max(1, Math.ceil(count / 18) - 1)) * 1.88
        : 1 - ((i + 0.5) / count) * 2;
    const baseLatitude = isCurrent
      ? (stream - 1) * 0.56 +
        Math.sin(baseLongitude * 2 + stream) * (id === 'echo' ? 0.08 : 0.29)
      : Math.asin(Math.max(-1, Math.min(1, shellY)));
    const phase =
      ((baseLatitude / Math.PI + 0.5) * 0.68 + ((i % 19) / 19) * 0.32) % 1;
    const frames = FLOW_FRAMES.map((progress) => {
      const angle = progress * TAU;
      const longitude = baseLongitude + angle * (isCurrent ? -1 : 1);
      const latitude =
        baseLatitude +
        (id === 'lyra' ? 0.065 : 0.023) * Math.sin(angle * 2 + baseLongitude);
      const radius =
        PLANET_RADIUS *
        (isInterior
          ? 0.45 + ((i % 13) / 13) * 0.34
          : isCurrent
            ? 0.955
            : 0.967 + (i % 7) * 0.003);
      const x = Math.cos(longitude) * Math.cos(latitude);
      const y = Math.sin(latitude);
      const z = Math.sin(longitude) * Math.cos(latitude);
      const depth = (z + 1) / 2;
      const tilt = profile.tilt;
      return {
        x: (x * Math.cos(tilt) - y * Math.sin(tilt)) * radius,
        y: (x * Math.sin(tilt) + y * Math.cos(tilt)) * radius,
        // An inhale bends currents slightly along their tangent independently
        // of rotation. Volume points receive radial motion, not random jitter.
        flowX: isCurrent ? -y * Math.sin(baseLongitude * 2 + stream) * 2.4 : 0,
        flowY: isCurrent ? x * Math.sin(baseLongitude * 2 + stream) * 2.4 : 0,
        opacity:
          (isCurrent ? 0.25 : 0.1) +
          Math.pow(depth, 1.8) * (isCurrent ? 0.73 : 0.7),
        scale: 0.5 + depth * 0.65,
      };
    });
    return {
      frames,
      phase,
      isCurrent,
      isInterior,
      breathGain,
      size: (isCurrent ? 2.15 : 1.35) + (i % 6) * 0.16,
      bright: isCurrent ? i % 4 === 0 : i % 11 === 0,
    };
  });
}

// One orbit clock moves the satellites independently of the surface shell.
export const ORBIT_PARTICLES = Array.from({ length: 8 }, (_, i) => ({
  size: i % 3 === 0 ? 2.1 : 1.2,
  frames: FLOW_FRAMES.map((progress) => {
    const a = TAU * (progress + i / 8);
    const x = Math.cos(a) * (137 + (i % 3) * 3);
    const y = Math.sin(a) * 42;
    return {
      x: x * 0.91 + y * 0.41,
      y: -x * 0.41 + y * 0.91,
      opacity: 0.12 + (Math.sin(a) + 1) * 0.22,
    };
  }),
}));
