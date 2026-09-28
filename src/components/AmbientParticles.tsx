import { useEffect, useMemo, useRef } from 'react';
import { LinearGradient } from 'expo-linear-gradient';
import { Animated, Easing, StyleSheet, View } from 'react-native';

import type { SessionState } from '../sessionMachine';

type AmbientParticlesProps = {
  state: SessionState;
};

type Particle = {
  directionX: number;
  directionY: number;
  left: `${number}%`;
  size: number;
  top: number;
  travelX: number;
  travelY: number;
};

type AmbientMotionProfile = {
  activity: number;
  duration: number;
  haze: number;
  motion: number;
  radial: number;
};

// Five fixed points keep the atmosphere sparse. State changes only adjust their
// light and drift; this is deliberately not a particle emitter or starfield.
const PARTICLES: Particle[] = [
  { directionX: -2, directionY: -1, left: '18%', size: 2, top: 154, travelX: 3, travelY: -5 },
  { directionX: 2, directionY: -1, left: '78%', size: 2, top: 218, travelX: -4, travelY: -6 },
  { directionX: -1.5, directionY: 0.5, left: '10%', size: 1, top: 388, travelX: 3, travelY: -4 },
  { directionX: 1.7, directionY: 1, left: '88%', size: 2, top: 474, travelX: -3, travelY: -5 },
  { directionX: -1, directionY: 1.2, left: '28%', size: 1, top: 590, travelX: 2, travelY: -4 },
];

function getMotionProfile(state: SessionState): AmbientMotionProfile {
  switch (state) {
    case 'Listening':
      return { activity: 0.16, duration: 6500, haze: 0.9, motion: 0.85, radial: 1 };
    case 'Processing':
      return { activity: 0.07, duration: 5000, haze: 0.7, motion: 0.45, radial: -0.55 };
    case 'Speaking':
      return { activity: 0.13, duration: 4500, haze: 1, motion: 1, radial: 1.35 };
    case 'Idle':
    default:
      return { activity: 0.08, duration: 10000, haze: 0.62, motion: 0.35, radial: 0 };
  }
}

export function AmbientParticles({ state }: AmbientParticlesProps) {
  const profile = useMemo(() => getMotionProfile(state), [state]);
  const drift = useRef(new Animated.Value(0)).current;
  const activity = useRef(new Animated.Value(profile.activity)).current;
  const motion = useRef(new Animated.Value(profile.motion)).current;
  const radial = useRef(new Animated.Value(profile.radial)).current;
  const haze = useRef(new Animated.Value(profile.haze)).current;

  useEffect(() => {
    const transition = Animated.parallel([
      Animated.timing(activity, {
        duration: 620,
        easing: Easing.inOut(Easing.cubic),
        toValue: profile.activity,
        useNativeDriver: true,
      }),
      Animated.timing(motion, {
        duration: 720,
        easing: Easing.inOut(Easing.cubic),
        toValue: profile.motion,
        useNativeDriver: true,
      }),
      Animated.spring(radial, {
        damping: 18,
        mass: 0.8,
        stiffness: 68,
        toValue: profile.radial,
        useNativeDriver: true,
      }),
      Animated.timing(haze, {
        duration: 780,
        easing: Easing.inOut(Easing.cubic),
        toValue: profile.haze,
        useNativeDriver: true,
      }),
    ]);
    transition.start();
    return () => transition.stop();
  }, [activity, haze, motion, profile, radial]);

  useEffect(() => {
    const atmosphericDrift = Animated.loop(
      Animated.sequence([
        Animated.timing(drift, {
          duration: profile.duration,
          easing: Easing.inOut(Easing.sin),
          isInteraction: false,
          toValue: 1,
          useNativeDriver: true,
        }),
        Animated.timing(drift, {
          duration: profile.duration,
          easing: Easing.inOut(Easing.sin),
          isInteraction: false,
          toValue: 0,
          useNativeDriver: true,
        }),
      ]),
    );
    atmosphericDrift.start();
    return () => atmosphericDrift.stop();
  }, [drift, profile.duration]);

  const driftPosition = drift.interpolate({
    inputRange: [0, 0.5, 1],
    outputRange: [-1, 1, -1],
  });
  const shimmer = drift.interpolate({
    inputRange: [0, 0.5, 1],
    outputRange: [0.62, 1, 0.62],
  });
  const hazeBreath = drift.interpolate({
    inputRange: [0, 0.5, 1],
    outputRange: [0.86, 1, 0.86],
  });

  return (
    <View pointerEvents="none" style={styles.layer}>
      {PARTICLES.map((particle) => {
        const translateX = Animated.add(
          Animated.multiply(
            Animated.multiply(driftPosition, motion),
            particle.travelX,
          ),
          Animated.multiply(radial, particle.directionX),
        );
        const translateY = Animated.add(
          Animated.multiply(
            Animated.multiply(driftPosition, motion),
            particle.travelY,
          ),
          Animated.multiply(radial, particle.directionY),
        );

        return (
          <Animated.View
            key={`${particle.left}-${particle.top}`}
            style={[
              styles.particle,
              {
                height: particle.size,
                left: particle.left,
                opacity: Animated.multiply(activity, shimmer),
                top: particle.top,
                transform: [{ translateX }, { translateY }],
                width: particle.size,
              },
            ]}
          />
        );
      })}
      <Animated.View
        style={[
          styles.bottomAtmosphere,
          { opacity: Animated.multiply(haze, hazeBreath) },
        ]}
      >
        <LinearGradient
          colors={['rgba(0, 0, 0, 0)', 'rgba(2, 10, 18, 0.025)', 'rgba(5, 24, 43, 0.07)']}
          locations={[0, 0.62, 1]}
          style={styles.bottomAtmosphereGradient}
        />
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  layer: {
    bottom: 0,
    left: 0,
    position: 'absolute',
    right: 0,
    top: 0,
  },
  particle: {
    backgroundColor: '#bceeff',
    borderRadius: 2,
    position: 'absolute',
    shadowColor: '#50d7ff',
    shadowOpacity: 0.5,
    shadowRadius: 5,
  },
  bottomAtmosphere: {
    bottom: 0,
    height: 240,
    left: 0,
    position: 'absolute',
    right: 0,
  },
  bottomAtmosphereGradient: {
    flex: 1,
  },
});
