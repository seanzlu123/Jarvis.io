import { describe, expect, it } from 'vitest';
import { VOICE_PERSONAS } from './voicePersonas';
import {
  createPlanetParticles,
  energyWave,
  FLOW_FRAMES,
  ORBIT_PARTICLES,
  PLANET_MOTION,
  PLANET_RADIUS,
  PLANET_SIZE,
  breathEnvelope,
  planetStateMotion,
  glistenEnvelope,
  particleGlisten,
} from './voicePlanetMotion';

describe('voice planet geometry', () => {
  it.each(VOICE_PERSONAS)(
    '$displayName has bounded, seamless 3D motion',
    ({ id }) => {
      const particles = createPlanetParticles(id);
      expect(particles).toHaveLength(PLANET_MOTION[id].particleCount + 156);
      for (const particle of particles) {
        expect(particle.frames).toHaveLength(FLOW_FRAMES.length);
        const first = particle.frames[0];
        const last = particle.frames[particle.frames.length - 1];
        expect(last.x).toBeCloseTo(first.x, 8);
        expect(last.y).toBeCloseTo(first.y, 8);
        expect(last.opacity).toBeCloseTo(first.opacity, 8);
        expect(last.scale).toBeCloseTo(first.scale, 8);
        expect(
          particle.frames.some(
            (frame) => Math.abs(frame.opacity - first.opacity) > 0.001,
          ),
        ).toBe(true);
        for (const frame of particle.frames) {
          expect(
            Number.isFinite(frame.x + frame.y + frame.scale + frame.opacity),
          ).toBe(true);
          expect(Math.hypot(frame.x, frame.y)).toBeLessThanOrEqual(
            PLANET_RADIUS * 1.01,
          );
          expect(frame.opacity).toBeGreaterThanOrEqual(0);
          expect(frame.opacity).toBeLessThanOrEqual(1);
        }
      }
    },
  );

  it('is deterministic across mounts and gives miniatures a smaller geometry budget', () => {
    expect(createPlanetParticles('lyra')).toEqual(
      createPlanetParticles('lyra'),
    );
    for (const { id } of VOICE_PERSONAS) {
      expect(createPlanetParticles(id, true).length).toBeLessThan(
        PLANET_MOTION[id].particleCount,
      );
    }
  });

  it('closes satellite paths without a loop-boundary jump', () => {
    for (const { frames } of ORBIT_PARTICLES) {
      const first = frames[0];
      const last = frames[frames.length - 1];
      expect(last.x).toBeCloseTo(first.x, 8);
      expect(last.y).toBeCloseTo(first.y, 8);
      expect(last.opacity).toBeCloseTo(first.opacity, 8);
    }
  });

  it('propagates a smooth periodic wave instead of random brightness changes', () => {
    expect(energyWave(0.3, 0.3, 0.1)).toBe(1);
    expect(energyWave(0.8, 0.3, 0.1)).toBeLessThan(0.001);
    expect(energyWave(0, 0.97, 0.1)).toBeCloseTo(energyWave(1, 0.97, 0.1), 10);
    expect(energyWave(0.2, 0.3, 0.1)).toBeCloseTo(
      energyWave(0.4, 0.3, 0.1),
      10,
    );
  });

  it('coordinates inhale, hold, exhale and rest without a loop jump', () => {
    expect(breathEnvelope(0)).toBe(0);
    expect(breathEnvelope(0.19)).toBeCloseTo(0.5);
    expect(breathEnvelope(0.4)).toBe(1);
    expect(breathEnvelope(0.46)).toBe(1);
    expect(breathEnvelope(0.675)).toBeCloseTo(0.5);
    expect(breathEnvelope(0.9)).toBe(0);
    expect(breathEnvelope(1)).toBe(0);
  });

  it.each(VOICE_PERSONAS)(
    '$displayName breathes internally without moving the shell as a unit',
    ({ id }) => {
      const particles = createPlanetParticles(id);
      const inside = particles.find((particle) => particle.isInterior)!;
      const shell = particles.find(
        (particle) => !particle.isInterior && !particle.isCurrent,
      )!;
      expect(inside.breathGain).toBeGreaterThan(shell.breathGain * 8);
      expect(PLANET_MOTION[id].breathMs).toBeGreaterThanOrEqual(4000);
      expect(PLANET_MOTION[id].breathMs).toBeLessThanOrEqual(7000);
      // Peak inhale + full speaking energy, independent of the rotation clock.
      for (const particle of particles) {
        for (const frame of particle.frames) {
          const radial =
            1 + particle.breathGain + (particle.isInterior ? 0.035 : 0.015);
          const peak = Math.hypot(
            frame.x * radial + frame.flowX,
            frame.y * radial + frame.flowY,
          );
          expect(peak).toBeLessThan(PLANET_SIZE / 2 - 12);
        }
      }
    },
  );

  it('combines each persona with conversational state without touching session state', () => {
    expect(planetStateMotion('Idle').energy).toBe(0);
    expect(planetStateMotion('Listening').energy).toBeGreaterThan(0);
    expect(planetStateMotion('Processing').flowBlend).toBeGreaterThan(
      planetStateMotion('Idle').flowBlend,
    );
    expect(planetStateMotion('Speaking').energy).toBe(1);
    expect(planetStateMotion('Speaking', true).energy).toBeLessThan(
      planetStateMotion('Listening').energy,
    );
  });

  it.each(VOICE_PERSONAS)(
    '$displayName has a slow, bounded glisten cycle',
    ({ id }) => {
      expect(PLANET_MOTION[id].glistenMs).toBeGreaterThanOrEqual(8000);
      expect(PLANET_MOTION[id].glistenMs).toBeLessThanOrEqual(15000);
    },
  );

  it('glistens in an organized pass followed by a calm interval', () => {
    expect(glistenEnvelope(0)).toBe(0);
    expect(glistenEnvelope(0.3)).toBeCloseTo(1);
    expect(glistenEnvelope(0.7)).toBe(0);
    expect(glistenEnvelope(1)).toBe(0);
    expect(particleGlisten(0.2, 0.1)).toBeGreaterThan(
      particleGlisten(0.2, 0.9),
    );
    expect(particleGlisten(0.4, 0.9)).toBeGreaterThan(
      particleGlisten(0.4, 0.1),
    );
  });

  it('layers bounded state expansion over life without selecting new clocks', () => {
    expect(planetStateMotion('Idle').expansion).toBe(1);
    expect(planetStateMotion('Listening').expansion).toBeGreaterThan(1);
    expect(planetStateMotion('Speaking').expansion).toBeGreaterThanOrEqual(
      1.05,
    );
    expect(planetStateMotion('Speaking').expansion).toBeLessThanOrEqual(1.1);
    for (const state of [
      'Idle',
      'Listening',
      'Processing',
      'Speaking',
    ] as const) {
      expect(planetStateMotion(state)).not.toHaveProperty('rotationMs');
      expect(planetStateMotion(state)).not.toHaveProperty('breathMs');
    }
  });
});
