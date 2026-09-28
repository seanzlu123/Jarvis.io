import { useEffect, useMemo, useRef } from 'react';
import { Animated, Easing, StyleSheet, View } from 'react-native';
import Svg, { Circle, Defs, RadialGradient, Stop } from 'react-native-svg';

import type { SessionState } from '../sessionMachine';

type JarvisOrbProps = {
  state: SessionState;
  hasError: boolean;
};

type OrbMotionProfile = {
  baseScale: number;
  breathAmount: number;
  depthContrast: number;
  exhaleDuration: number;
  fieldScale: number;
  haloBreathAmount: number;
  haloOpacity: number;
  haloScale: number;
  holdDuration: number;
  inhaleDuration: number;
  intensity: number;
  microMotion: number;
  restDuration: number;
  speechEnergy: number;
  transitionDuration: number;
};

type Vector3 = {
  x: number;
  y: number;
  z: number;
};

type ParticleFrame = {
  depth: number;
  energy: number;
  microX: number;
  microY: number;
  scale: number;
  x: number;
  y: number;
};

type PointParticle = {
  color: string;
  frames: ParticleFrame[];
  group: number;
  opacityWeight: number;
  radialX: number;
  radialY: number;
  size: number;
  wavePhase: number;
};

const ORB_SIZE = 342;
const ORB_CENTER = ORB_SIZE / 2;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
const FLOW_GROUP_COUNT = 3;
const FRAME_COUNT = 12;
const FRAME_INPUT = Array.from(
  { length: FRAME_COUNT + 1 },
  (_, index) => index / FRAME_COUNT,
);
const WAVE_INPUT = Array.from({ length: 13 }, (_, index) => index / 12);

function fractional(value: number) {
  return value - Math.floor(value);
}

function circularDistance(first: number, second: number) {
  const distance = Math.abs(first - second);
  return Math.min(distance, 1 - distance);
}

function travelingWave(progress: number, phase: number) {
  const distance = circularDistance(progress, phase);
  return Math.exp(-(distance * distance) / (2 * 0.115 * 0.115));
}

function normalize(vector: Vector3): Vector3 {
  const length = Math.sqrt(
    vector.x * vector.x + vector.y * vector.y + vector.z * vector.z,
  );
  return {
    x: vector.x / length,
    y: vector.y / length,
    z: vector.z / length,
  };
}

const FLOW_AXES = [
  normalize({ x: 0.08, y: 1, z: 0.14 }),
  normalize({ x: 0.72, y: -0.16, z: 0.68 }),
  normalize({ x: 0.84, y: 0.38, z: 0.18 }),
];
const FLOW_DIRECTIONS = [1, -1, 1];

function rotateAroundAxis(
  point: Vector3,
  axis: Vector3,
  angle: number,
): Vector3 {
  const cosine = Math.cos(angle);
  const sine = Math.sin(angle);
  const dot = point.x * axis.x + point.y * axis.y + point.z * axis.z;

  return {
    x:
      point.x * cosine +
      (axis.y * point.z - axis.z * point.y) * sine +
      axis.x * dot * (1 - cosine),
    y:
      point.y * cosine +
      (axis.z * point.x - axis.x * point.z) * sine +
      axis.y * dot * (1 - cosine),
    z:
      point.z * cosine +
      (axis.x * point.y - axis.y * point.x) * sine +
      axis.z * dot * (1 - cosine),
  };
}

function projectPoint(
  point: Vector3,
  progress: number,
  phase: number,
  group: number,
): ParticleFrame {
  const depth = (point.z + 1) / 2;
  const perspective = 0.9 + depth * 0.11;
  const tangentLength = Math.max(0.2, Math.sqrt(point.x * point.x + point.y * point.y));
  const tangentDirection = group === 1 ? -1 : 1;
  const wave = Math.sin(
    Math.PI * 2 * (progress * (group + 2) + phase),
  );
  const shimmer = 1 + Math.sin(
    Math.PI * 2 * (progress * 5 + phase),
  ) * 0.022;

  return {
    depth,
    energy: depth * shimmer,
    microX: (-point.y / tangentLength) * tangentDirection * wave * 1.4,
    microY: (point.x / tangentLength) * tangentDirection * wave * 1.4,
    scale: (0.66 + depth * 0.8) * (1 + wave * 0.008),
    x: point.x * 133 * perspective,
    y: point.y * 131 * (0.99 - depth * 0.02),
  };
}

