import type { PropsWithChildren } from 'react';
import { StyleSheet } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { StatusBar } from 'expo-status-bar';
import type { SessionState } from '../sessionMachine';
import { AmbientParticles } from './AmbientParticles';

// Home and customization share the same restrained atmosphere. Planet color
// stays inside the planet, rather than recoloring the whole application.
export function JarvisBackground({
  children,
  state = 'Idle',
}: PropsWithChildren<{ state?: SessionState }>) {
  return (
    <LinearGradient
      colors={['#000000', '#010103', '#010308', '#02070d']}
      locations={[0, 0.46, 0.78, 1]}
      style={styles.background}
    >
      <StatusBar style="light" />
      <AmbientParticles state={state} />
      {children}
    </LinearGradient>
  );
}

const styles = StyleSheet.create({ background: { flex: 1 } });
