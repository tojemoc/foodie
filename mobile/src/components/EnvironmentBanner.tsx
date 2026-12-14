import { StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors } from '../theme/colors';

export function EnvironmentBanner() {
  const insets = useSafeAreaInsets();
  if (process.env.EXPO_PUBLIC_APP_ENV !== 'staging') return null;

  const label = process.env.EXPO_PUBLIC_APP_VERSION_LABEL;
  return (
    <View style={[styles.banner, { paddingTop: insets.top + 5 }]}>
      <Text style={styles.text}>STAGING{label ? ` ${label}` : ''} · test environment</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  banner: {
    backgroundColor: colors.warning,
    paddingBottom: 5,
    paddingHorizontal: 12,
  },
  text: {
    color: '#172014',
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 0.3,
    textAlign: 'center',
  },
});