function particleColor(index: number, isVolumePoint: boolean) {
  if (index % 29 === 0 || index % 41 === 0) {
    return '#e5fbff';
  }
  if (index % 5 === 0) {
    return '#8ce8ff';
  }
  return isVolumePoint ? '#43b9ef' : '#60cdf5';
}

function createParticle(
  position: Vector3,
  index: number,
  isVolumePoint: boolean,
): PointParticle {
  const group = index % FLOW_GROUP_COUNT;
  const currentPhase = fractional((index + 1) * 0.61803398875);
  const phaseWarp = (fractional((index + 3) * 0.38196601125) - 0.5) * 0.24;
  const frames = FRAME_INPUT.map((progress) => {
    const angle =
      FLOW_DIRECTIONS[group] * Math.PI * 2 * progress +
      phaseWarp * Math.sin(progress * Math.PI * 2);
    return projectPoint(
      rotateAroundAxis(position, FLOW_AXES[group], angle),
      progress,
      currentPhase,
      group,
    );
  });
  const sizeVariation = fractional((index + 4) * 0.3761);
  const radialLength = Math.max(
    0.18,
    Math.sqrt(position.x * position.x + position.y * position.y),
  );
  const diagonalPosition = (
    position.x * 0.56 +
    position.y * 0.72 +
    position.z * 0.4 +
    1.68
  ) / 3.36;
  const azimuth = fractional(
    Math.atan2(position.z, position.x) / (Math.PI * 2) + 1,
  );

  return {
    color: particleColor(index, isVolumePoint),
    frames,
    group,
    opacityWeight: isVolumePoint ? 0.9 : 1,
    radialX: position.x / radialLength,
    radialY: position.y / radialLength,
    size: 1.15 + sizeVariation * 1.6 + (index % 37 === 0 ? 0.55 : 0),
    wavePhase: fractional(diagonalPosition * 0.74 + azimuth * 0.26),
  };
}

// The shell preserves the silhouette; the volume points make front/back motion
// legible as the three deterministic flow groups rotate through depth.
function createPointCloud() {
  const points: PointParticle[] = [];
  const shellCount = 126;
  const volumeCount = 66;

  for (let index = 0; index < shellCount; index += 1) {
    const y = 1 - ((index + 0.5) / shellCount) * 2;
    const latitudeRadius = Math.sqrt(1 - y * y);
    const theta = index * GOLDEN_ANGLE;
    const shellLift = index % 31 === 0 ? 1.018 : 1;
    const position = {
      x: Math.cos(theta) * latitudeRadius * shellLift,
      y: y * shellLift,
      z: Math.sin(theta) * latitudeRadius * shellLift,
    };
    points.push(createParticle(position, index, false));
  }

  for (let index = 0; index < volumeCount; index += 1) {
    const directionY = 1 - 2 * fractional((index + 1) * 0.61803398875);
    const directionRadius = Math.sqrt(1 - directionY * directionY);
    const theta = Math.PI * 2 * fractional((index + 1) * 0.754877666);
    const volumeRadius = 0.16 + 0.78 * Math.cbrt(
      fractional((index + 1) * 0.41421356237),
    );
    const position = {
      x: Math.cos(theta) * directionRadius * volumeRadius,
      y: directionY * volumeRadius,
      z: Math.sin(theta) * directionRadius * volumeRadius,
    };
    points.push(createParticle(position, shellCount + index, true));
  }

  return points;
}

const POINT_CLOUD = createPointCloud();

