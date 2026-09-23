import { useEffect, useMemo, useRef } from 'react';
import { Animated, Easing, StyleSheet, View } from 'react-native';
import Svg, {
  Defs,
  Ellipse,
  LinearGradient,
  Path,
  RadialGradient,
  Stop,
} from 'react-native-svg';

import type { SessionState } from '../sessionMachine';

type JarvisOrbProps = {
  // App.tsx owns this state. The orb only translates it into visual energy.
  state: SessionState;
  // A failed request tints the same visual language instead of replacing the UI.
  hasError: boolean;
};

type OrbMood = {
  bloom: string;
  bright: string;
  deep: string;
  flowDuration: number;
  maximumScale: number;
  minimumScale: number;
  pulseDuration: number;
};

function getOrbMood(state: SessionState, hasError: boolean): OrbMood {
  if (hasError) {
    return {
      bloom: '#fb7185',
      bright: '#ffd3dc',
      deep: '#571536',
      flowDuration: 7000,
      maximumScale: 1.035,
      minimumScale: 0.98,
      pulseDuration: 1500,
    };
  }

  switch (state) {
    case 'Listening':
      return {
        bloom: '#1dbef3',
        bright: '#c4f7ff',
        deep: '#063b99',
        flowDuration: 5200,
        maximumScale: 1.095,
        minimumScale: 0.99,
        pulseDuration: 980,
      };
    case 'Processing':
      return {
        bloom: '#4f9eff',
        bright: '#d9efff',
        deep: '#112c85',
        flowDuration: 2500,
        maximumScale: 1.04,
        minimumScale: 0.95,
        pulseDuration: 820,
      };
    case 'Speaking':
      return {
        bloom: '#35d8e6',
        bright: '#e3feff',
        deep: '#075e93',
        flowDuration: 3900,
        maximumScale: 1.14,
        minimumScale: 0.985,
        pulseDuration: 700,
      };
    case 'Idle':
    default:
      return {
        bloom: '#2779dc',
        bright: '#a9dfff',
        deep: '#082461',
        flowDuration: 10500,
        maximumScale: 1.025,
        minimumScale: 0.965,
        pulseDuration: 3000,
      };
  }
}

