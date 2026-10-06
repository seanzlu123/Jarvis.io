import { useEffect, useMemo } from 'react';
import { Animated, Easing, Platform } from 'react-native';
import type { SessionState } from './sessionMachine';
import type { VoicePersonaId } from './voicePersonas';
import { PLANET_MOTION, planetStateMotion } from './voicePlanetMotion';

// RN Web reports the requested driver to Animated.loop, even when timing falls
// back to JS. Requesting native there runs only one iteration. Native devices
// still use the native driver; web explicitly owns a proper JS-driven loop.
export const PLANET_USE_NATIVE_DRIVER = Platform.OS !== 'web';

function createValues() {
  return {
    rotation: new Animated.Value(0),
    current: new Animated.Value(0),
    orbit: new Animated.Value(0),
    breath: new Animated.Value(0),
    shine: new Animated.Value(0),
    energy: new Animated.Value(0),
    expansion: new Animated.Value(1),
    flowBlend: new Animated.Value(0),
    opacity: new Animated.Value(1),
  };
}
export type PlanetAnimation = ReturnType<typeof createValues>;

export function usePlanetAnimation({
  id,
  state,
  playing,
  hasError,
  reducedMotion,
  miniature,
  thumbnailClock,
  thumbnailShineClock,
}: {
  id: VoicePersonaId;
  state: SessionState;
  playing: boolean;
  hasError: boolean;
  reducedMotion: boolean;
  miniature: boolean;
  thumbnailClock?: Animated.Value;
  thumbnailShineClock?: Animated.Value;
}) {
  const owned = useMemo(createValues, []);
  const animation = useMemo(
    () => ({
      ...owned,
      breath: miniature && thumbnailClock ? thumbnailClock : owned.breath,
      shine:
        miniature && thumbnailShineClock ? thumbnailShineClock : owned.shine,
    }),
    [owned, miniature, thumbnailClock, thumbnailShineClock],
  );
  const profile = PLANET_MOTION[id];

  // Base life has ONE owner. No conversational state in this effect; no state
  // transition can stop, reset, or replace these clocks.
  useEffect(() => {
    if (miniature) return;
    if (reducedMotion) {
      owned.breath.setValue(0);
      owned.shine.setValue(0);
      return;
    }
    const cycles: [Animated.Value, number][] = [
      [owned.rotation, profile.rotationMs],
      [owned.current, profile.currentMs],
      [owned.orbit, profile.orbitMs],
      [owned.breath, profile.breathMs],
      [owned.shine, profile.glistenMs],
    ];
    const loops = cycles.map(([value, duration]) =>
      Animated.loop(
        Animated.timing(value, {
          toValue: 1,
          duration,
          easing: Easing.linear,
          isInteraction: false,
          useNativeDriver: PLANET_USE_NATIVE_DRIVER,
        }),
      ),
    );
    loops.forEach((loop) => loop.start());
    return () => loops.forEach((loop) => loop.stop());
  }, [owned, profile, miniature, reducedMotion]);

  const modifier = planetStateMotion(playing ? 'Speaking' : state, hasError);
  useEffect(() => {
    const targets: [Animated.Value, number][] = [
      [owned.energy, modifier.energy],
      [owned.expansion, reducedMotion ? 1 : modifier.expansion],
      [owned.flowBlend, modifier.flowBlend],
      [owned.opacity, modifier.opacity],
    ];
    const transition = Animated.parallel(
      targets.map(([value, toValue]) =>
        Animated.timing(value, {
          toValue,
          duration: reducedMotion ? 0 : modifier.energy > 0 ? 600 : 950,
          easing: Easing.inOut(Easing.cubic),
          isInteraction: false,
          useNativeDriver: PLANET_USE_NATIVE_DRIVER,
        }),
      ),
    );
    transition.start();
    return () => transition.stop();
  }, [
    owned,
    reducedMotion,
    modifier.energy,
    modifier.expansion,
    modifier.flowBlend,
    modifier.opacity,
  ]);
  return animation;
}