function getMotionProfile(state: SessionState): OrbMotionProfile {
  switch (state) {
    case 'Listening':
      return {
        baseScale: 1,
        breathAmount: 0.026,
        depthContrast: 0.68,
        exhaleDuration: 2500,
        fieldScale: 1.028,
        haloBreathAmount: 0.045,
        haloOpacity: 0.44,
        haloScale: 1.045,
        holdDuration: 350,
        inhaleDuration: 2200,
        intensity: 1,
        microMotion: 0.7,
        restDuration: 500,
        speechEnergy: 0,
        transitionDuration: 480,
      };
    case 'Processing':
      return {
        baseScale: 0.994,
        breathAmount: 0.012,
        depthContrast: 0.69,
        exhaleDuration: 1850,
        fieldScale: 0.968,
        haloBreathAmount: 0.022,
        haloOpacity: 0.34,
        haloScale: 0.985,
        holdDuration: 220,
        inhaleDuration: 1650,
        intensity: 0.96,
        microMotion: 0.58,
        restDuration: 350,
        speechEnergy: 0,
        transitionDuration: 440,
      };
    case 'Speaking':
      return {
        baseScale: 0.996,
        breathAmount: 0.045,
        depthContrast: 0.68,
        exhaleDuration: 1450,
        fieldScale: 1.035,
        haloBreathAmount: 0.075,
        haloOpacity: 0.5,
        haloScale: 1.09,
        holdDuration: 180,
        inhaleDuration: 1250,
        intensity: 1,
        microMotion: 0.92,
        restDuration: 260,
        speechEnergy: 1,
        transitionDuration: 460,
      };
    case 'Idle':
    default:
      return {
        baseScale: 0.996,
        breathAmount: 0.018,
        depthContrast: 0.64,
        exhaleDuration: 3500,
        fieldScale: 1,
        haloBreathAmount: 0.032,
        haloOpacity: 0.28,
        haloScale: 1,
        holdDuration: 550,
        inhaleDuration: 3100,
        intensity: 0.92,
        microMotion: 0.3,
        restDuration: 900,
        speechEnergy: 0,
        transitionDuration: 620,
      };
  }
}

function createBreathLoop(
  value: Animated.Value,
  profile: OrbMotionProfile,
) {
  return Animated.loop(
    Animated.sequence([
      Animated.timing(value, {
        duration: profile.inhaleDuration,
        easing: Easing.inOut(Easing.cubic),
        isInteraction: false,
        toValue: 1,
        useNativeDriver: true,
      }),
      Animated.delay(profile.holdDuration),
      Animated.timing(value, {
        duration: profile.exhaleDuration,
        easing: Easing.inOut(Easing.cubic),
        isInteraction: false,
        toValue: 0,
        useNativeDriver: true,
      }),
      Animated.delay(profile.restDuration),
    ]),
  );
}

function createContinuousLoop(value: Animated.Value, duration: number) {
  return Animated.loop(
    Animated.timing(value, {
      duration,
      easing: Easing.linear,
      isInteraction: false,
      toValue: 1,
      useNativeDriver: true,
    }),
  );
}