// A visual-only energy form: intentionally made from translucent, asymmetric
// SVG layers rather than UI rings. It never starts recording or changes state.
export function JarvisOrb({ state, hasError }: JarvisOrbProps) {
  const breath = useRef(new Animated.Value(0)).current;
  const flow = useRef(new Animated.Value(0)).current;
  const counterFlow = useRef(new Animated.Value(0)).current;
  const wake = useRef(new Animated.Value(0)).current;
  const mood = useMemo(() => getOrbMood(state, hasError), [hasError, state]);

  useEffect(() => {
    breath.stopAnimation();
    breath.setValue(0);

    const breathing = Animated.loop(
      Animated.sequence([
        Animated.timing(breath, {
          toValue: 1,
          duration: mood.pulseDuration,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
        Animated.timing(breath, {
          toValue: 0,
          duration: mood.pulseDuration,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
      ]),
    );

    breathing.start();
    return () => breathing.stop();
  }, [breath, mood.pulseDuration]);

  useEffect(() => {
    flow.stopAnimation();
    counterFlow.stopAnimation();
    flow.setValue(0);
    counterFlow.setValue(0);

    const forwardFlow = Animated.loop(
      Animated.timing(flow, {
        toValue: 1,
        duration: mood.flowDuration,
        easing: Easing.linear,
        useNativeDriver: true,
      }),
    );
    const reverseFlow = Animated.loop(
      Animated.timing(counterFlow, {
        toValue: 1,
        duration: mood.flowDuration * 1.34,
        easing: Easing.linear,
        useNativeDriver: true,
      }),
    );

    forwardFlow.start();
    reverseFlow.start();
    return () => {
      forwardFlow.stop();
      reverseFlow.stop();
    };
  }, [counterFlow, flow, mood.flowDuration]);

  useEffect(() => {
    wake.stopAnimation();
    wake.setValue(0);

    // A single ripple makes the armed Listening state feel like a wake-up moment.
    if (state !== 'Listening' || hasError) {
      return undefined;
    }

    const wakeUp = Animated.timing(wake, {
      toValue: 1,
      duration: 900,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    });
    wakeUp.start();
    return () => wakeUp.stop();
  }, [hasError, state, wake]);

  const orbScale = breath.interpolate({
    inputRange: [0, 1],
    outputRange: [mood.minimumScale, mood.maximumScale],
  });
  const bloomScale = breath.interpolate({
    inputRange: [0, 1],
    outputRange: [0.9, state === 'Speaking' ? 1.3 : 1.16],
  });
  const bloomOpacity = breath.interpolate({
    inputRange: [0, 1],
    outputRange: [0.12, state === 'Idle' ? 0.24 : 0.48],
  });
  const primaryRotation = flow.interpolate({
    inputRange: [0, 1],
    outputRange: ['-5deg', '355deg'],
  });
  const secondaryRotation = counterFlow.interpolate({
    inputRange: [0, 1],
    outputRange: ['12deg', '-348deg'],
  });
  const innerDrift = flow.interpolate({
    inputRange: [0, 0.5, 1],
    outputRange: [-4, 5, -4],
  });
  const wakeScale = wake.interpolate({
    inputRange: [0, 1],
    outputRange: [0.72, 1.55],
  });
  const wakeOpacity = wake.interpolate({
    inputRange: [0, 0.15, 1],
    outputRange: [0, 0.4, 0],
  });

  return (
    <View accessibilityLabel={`Jarvis is ${state}`} style={styles.stage}>
      <Animated.View
        pointerEvents="none"
        style={[
          styles.wakeRipple,
          {
            borderColor: mood.bright,
            opacity: wakeOpacity,
            transform: [{ scale: wakeScale }],
          },
        ]}
      />
      <Animated.View
        pointerEvents="none"
        style={[
          styles.diffuseBloom,
          {
            backgroundColor: mood.bloom,
            opacity: bloomOpacity,
            shadowColor: mood.bloom,
            transform: [{ scale: bloomScale }],
          },
        ]}
      />
      <Animated.View style={[styles.artwork, { transform: [{ scale: orbScale }] }]}>
        <Svg height="100%" viewBox="0 0 300 300" width="100%">
          <Defs>
            <RadialGradient id="orb-aura" cx="50%" cy="47%" rx="57%" ry="57%">
              <Stop offset="0" stopColor={mood.bloom} stopOpacity="0.42" />
              <Stop offset="0.54" stopColor={mood.deep} stopOpacity="0.26" />
              <Stop offset="1" stopColor={mood.deep} stopOpacity="0" />
            </RadialGradient>
            <LinearGradient id="orb-membrane" x1="46" x2="255" y1="47" y2="250">
              <Stop offset="0" stopColor={mood.bright} stopOpacity="0.86" />
              <Stop offset="0.26" stopColor={mood.bloom} stopOpacity="0.34" />
              <Stop offset="0.68" stopColor={mood.deep} stopOpacity="0.12" />
              <Stop offset="1" stopColor={mood.bright} stopOpacity="0.58" />
            </LinearGradient>
            <LinearGradient id="orb-ribbon" x1="64" x2="238" y1="246" y2="60">
              <Stop offset="0" stopColor={mood.bright} stopOpacity="0.12" />
              <Stop offset="0.37" stopColor={mood.bloom} stopOpacity="0.95" />
              <Stop offset="0.72" stopColor={mood.bright} stopOpacity="0.92" />
              <Stop offset="1" stopColor={mood.bright} stopOpacity="0" />
            </LinearGradient>
            <LinearGradient id="orb-sheen" x1="70" x2="225" y1="78" y2="218">
              <Stop offset="0" stopColor="#ffffff" stopOpacity="0" />
              <Stop offset="0.5" stopColor={mood.bright} stopOpacity="0.7" />
              <Stop offset="1" stopColor="#ffffff" stopOpacity="0" />
            </LinearGradient>
          </Defs>

          <Ellipse cx="150" cy="151" fill="url(#orb-aura)" rx="140" ry="132" />
          <Path
            d="M54 151 C57 97 102 53 152 48 C211 43 256 82 253 145 C251 200 211 248 157 253 C103 258 50 212 54 151 Z"
            fill="url(#orb-membrane)"
            opacity="0.56"
          />
          <Path
            d="M76 176 C66 131 94 78 147 65 C203 51 243 88 234 139 C228 173 191 201 151 209 C115 216 82 202 76 176 Z"
            fill={mood.deep}
            opacity="0.63"
          />
          <Path
            d="M58 168 C83 136 113 140 143 153 C176 167 213 161 247 123"
            fill="none"
            opacity="0.9"
            stroke="url(#orb-ribbon)"
            strokeLinecap="round"
            strokeWidth="10"
          />
          <Path
            d="M72 191 C106 220 147 225 178 205 C208 186 219 150 201 112 C187 82 162 66 141 56"
            fill="none"
            opacity="0.78"
            stroke="url(#orb-ribbon)"
            strokeLinecap="round"
            strokeWidth="6"
          />
          <Path
            d="M84 105 C112 91 142 103 161 130 C179 155 203 159 224 145"
            fill="none"
            opacity="0.42"
            stroke="url(#orb-sheen)"
            strokeLinecap="round"
            strokeWidth="3"
          />
        </Svg>
      </Animated.View>
      <Animated.View
        pointerEvents="none"
        style={[
          styles.flowLayer,
          {
            transform: [{ rotate: primaryRotation }, { translateY: innerDrift }],
          },
        ]}
      >
        <Svg height="100%" viewBox="0 0 300 300" width="100%">
          <Defs>
            <LinearGradient id="flow-ribbon" x1="35" x2="250" y1="187" y2="82">
              <Stop offset="0" stopColor={mood.bright} stopOpacity="0" />
              <Stop offset="0.3" stopColor={mood.bloom} stopOpacity="0.2" />
              <Stop offset="0.52" stopColor={mood.bright} stopOpacity="0.98" />
              <Stop offset="0.78" stopColor={mood.bloom} stopOpacity="0.3" />
              <Stop offset="1" stopColor={mood.bright} stopOpacity="0" />
            </LinearGradient>
          </Defs>
          <Path
            d="M42 163 C78 105 128 90 169 113 C204 133 220 172 262 157"
            fill="none"
            stroke="url(#flow-ribbon)"
            strokeLinecap="round"
            strokeWidth="5"
          />
          <Path
            d="M56 197 C97 167 132 171 157 192 C185 216 218 212 244 185"
            fill="none"
            opacity="0.7"
            stroke="url(#flow-ribbon)"
            strokeLinecap="round"
            strokeWidth="3"
          />
        </Svg>
      </Animated.View>
      <Animated.View
        pointerEvents="none"
        style={[
          styles.counterFlowLayer,
          { transform: [{ rotate: secondaryRotation }] },
        ]}
      >
        <Svg height="100%" viewBox="0 0 300 300" width="100%">
          <Defs>
            <LinearGradient id="counter-flow" x1="67" x2="230" y1="62" y2="244">
              <Stop offset="0" stopColor={mood.bright} stopOpacity="0" />
              <Stop offset="0.5" stopColor={mood.bright} stopOpacity="0.58" />
              <Stop offset="1" stopColor={mood.bloom} stopOpacity="0" />
            </LinearGradient>
          </Defs>
          <Path
            d="M84 83 C111 62 158 66 189 91 C214 112 219 146 203 177"
            fill="none"
            stroke="url(#counter-flow)"
            strokeLinecap="round"
            strokeWidth="3"
          />
        </Svg>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  stage: {
    alignItems: 'center',
    height: 250,
    justifyContent: 'center',
    width: 250,
  },
  wakeRipple: {
    borderRadius: 125,
    borderWidth: 1,
    height: 170,
    position: 'absolute',
    width: 170,
  },
  diffuseBloom: {
    borderRadius: 120,
    height: 172,
    position: 'absolute',
    shadowOpacity: 1,
    shadowRadius: 46,
    width: 188,
  },
  artwork: {
    height: 230,
    position: 'absolute',
    width: 230,
  },
  flowLayer: {
    height: 228,
    position: 'absolute',
    width: 228,
  },
  counterFlowLayer: {
    height: 222,
    position: 'absolute',
    width: 222,
  },
});
