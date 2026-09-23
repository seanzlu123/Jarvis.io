import { useEffect, useRef } from 'react';
import { Animated, Easing, StyleSheet, View } from 'react-native';

type Particle = {
  left: `${number}%`;
  size: number;
  top: number;
  travelX: number;
  travelY: number;
};

// These are deliberately sparse and fixed. They add atmospheric depth without
// becoming a starfield, and have no connection to microphone or session data.
const PARTICLES: Particle[] = [
  { left: '14%', size: 2, top: 116, travelX: 8, travelY: -18 },
  { left: '25%', size: 3, top: 240, travelX: -7, travelY: -27 },
  { left: '74%', size: 2, top: 159, travelX: 10, travelY: -20 },
  { left: '86%', size: 3, top: 310, travelX: -8, travelY: -33 },
  { left: '8%', size: 2, top: 395, travelX: 9, travelY: -21 },
  { left: '92%', size: 2, top: 455, travelX: -10, travelY: -24 },
  { left: '19%', size: 2, top: 560, travelX: 6, travelY: -29 },
  { left: '79%', size: 3, top: 605, travelX: -7, travelY: -18 },
  { left: '38%', size: 2, top: 87, travelX: -5, travelY: -16 },
];

export function AmbientParticles() {
  const drift = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const animation = Animated.loop(
      Animated.sequence([
        Animated.timing(drift, {
          toValue: 1,
          duration: 8500,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
        Animated.timing(drift, {
          toValue: 0,
          duration: 8500,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
      ]),
    );
    animation.start();
    return () => animation.stop();
  }, [drift]);

  return (
    <View pointerEvents="none" style={styles.layer}>
      {PARTICLES.map((particle, index) => {
        const opacity = drift.interpolate({
          inputRange: [0, 0.5, 1],
          outputRange: [0.08, index % 2 === 0 ? 0.32 : 0.22, 0.08],
        });
        const translateX = drift.interpolate({
          inputRange: [0, 1],
          outputRange: [0, particle.travelX],
        });
        const translateY = drift.interpolate({
          inputRange: [0, 1],
          outputRange: [0, particle.travelY],
        });

        return (
          <Animated.View
            key={`${particle.left}-${particle.top}`}
            style={[
              styles.particle,
              {
                height: particle.size,
                left: particle.left,
                opacity,
                top: particle.top,
                transform: [{ translateX }, { translateY }],
                width: particle.size,
              },
            ]}
          />
        );
      })}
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
    backgroundColor: '#c7f5ff',
    borderRadius: 3,
    position: 'absolute',
    shadowColor: '#50d7ff',
    shadowOpacity: 1,
    shadowRadius: 7,
  },
});
