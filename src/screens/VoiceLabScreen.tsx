import { useEffect, useRef, useState } from 'react';
import {
  Animated,
  AppState,
  BackHandler,
  Easing,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import Svg, { Path } from 'react-native-svg';

import {
  VOICE_PERSONAS,
  getVoicePersona,
  type VoicePersonaId,
} from '../voicePersonas';
import { VOICE_PREVIEWS } from '../voicePreviewAssets';
import {
  createVoicePreviewPlayback,
  type PreviewState,
} from '../voicePreviewPlayback';
import { createVoicePreviewPlayer } from '../createVoicePreviewPlayer';
import { VoicePlanet } from '../components/VoicePlanet';
import { JarvisBackground } from '../components/JarvisBackground';
import { useReducedMotion } from '../useReducedMotion';
import { PLANET_USE_NATIVE_DRIVER } from '../usePlanetAnimation';

type Props = {
  activeId: VoicePersonaId;
  storageError: string;
  onSave: (id: VoicePersonaId) => Promise<void>;
  onBack: () => void;
};

function Icon({
  kind,
  color = '#E5F4FF',
}: {
  kind: 'back' | 'play' | 'stop' | 'arrow' | 'check';
  color?: string;
}) {
  const paths = {
    back: 'M15 5 L8 12 L15 19',
    arrow: 'M4 12 H20 M14 6 L20 12 L14 18',
    play: 'M8 5 L19 12 L8 19 Z',
    stop: 'M6 6 H18 V18 H6 Z',
    check: 'M5 12 L10 17 L20 6',
  };
  return (
    <Svg width={24} height={24} viewBox="0 0 24 24">
      <Path
        d={paths[kind]}
        stroke={color}
        strokeWidth={1.7}
        strokeLinecap="round"
        strokeLinejoin="round"
        fill={kind === 'play' || kind === 'stop' ? color : 'none'}
      />
    </Svg>
  );
}

export function VoiceLabScreen({
  activeId,
  storageError,
  onSave,
  onBack,
}: Props) {
  const { width, height } = useWindowDimensions();
  const [selectedId, setSelectedId] = useState(activeId);
  const [displayedId, setDisplayedId] = useState(activeId);
  const [isSwitching, setIsSwitching] = useState(true);
  const [previewState, setPreviewState] = useState<PreviewState>('idle');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const reducedMotion = useReducedMotion();
  const entrance = useRef(new Animated.Value(0)).current;
  const thumbnailClock = useRef(new Animated.Value(0)).current;
  const thumbnailShineClock = useRef(new Animated.Value(0)).current;
  const preview = useRef<ReturnType<typeof createVoicePreviewPlayback> | null>(
    null,
  );
  if (!preview.current)
    preview.current = createVoicePreviewPlayback(
      createVoicePreviewPlayer,
      setPreviewState,
    );
  const persona = getVoicePersona(selectedId);
  const displayedPersona = getVoicePersona(displayedId);
  const playing = previewState === 'playing';
  const busyPreview = playing || previewState === 'loading';
  const compact = height < 900;
  const heroSize = Math.min(width - 16, compact ? 382 : 424);

  useEffect(() => {
    const appSubscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') preview.current?.stop();
    });
    const onVisibility = () => {
      if (document.hidden) preview.current?.stop();
    };
    if (Platform.OS === 'web')
      document.addEventListener('visibilitychange', onVisibility);
    return () => {
      preview.current?.dispose();
      appSubscription.remove();
      if (Platform.OS === 'web')
        document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  useEffect(() => {
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!saving) {
        preview.current?.stop();
        onBack();
      }
      return true;
    });
    return () => back.remove();
  }, [onBack, saving]);

  useEffect(() => {
    if (reducedMotion) {
      setDisplayedId(selectedId);
      entrance.setValue(1);
      setIsSwitching(false);
      return;
    }
    let incoming: Animated.CompositeAnimation | undefined;
    // Keep the old identity mounted through contraction. Swap at zero opacity,
    // then form the new body. Rapid selections cancel the previous transition.
    const outgoing = Animated.timing(entrance, {
      toValue: 0,
      duration: 170,
      easing: Easing.in(Easing.cubic),
      useNativeDriver: PLANET_USE_NATIVE_DRIVER,
    });
    outgoing.start(({ finished }) => {
      if (!finished) return;
      setDisplayedId(selectedId);
      incoming = Animated.timing(entrance, {
        toValue: 1,
        duration: 350,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: PLANET_USE_NATIVE_DRIVER,
      });
      incoming.start(({ finished: formed }) => {
        if (formed) setIsSwitching(false);
      });
    });
    return () => {
      outgoing.stop();
      incoming?.stop();
    };
  }, [selectedId, reducedMotion, entrance]);

  useEffect(() => {
    if (reducedMotion) {
      thumbnailClock.setValue(0);
      thumbnailShineClock.setValue(0);
      return;
    }
    // One shared breath animates all five miniature identities.
    const loop = Animated.loop(
      Animated.timing(thumbnailClock, {
        toValue: 1,
        duration: 6200,
        easing: Easing.linear,
        isInteraction: false,
        useNativeDriver: PLANET_USE_NATIVE_DRIVER,
      }),
    );
    loop.start();
    const shine = Animated.loop(
      Animated.timing(thumbnailShineClock, {
        toValue: 1,
        duration: 12000,
        easing: Easing.linear,
        isInteraction: false,
        useNativeDriver: PLANET_USE_NATIVE_DRIVER,
      }),
    );
    shine.start();
    return () => {
      loop.stop();
      shine.stop();
    };
  }, [thumbnailClock, thumbnailShineClock, reducedMotion]);

  function select(id: VoicePersonaId) {
    if (saving || selectedId === id) return;
    preview.current?.stop();
    setSaveError('');
    setIsSwitching(!reducedMotion);
    setSelectedId(id);
    // Explicit play remains reliable across browser autoplay policies. Merely
    // browsing personas never changes the saved preference or starts audio.
  }

  async function save() {
    if (saving || isSwitching) return;
    setSaving(true);
    setSaveError('');
    preview.current?.stop();
    try {
      await onSave(selectedId);
      onBack();
    } catch {
      setSaveError('Could not save this voice. Please try again.');
      setSaving(false);
    }
  }

  return (
    <JarvisBackground>
      <ScrollView
        contentContainerStyle={[styles.scroll, { minHeight: height }]}
        showsVerticalScrollIndicator={false}
      >
        <View
          style={[styles.page, { paddingTop: Platform.OS === 'web' ? 28 : 58 }]}
        >
          <View style={styles.header}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Back to Jarvis"
              disabled={saving}
              onPress={() => {
                preview.current?.stop();
                onBack();
              }}
              style={({ pressed }) => [styles.back, pressed && styles.pressed]}
            >
              <Icon kind="back" />
            </Pressable>
            <View style={styles.titles}>
              <Text accessibilityRole="header" style={styles.title}>
                Voice Lab
              </Text>
              <Text style={styles.subtitle}>Choose how Jarvis sounds.</Text>
            </View>
            <View style={styles.headerBalance} />
          </View>

          <Animated.View
            style={[
              styles.identity,
              {
                marginTop: compact ? 18 : 28,
                opacity: entrance,
                transform: [
                  {
                    scale: entrance.interpolate({
                      inputRange: [0, 1],
                      outputRange: [0.92, 1],
                    }),
                  },
                ],
              },
            ]}
          >
            <VoicePlanet
              key={displayedId}
              persona={displayedPersona}
              size={heroSize}
              playing={playing && !isSwitching}
              reducedMotion={reducedMotion}
            />
            <Text accessibilityRole="header" style={styles.name}>
              {displayedPersona.displayName}
            </Text>
            <Text style={styles.description}>
              {displayedPersona.description}
            </Text>
          </Animated.View>

          <View
            style={[
              styles.previewArea,
              compact && { marginTop: 20, marginBottom: 20 },
            ]}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={
                busyPreview ? 'Stop voice preview' : 'Preview voice'
              }
              accessibilityState={{
                busy: previewState === 'loading',
                disabled: saving || isSwitching,
              }}
              disabled={saving || isSwitching}
              onPress={() =>
                busyPreview
                  ? preview.current?.stop()
                  : preview.current?.play(VOICE_PREVIEWS[selectedId].source)
              }
              style={({ pressed }) => [
                styles.previewButton,
                {
                  borderColor: busyPreview ? `${persona.color}60` : '#1C2836',
                },
                pressed && styles.pressed,
              ]}
            >
              <Icon
                kind={busyPreview ? 'stop' : 'play'}
                color={persona.highlight}
              />
              <Text style={styles.previewText}>
                {previewState === 'loading'
                  ? 'Loading preview…'
                  : playing
                    ? 'Stop Preview'
                    : 'Preview Voice'}
              </Text>
            </Pressable>
            {previewState === 'error' && (
              <Text
                style={[styles.previewNote, styles.error]}
                accessibilityRole="alert"
              >
                Preview unavailable. Tap to try again.
              </Text>
            )}
          </View>

          <View
            style={styles.choices}
            accessibilityRole="radiogroup"
            accessibilityLabel="Voice personas"
          >
            {VOICE_PERSONAS.map((voice) => {
              const selected = voice.id === selectedId;
              const active = voice.id === activeId;
              return (
                <Pressable
                  key={voice.id}
                  accessibilityRole="radio"
                  accessibilityLabel={`${voice.displayName}${active ? ', active voice' : ''}`}
                  aria-checked={selected}
                  accessibilityState={{ checked: selected, disabled: saving }}
                  disabled={saving}
                  onPress={() => select(voice.id)}
                  style={({ pressed }) => [
                    styles.card,
                    selected && {
                      opacity: 1,
                    },
                    pressed && styles.pressed,
                  ]}
                >
                  <View style={styles.cardPlanet}>
                    <VoicePlanet
                      persona={voice}
                      size={Math.min(90, (width - 28) / 5)}
                      miniature
                      reducedMotion={reducedMotion}
                      thumbnailClock={thumbnailClock}
                      thumbnailShineClock={thumbnailShineClock}
                    />
                  </View>
                  <Text
                    style={[styles.cardName, selected && { color: '#F1FAFF' }]}
                  >
                    {voice.displayName}
                  </Text>
                  <View
                    style={[
                      styles.selectionMark,
                      {
                        backgroundColor: selected
                          ? `${voice.color}99`
                          : 'transparent',
                      },
                    ]}
                  />
                </Pressable>
              );
            })}
          </View>

          <View style={[styles.footer, { marginTop: compact ? 30 : 38 }]}>
            {saveError || storageError ? (
              <Text accessibilityRole="alert" style={styles.error}>
                {saveError || storageError}
              </Text>
            ) : null}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Use this voice"
              disabled={saving || isSwitching}
              accessibilityState={{
                disabled: saving || isSwitching,
                busy: saving,
              }}
              onPress={() => void save()}
              style={({ pressed }) => [
                styles.save,
                pressed && styles.pressed,
                saving && { opacity: 0.6 },
              ]}
            >
              <LinearGradient
                colors={['#BED9E8', '#8EB6CE']}
                start={{ x: 0, y: 0 }}
                end={{ x: 0.8, y: 1 }}
                style={styles.saveFill}
              >
                <Text style={styles.saveText}>
                  {saving ? 'Saving…' : 'Use This Voice'}
                </Text>
                <Icon kind="arrow" color="#031522" />
              </LinearGradient>
            </Pressable>
          </View>
        </View>
      </ScrollView>
    </JarvisBackground>
  );
}

