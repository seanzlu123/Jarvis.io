import { memo, useId, useMemo } from 'react';
import { Animated, StyleSheet, View } from 'react-native';
import Svg, {
  Circle,
  ClipPath,
  Defs,
  Ellipse,
  G,
  Path,
  RadialGradient,
  Stop,
} from 'react-native-svg';
import type { VoicePersona } from '../voicePersonas';
import type { SessionState } from '../sessionMachine';
import {
  usePlanetAnimation,
  type PlanetAnimation,
} from '../usePlanetAnimation';
import {
  BREATH_INPUT,
  BREATH_OUTPUT,
  createPlanetParticles,
  energyWave,
  FLOW_FRAMES,
  ORBIT_PARTICLES,
  PLANET_CENTER,
  PLANET_MOTION,
  PLANET_RADIUS,
  PLANET_SIZE,
  WAVE_FRAMES,
  glistenEnvelope,
  particleGlisten,
} from '../voicePlanetMotion';

type Props = {
  persona: VoicePersona;
  size: number;
  playing?: boolean;
  reducedMotion?: boolean;
  miniature?: boolean;
  thumbnailClock?: Animated.Value;
  thumbnailShineClock?: Animated.Value;
  state?: SessionState;
  hasError?: boolean;
};

const ParticleField = memo(function ParticleField({
  persona,
  cloud,
  rotation,
  current,
  energy,
  breathing,
  shine,
  flowBlend,
}: {
  persona: VoicePersona;
  cloud: ReturnType<typeof createPlanetParticles>;
  rotation: Animated.Value;
  current: Animated.Value;
  energy: Animated.Value;
  breathing: Animated.AnimatedInterpolation<number>;
  shine: Animated.Value;
  flowBlend: Animated.Value;
}) {
  const profile = PLANET_MOTION[persona.id];
  const brightness = Animated.add(
    1.12,
    Animated.add(
      Animated.multiply(energy, 0.24),
      Animated.multiply(breathing, 0.12),
    ),
  );
  return (
    <>
      {cloud.map((particle, i) => {
        const normalWave = current.interpolate({
          inputRange: WAVE_FRAMES,
          outputRange: WAVE_FRAMES.map((p) =>
            energyWave(p, particle.phase, profile.waveWidth),
          ),
        });
        // Crossfade a double-rate harmonic, not a restarted/rescaled clock.
        const fastWave = current.interpolate({
          inputRange: WAVE_FRAMES,
          outputRange: WAVE_FRAMES.map((p) =>
            energyWave((p * 2) % 1, particle.phase, profile.waveWidth),
          ),
        });
        const wave = Animated.add(
          normalWave,
          Animated.multiply(flowBlend, Animated.subtract(fastWave, normalWave)),
        );
        const specular = shine.interpolate({
          inputRange: WAVE_FRAMES,
          outputRange: WAVE_FRAMES.map(
            (p) =>
              particleGlisten(
                p,
                (particle.frames[0].x / PLANET_RADIUS + 1) / 2,
              ) * 0.22,
          ),
        });
        const light = Animated.multiply(
          wave,
          Animated.add(
            0.13,
            Animated.add(
              Animated.multiply(energy, 0.29),
              Animated.multiply(breathing, 0.08),
            ),
          ),
        );
        const opacity = Animated.add(
          Animated.multiply(
            brightness,
            rotation.interpolate({
              inputRange: FLOW_FRAMES,
              outputRange: particle.frames.map((frame) => frame.opacity),
            }),
          ),
          Animated.add(light, specular),
        );
        const radial = Animated.add(
          1,
          Animated.add(
            Animated.multiply(breathing, particle.breathGain),
            Animated.multiply(energy, particle.isInterior ? 0.035 : 0.015),
          ),
        );
        const coordinate = (axis: 'x' | 'y', flowAxis: 'flowX' | 'flowY') =>
          Animated.add(
            Animated.multiply(
              rotation.interpolate({
                inputRange: FLOW_FRAMES,
                outputRange: particle.frames.map((frame) => frame[axis]),
              }),
              radial,
            ),
            Animated.multiply(
              breathing,
              rotation.interpolate({
                inputRange: FLOW_FRAMES,
                outputRange: particle.frames.map((frame) => frame[flowAxis]),
              }),
            ),
          );
        return (
          <Animated.View
            key={i}
            testID={
              i === 0
                ? 'voice-planet-interior-particle'
                : i === 1
                  ? 'voice-planet-surface-particle'
                  : i === profile.particleCount
                    ? 'voice-planet-current-particle'
                    : undefined
            }
            style={[
              styles.particle,
              {
                left: PLANET_CENTER - particle.size / 2,
                top: PLANET_CENTER - particle.size / 2,
                width: particle.size,
                height: particle.size,
                borderRadius: particle.size,
                backgroundColor: particle.bright
                  ? persona.highlight
                  : persona.color,
                opacity: opacity.interpolate({
                  inputRange: [0, 1],
                  outputRange: [0, 1],
                  extrapolate: 'clamp',
                }),
                transform: [
                  {
                    translateX: coordinate('x', 'flowX'),
                  },
                  {
                    translateY: coordinate('y', 'flowY'),
                  },
                  {
                    scale: Animated.add(
                      rotation.interpolate({
                        inputRange: FLOW_FRAMES,
                        outputRange: particle.frames.map(
                          (frame) => frame.scale,
                        ),
                      }),
                      Animated.multiply(light, 0.7),
                    ),
                  },
                ],
              },
            ]}
          />
        );
      })}
    </>
  );
});