export function JarvisOrb({ state, hasError }: JarvisOrbProps) {
  const profile = useMemo(() => getMotionProfile(state), [state]);
  const breath = useRef(new Animated.Value(0)).current;
  const flowA = useRef(new Animated.Value(0)).current;
  const flowB = useRef(new Animated.Value(0)).current;
  const flowC = useRef(new Animated.Value(0)).current;
  const speakingWave = useRef(new Animated.Value(0)).current;
  const fieldPresence = useRef(new Animated.Value(profile.fieldScale)).current;
  const haloPresence = useRef(new Animated.Value(profile.haloOpacity)).current;
  const haloScalePresence = useRef(new Animated.Value(profile.haloScale)).current;
  const intensityPresence = useRef(new Animated.Value(profile.intensity)).current;
  const depthContrastPresence = useRef(
    new Animated.Value(profile.depthContrast),
  ).current;
  const microMotionPresence = useRef(
    new Animated.Value(profile.microMotion),
  ).current;
  // This scalar is the single future hook for playback-amplitude reactivity.
  // Today it transitions between 0 and 1 from the existing session state only.
  const speechEnergyPresence = useRef(
    new Animated.Value(profile.speechEnergy),
  ).current;

  useEffect(() => {
    const transition = Animated.parallel([
      Animated.spring(fieldPresence, {
        damping: state === 'Listening' ? 15 : 18,
        mass: 0.75,
        overshootClamping: state === 'Processing',
        stiffness: state === 'Listening' ? 96 : 82,
        toValue: profile.fieldScale,
        useNativeDriver: true,
      }),
      Animated.spring(haloScalePresence, {
        damping: 18,
        mass: 0.8,
        stiffness: 72,
        toValue: profile.haloScale,
        useNativeDriver: true,
      }),
      Animated.timing(haloPresence, {
        duration: profile.transitionDuration + 100,
        easing: Easing.inOut(Easing.cubic),
        toValue: hasError ? profile.haloOpacity * 0.48 : profile.haloOpacity,
        useNativeDriver: true,
      }),
      Animated.timing(intensityPresence, {
        duration: profile.transitionDuration,
        easing: Easing.inOut(Easing.cubic),
        toValue: hasError ? profile.intensity * 0.58 : profile.intensity,
        useNativeDriver: true,
      }),
      Animated.timing(depthContrastPresence, {
        duration: profile.transitionDuration + 120,
        easing: Easing.inOut(Easing.cubic),
        toValue: profile.depthContrast,
        useNativeDriver: true,
      }),
      Animated.timing(microMotionPresence, {
        duration: profile.transitionDuration + 160,
        easing: Easing.inOut(Easing.cubic),
        toValue: profile.microMotion,
        useNativeDriver: true,
      }),
      Animated.timing(speechEnergyPresence, {
        duration: profile.transitionDuration + 180,
        easing: Easing.inOut(Easing.cubic),
        toValue: profile.speechEnergy,
        useNativeDriver: true,
      }),
    ]);

    transition.start();
    return () => transition.stop();
  }, [
    depthContrastPresence,
    fieldPresence,
    haloPresence,
    haloScalePresence,
    hasError,
    intensityPresence,
    microMotionPresence,
    profile,
    speechEnergyPresence,
    state,
  ]);

  useEffect(() => {
    const loop = createBreathLoop(breath, profile);
    loop.start();
    return () => loop.stop();
  }, [breath, profile]);

  useEffect(() => {
    const loops = [
      createContinuousLoop(flowA, 32000),
      createContinuousLoop(flowB, 39000),
      createContinuousLoop(flowC, 47000),
      createContinuousLoop(speakingWave, 3400),
    ];
    loops.forEach((loop) => loop.start());
    return () => loops.forEach((loop) => loop.stop());
  }, [flowA, flowB, flowC, speakingWave]);

  const breathScale = breath.interpolate({
    inputRange: [0, 1],
    outputRange: [profile.baseScale, 1 + profile.breathAmount],
  });
  const fieldScale = Animated.multiply(fieldPresence, breathScale);
  const breathBrightness = breath.interpolate({
    inputRange: [0, 0.72, 1],
    outputRange: [0.88, 0.97, 1],
  });
  const particleBrightness = Animated.multiply(
    intensityPresence,
    breathBrightness,
  );
  const haloScale = Animated.multiply(
    haloScalePresence,
    breath.interpolate({
      inputRange: [0, 1],
      outputRange: [0.985, 1 + profile.haloBreathAmount],
    }),
  );
  const haloOpacity = Animated.multiply(haloPresence, breathBrightness);
  const haloWave = speakingWave.interpolate({
    inputRange: [0, 0.2, 0.45, 0.7, 1],
    outputRange: [0, 0.28, 0.76, 1, 0],
  });
  const activeHaloWave = Animated.multiply(
    haloWave,
    speechEnergyPresence,
  );
  const expressiveHaloScale = Animated.multiply(
    haloScale,
    Animated.add(1, Animated.multiply(activeHaloWave, 0.045)),
  );
  const expressiveHaloOpacity = Animated.add(
    haloOpacity,
    Animated.multiply(activeHaloWave, 0.065),
  );
  const flowClocks = [flowA, flowB, flowC];

  const accessibilityLabel = hasError
    ? 'Jarvis encountered an error'
    : `Jarvis is ${state}`;

  return (
    <View
      accessibilityLabel={accessibilityLabel}
      accessibilityRole="image"
      pointerEvents="none"
      style={styles.stage}
    >
      <Animated.View
        style={[
          styles.halo,
          {
            opacity: expressiveHaloOpacity,
            transform: [{ scale: expressiveHaloScale }],
          },
        ]}
      >
        <Svg height={ORB_SIZE} viewBox={`0 0 ${ORB_SIZE} ${ORB_SIZE}`} width={ORB_SIZE}>
          <Defs>
            <RadialGradient id="jarvis-halo" cx="50%" cy="50%" r="50%">
              <Stop offset="0" stopColor="#20bff5" stopOpacity="0.36" />
              <Stop offset="0.38" stopColor="#168dcc" stopOpacity="0.2" />
              <Stop offset="0.72" stopColor="#0e65a5" stopOpacity="0.09" />
              <Stop offset="1" stopColor="#062342" stopOpacity="0" />
            </RadialGradient>
            <RadialGradient id="jarvis-core" cx="50%" cy="50%" r="50%">
              <Stop offset="0" stopColor="#6be1ff" stopOpacity="0.32" />
              <Stop offset="0.46" stopColor="#19aee8" stopOpacity="0.13" />
              <Stop offset="1" stopColor="#075b9a" stopOpacity="0" />
            </RadialGradient>
          </Defs>
          <Circle cx={ORB_CENTER} cy={ORB_CENTER} fill="url(#jarvis-halo)" r={166} />
          <Circle cx={ORB_CENTER} cy={ORB_CENTER} fill="url(#jarvis-core)" r={108} />
        </Svg>
      </Animated.View>

      <Animated.View style={[styles.field, { transform: [{ scale: fieldScale }] }]}>
        {POINT_CLOUD.map((particle, index) => {
          const flow = flowClocks[particle.group];
          const translateX = flow.interpolate({
            inputRange: FRAME_INPUT,
            outputRange: particle.frames.map((frame) => frame.x),
          });
          const translateY = flow.interpolate({
            inputRange: FRAME_INPUT,
            outputRange: particle.frames.map((frame) => frame.y),
          });
          const energy = flow.interpolate({
            inputRange: FRAME_INPUT,
            outputRange: particle.frames.map((frame) => frame.energy),
          });
          const depthScale = flow.interpolate({
            inputRange: FRAME_INPUT,
            outputRange: particle.frames.map((frame) => frame.scale),
          });
          const waveResponse = speakingWave.interpolate({
            inputRange: WAVE_INPUT,
            outputRange: WAVE_INPUT.map((progress) =>
              travelingWave(progress, particle.wavePhase),
            ),
          });
          const activeWave = Animated.multiply(
            waveResponse,
            speechEnergyPresence,
          );
          const microX = flow.interpolate({
            inputRange: FRAME_INPUT,
            outputRange: particle.frames.map((frame) => frame.microX),
          });
          const microY = flow.interpolate({
            inputRange: FRAME_INPUT,
            outputRange: particle.frames.map((frame) => frame.microY),
          });
          const depthOpacity = Animated.add(
            0.18,
            Animated.multiply(energy, depthContrastPresence),
          );
          const baseOpacity = Animated.multiply(
            depthOpacity,
            particleBrightness,
          );
          const opacity = Animated.multiply(
            Animated.add(
              baseOpacity,
              Animated.multiply(activeWave, 0.12),
            ),
            particle.opacityWeight,
          );
          const waveScale = Animated.add(
            1,
            Animated.multiply(activeWave, 0.115),
          );

          return (
            <Animated.View
              key={index}
              style={[
                styles.particle,
                {
                  backgroundColor: particle.color,
                  borderRadius: particle.size / 2,
                  height: particle.size,
                  left: ORB_CENTER - particle.size / 2,
                  opacity,
                  top: ORB_CENTER - particle.size / 2,
                  transform: [
                    {
                      translateX: Animated.add(
                        Animated.add(
                          translateX,
                          Animated.multiply(
                            microX,
                            microMotionPresence,
                          ),
                        ),
                        Animated.multiply(activeWave, particle.radialX * 4.2),
                      ),
                    },
                    {
                      translateY: Animated.add(
                        Animated.add(
                          translateY,
                          Animated.multiply(
                            microY,
                            microMotionPresence,
                          ),
                        ),
                        Animated.multiply(activeWave, particle.radialY * 4.2),
                      ),
                    },
                    { scale: Animated.multiply(depthScale, waveScale) },
                  ],
                  width: particle.size,
                },
              ]}
            />
          );
        })}
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  field: {
    height: ORB_SIZE,
    position: 'absolute',
    width: ORB_SIZE,
  },
  halo: {
    height: ORB_SIZE,
    position: 'absolute',
    width: ORB_SIZE,
  },
  particle: {
    position: 'absolute',
  },
  stage: {
    alignItems: 'center',
    height: 350,
    justifyContent: 'center',
    width: 370,
  },
});