const styles = StyleSheet.create({
  scroll: { alignItems: 'center', flexGrow: 1 },
  page: {
    width: '100%',
    maxWidth: 480,
    paddingHorizontal: 24,
    paddingBottom: 30,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  back: {
    width: 43,
    height: 43,
    borderRadius: 24,
    backgroundColor: 'transparent',
    alignItems: 'center',
    justifyContent: 'center',
  },
  titles: { alignItems: 'center' },
  headerBalance: { width: 43 },
  title: {
    color: '#F3F5F8',
    fontSize: 23,
    fontWeight: '500',
    letterSpacing: -0.3,
  },
  subtitle: {
    color: '#83909F',
    fontSize: 13,
    marginTop: 8,
    letterSpacing: 0.25,
  },
  identity: { alignItems: 'center' },
  name: {
    fontSize: 42,
    letterSpacing: -0.7,
    color: '#F3F5F8',
    fontWeight: '400',
    marginTop: -8,
  },
  description: {
    fontSize: 12,
    letterSpacing: 0.5,
    color: '#9AA6B5',
    textAlign: 'center',
    marginTop: 10,
  },
  previewArea: { alignItems: 'center', marginTop: 27, marginBottom: 25 },
  previewButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 11,
    height: 46,
    minWidth: 186,
    paddingHorizontal: 20,
    borderRadius: 25,
    borderWidth: 1,
    backgroundColor: '#060B12',
  },
  previewText: { color: '#C6D0DD', fontSize: 14, fontWeight: '400' },
  previewNote: {
    color: '#637080',
    fontSize: 10,
    textAlign: 'center',
    marginTop: 12,
    minHeight: 14,
  },
  choices: { flexDirection: 'row', gap: 5, width: '100%' },
  card: {
    flex: 1,
    alignItems: 'center',
    borderRadius: 8,
    opacity: 0.55,
    paddingBottom: 4,
  },
  cardPlanet: {
    alignItems: 'center',
    justifyContent: 'center',
    height: 70,
    width: '100%',
  },
  cardName: {
    color: '#B3BECE',
    fontSize: 12,
    fontWeight: '400',
    marginTop: -2,
  },
  selectionMark: { width: 16, height: 1, marginTop: 10, borderRadius: 1 },
  footer: { alignItems: 'center', gap: 12 },
  save: {
    width: '88%',
    maxWidth: 356,
    borderRadius: 32,
  },
  saveFill: {
    minHeight: 52,
    borderRadius: 32,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 19,
    paddingHorizontal: 24,
  },
  saveText: { color: '#0A1724', fontSize: 16, fontWeight: '500' },
  pressed: { opacity: 0.72, transform: [{ scale: 0.98 }] },
  error: {
    color: '#F5B9AB',
    fontSize: 12,
    textAlign: 'center',
    lineHeight: 18,
  },
});