export const VoicePlanet = memo(function VoicePlanet({
  persona,
  size,
  playing = false,
  reducedMotion = false,
  miniature = false,
  thumbnailClock,
  thumbnailShineClock,
  state = 'Idle',
  hasError = false,
}: Props) {
  const animation = usePlanetAnimation({
    id: persona.id,
    state,
    playing,
    hasError,
    reducedMotion,
    miniature,
    thumbnailClock,
    thumbnailShineClock,
  });
  // State only animates modifier values. It never reconstructs the particle
  // graph or remounts the artwork holding the permanent base-life consumers.
  return (
    <PlanetArtwork
      persona={persona}
      size={size}
      miniature={miniature}
      animation={animation}
    />
  );
});

const PlanetArtwork = memo(function PlanetArtwork({
  persona,
  size,
  miniature,
  animation,
}: {
  persona: VoicePersona;
  size: number;
  miniature: boolean;
  animation: PlanetAnimation;
}) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '');
  const profile = PLANET_MOTION[persona.id];
  const cloud = useMemo(
    () => createPlanetParticles(persona.id, miniature),
    [persona.id, miniature],
  );
  const { rotation, current, orbit, breath, energy, shine, flowBlend } =
    animation;
  const breathing = useMemo(
    () =>
      breath.interpolate({
        inputRange: BREATH_INPUT,
        outputRange: BREATH_OUTPUT,
      }),
    [breath],
  );
  const glisten = shine.interpolate({
    inputRange: WAVE_FRAMES,
    outputRange: WAVE_FRAMES.map(glistenEnvelope),
  });
  const haloOpacity = Animated.add(
    profile.atmosphere,
    Animated.add(
      Animated.multiply(breathing, 0.045),
      Animated.add(
        Animated.multiply(energy, 0.22),
        Animated.multiply(glisten, 0.075),
      ),
    ),
  );
  const ringClock = miniature ? breath : orbit;
  const ringTilt = ringClock.interpolate({
    inputRange: [0, 0.5, 1],
    outputRange: ['-2deg', '2deg', '-2deg'],
  });

  function rings(front: boolean) {
    const orion = persona.id === 'orion';
    const clipId = uid + (front ? 'front' : 'back');
    return (
      <Animated.View
        style={[
          styles.layer,
          {
            opacity: Animated.add(
              front ? 0.62 : 0.23,
              Animated.multiply(breathing, orion ? 0.14 : 0.07),
            ),
            transform: [
              { rotate: ringTilt },
              {
                scale: Animated.add(
                  1,
                  Animated.multiply(breathing, orion ? 0.018 : 0.006),
                ),
              },
            ],
          },
        ]}
      >
        <Svg width={PLANET_SIZE} height={PLANET_SIZE} viewBox="0 0 320 320">
          <Defs>
            <ClipPath id={clipId}>
              <Path
                d={
                  front
                    ? 'M 0 225 L 320 88 L 320 320 L 0 320 Z'
                    : 'M 0 0 H 320 V 320 H 0 Z'
                }
              />
            </ClipPath>
          </Defs>
          <G clipPath={'url(#' + clipId + ')'}>
            <G rotation={-23} origin="160,160">
              <Ellipse
                cx="160"
                cy="160"
                rx={orion ? 151 : 141}
                ry={orion ? 40 : 34}
                stroke={persona.color}
                strokeWidth={orion ? 7 : 3}
                strokeOpacity={orion ? 0.09 : 0.06}
                fill="none"
              />
              {[0, 1, 2].slice(0, orion ? 3 : 2).map((i) => (
                <Ellipse
                  key={i}
                  cx="160"
                  cy="160"
                  rx={(orion ? 143 : 138) + i * 4}
                  ry={(orion ? 35 : 32) + i * 2}
                  stroke={i === 1 ? persona.highlight : persona.color}
                  strokeWidth={orion ? 0.8 : 0.55}
                  strokeOpacity={i === 1 ? 0.8 : 0.4}
                  fill="none"
                />
              ))}
            </G>
          </G>
        </Svg>
      </Animated.View>
    );
  }

  return (
    <View
      pointerEvents="none"
      accessible={false}
      testID={!miniature ? `voice-planet-${persona.id}` : undefined}
      style={{
        width: size,
        height: size,
        overflow: 'hidden',
      }}
    >
      <View
        style={[
          styles.stage,
          {
            left: (size - PLANET_SIZE) / 2,
            top: (size - PLANET_SIZE) / 2,
            transform: [{ scale: size / PLANET_SIZE }],
          },
        ]}
      >
        <Animated.View
          testID={!miniature ? 'voice-planet-state-modifier' : undefined}
          style={[
            styles.layer,
            {
              opacity: animation.opacity,
              transform: [{ scale: animation.expansion }],
            },
          ]}
        >
          <Animated.View
            testID={!miniature ? 'voice-planet-atmosphere' : undefined}
            style={[
              styles.layer,
              {
                opacity: haloOpacity,
                transform: [
                  {
                    scale: Animated.add(
                      persona.id === 'orion' || persona.id === 'lyra'
                        ? 1.055
                        : 1,
                      Animated.multiply(breathing, 0.035),
                    ),
                  },
                ],
              },
            ]}
          >
            <Svg width={PLANET_SIZE} height={PLANET_SIZE}>
              <Defs>
                <RadialGradient id={uid + 'halo'}>
                  <Stop
                    offset="0.68"
                    stopColor={persona.color}
                    stopOpacity="0"
                  />
                  <Stop
                    offset="0.91"
                    stopColor={persona.color}
                    stopOpacity="0.60"
                  />
                  <Stop
                    offset="0.96"
                    stopColor={persona.color}
                    stopOpacity="0.18"
                  />
                  <Stop offset="1" stopColor={persona.color} stopOpacity="0" />
                </RadialGradient>
              </Defs>
              <Circle
                cx="160"
                cy="160"
                r="135"
                fill={'url(#' + uid + 'halo)'}
              />
            </Svg>
          </Animated.View>

          {persona.ring && rings(false)}
          <View
            testID={!miniature ? 'voice-planet-body' : undefined}
            style={styles.layer}
          >
            <Svg width={PLANET_SIZE} height={PLANET_SIZE} style={styles.layer}>
              <Defs>
                <RadialGradient id={uid + 'body'} cx="30%" cy="27%" r="80%">
                  <Stop
                    offset="0"
                    stopColor={persona.shadow}
                    stopOpacity="0.7"
                  />
                  <Stop offset="0.55" stopColor="#03070C" />
                  <Stop offset="0.93" stopColor="#010308" />
                  <Stop
                    offset="1"
                    stopColor={persona.color}
                    stopOpacity="0.75"
                  />
                </RadialGradient>
              </Defs>
              <Circle
                cx="160"
                cy="160"
                r={PLANET_RADIUS}
                fill={'url(#' + uid + 'body)'}
                opacity={profile.body}
              />
              <Circle
                cx="160"
                cy="160"
                r={PLANET_RADIUS}
                stroke={persona.color}
                strokeWidth={persona.id === 'echo' ? 0.7 : 0.45}
                strokeOpacity={persona.id === 'echo' ? 0.32 : 0.2}
                fill="none"
              />
            </Svg>
            <Animated.View
              testID={!miniature ? 'voice-planet-core' : undefined}
              style={[
                styles.layer,
                {
                  opacity: Animated.add(
                    0.11,
                    Animated.add(
                      Animated.multiply(breathing, 0.14),
                      Animated.multiply(energy, 0.1),
                    ),
                  ),
                },
              ]}
            >
              <Svg width={PLANET_SIZE} height={PLANET_SIZE}>
                <Defs>
                  <RadialGradient id={uid + 'core'}>
                    <Stop
                      offset="0"
                      stopColor={persona.color}
                      stopOpacity="0.65"
                    />
                    <Stop
                      offset="0.6"
                      stopColor={persona.shadow}
                      stopOpacity="0.25"
                    />
                    <Stop
                      offset="1"
                      stopColor={persona.color}
                      stopOpacity="0"
                    />
                  </RadialGradient>
                </Defs>
                <Circle
                  cx="160"
                  cy="160"
                  r="110"
                  fill={'url(#' + uid + 'core)'}
                />
              </Svg>
            </Animated.View>
            {miniature && (
              <Animated.View
                style={[
                  styles.layer,
                  {
                    transform: [
                      {
                        scale: Animated.add(
                          1,
                          Animated.multiply(
                            breathing,
                            profile.breathDepth * 0.25,
                          ),
                        ),
                      },
                    ],
                  },
                ]}
              >
                <Svg width={PLANET_SIZE} height={PLANET_SIZE}>
                  {cloud.map((particle, i) => {
                    const frame = particle.frames[0];
                    return (
                      <Circle
                        key={i}
                        cx={PLANET_CENTER + frame.x}
                        cy={PLANET_CENTER + frame.y}
                        r={particle.size * 1.1}
                        fill={
                          particle.bright ? persona.highlight : persona.color
                        }
                        opacity={frame.opacity}
                      />
                    );
                  })}
                </Svg>
              </Animated.View>
            )}
            {!miniature && (
              <ParticleField
                persona={persona}
                cloud={cloud}
                rotation={rotation}
                current={current}
                energy={energy}
                breathing={breathing}
                shine={shine}
                flowBlend={flowBlend}
              />
            )}
          </View>
          {persona.ring && rings(true)}

          <Animated.View
            testID={!miniature ? 'voice-planet-glisten' : undefined}
            style={[
              styles.layer,
              {
                opacity: Animated.multiply(glisten, 0.7),
                transform: [
                  {
                    rotate: shine.interpolate({
                      inputRange: [0, 1],
                      outputRange: ['-35deg', '250deg'],
                    }),
                  },
                ],
              },
            ]}
          >
            <Svg width={PLANET_SIZE} height={PLANET_SIZE}>
              <Defs>
                <RadialGradient id={uid + 'specular'}>
                  <Stop
                    offset="0"
                    stopColor={persona.highlight}
                    stopOpacity="0.20"
                  />
                  <Stop
                    offset="0.5"
                    stopColor={persona.color}
                    stopOpacity="0.10"
                  />
                  <Stop offset="1" stopColor={persona.color} stopOpacity="0" />
                </RadialGradient>
              </Defs>
              <Circle
                cx="110"
                cy="66"
                r="50"
                fill={'url(#' + uid + 'specular)'}
              />
              <Path
                d="M62 81 A126 126 0 0 1 172 35"
                stroke={persona.color}
                strokeWidth="9"
                strokeOpacity="0.10"
                fill="none"
                strokeLinecap="round"
              />
              <Path
                d="M62 81 A126 126 0 0 1 172 35"
                stroke={persona.highlight}
                strokeWidth="1.5"
                strokeOpacity="0.42"
                fill="none"
                strokeLinecap="round"
              />
            </Svg>
          </Animated.View>

          {!miniature &&
            ORBIT_PARTICLES.map((particle, i) => (
              <Animated.View
                key={i}
                testID={i === 0 ? 'voice-planet-orbit-particle' : undefined}
                style={[
                  styles.particle,
                  {
                    left: PLANET_CENTER,
                    top: PLANET_CENTER,
                    width: particle.size,
                    height: particle.size,
                    borderRadius: 2,
                    backgroundColor: persona.highlight,
                    opacity: orbit.interpolate({
                      inputRange: FLOW_FRAMES,
                      outputRange: particle.frames.map(
                        (frame) => frame.opacity,
                      ),
                    }),
                    transform: [
                      {
                        translateX: orbit.interpolate({
                          inputRange: FLOW_FRAMES,
                          outputRange: particle.frames.map((frame) => frame.x),
                        }),
                      },
                      {
                        translateY: orbit.interpolate({
                          inputRange: FLOW_FRAMES,
                          outputRange: particle.frames.map((frame) => frame.y),
                        }),
                      },
                    ],
                  },
                ]}
              />
            ))}
        </Animated.View>
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  stage: { width: PLANET_SIZE, height: PLANET_SIZE, position: 'absolute' },
  layer: { width: PLANET_SIZE, height: PLANET_SIZE, position: 'absolute' },
  particle: { position: 'absolute' },
});
