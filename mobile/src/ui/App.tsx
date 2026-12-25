/**
 * BriefSafe Counsellor.
 *
 * Screens follow the session: Start until a letter is loaded, then three tabs
 * (Letter, Explanation, Privacy). Screenshots and screen recording are
 * blocked, and the app is hidden in the app switcher, because the screen
 * shows a client's personal data.
 */
import { StatusBar } from 'expo-status-bar';
import { usePreventScreenCapture } from 'expo-screen-capture';
import { useEffect, useState } from 'react';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { warmUpFirebase } from '../platform/firebase';
import { NanoProvider } from '../platform/nano';
import { PrivacyModelProvider } from '../platform/privacy-model';
import { ExplainScreen } from './screens/ExplainScreen';
import { ReceiptScreen } from './screens/ReceiptScreen';
import { ReviewScreen } from './screens/ReviewScreen';
import { StartScreen } from './screens/StartScreen';
import { SessionProvider, useSession } from './session-context';
import { colors, font, space } from './theme';

type Tab = 'letter' | 'explain' | 'privacy';

const TABS: readonly { id: Tab; label: string }[] = [
  { id: 'letter', label: 'Letter' },
  { id: 'explain', label: 'Explanation' },
  { id: 'privacy', label: 'Privacy' },
];

export default function App() {
  usePreventScreenCapture();
  useEffect(() => {
    warmUpFirebase();
  }, []);

  return (
    <SafeAreaProvider>
      <PrivacyModelProvider>
        <NanoProvider>
          <SessionProvider>
            <StatusBar style="light" />
            <Shell />
          </SessionProvider>
        </NanoProvider>
      </PrivacyModelProvider>
    </SafeAreaProvider>
  );
}

function Shell() {
  const { session, snapshot } = useSession();
  const [tab, setTab] = useState<Tab>('letter');
  const [language, setLanguage] = useState('en');
  const open = snapshot.phase === 'ready';

  // Every new session starts on the letter tab.
  useEffect(() => {
    if (!open) setTab('letter');
  }, [open]);

  function endSession() {
    Alert.alert('End this session?', 'The letter, the explanation and the privacy receipt are deleted from the phone.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'End session', style: 'destructive', onPress: () => session.wipe() },
    ]);
  }

  return (
    <SafeAreaView style={styles.root} edges={['top', 'bottom']}>
      <View style={styles.header}>
        <Text style={styles.brand}>BriefSafe</Text>
        <Text style={styles.mode}>Counsellor</Text>
        <View style={styles.spacer} />
        {open ? (
          <Pressable accessibilityRole="button" onPress={endSession} hitSlop={8}>
            <Text style={styles.end}>End session</Text>
          </Pressable>
        ) : null}
      </View>

      <View style={styles.body}>
        {!open ? <StartScreen /> : null}
        {open && tab === 'letter' ? (
          <ReviewScreen language={language} onLanguage={setLanguage} onExplained={() => setTab('explain')} />
        ) : null}
        {open && tab === 'explain' ? <ExplainScreen language={language} onLanguage={setLanguage} /> : null}
        {open && tab === 'privacy' ? <ReceiptScreen /> : null}
      </View>

      {open ? (
        <View style={styles.tabs} accessibilityRole="tablist">
          {TABS.map((t) => (
            <Pressable
              key={t.id}
              accessibilityRole="tab"
              accessibilityState={{ selected: tab === t.id }}
              onPress={() => setTab(t.id)}
              style={styles.tab}
            >
              <Text style={[styles.tabText, tab === t.id && styles.tabTextActive]}>{t.label}</Text>
              <View style={[styles.tabBar, tab === t.id && styles.tabBarActive]} />
            </Pressable>
          ))}
        </View>
      ) : null}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.brand },
  header: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: space.sm,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    backgroundColor: colors.brand,
  },
  brand: { color: '#fff', fontSize: font.large, fontWeight: '800' },
  mode: { color: colors.accent, fontSize: font.small, fontWeight: '700' },
  spacer: { flex: 1 },
  end: { color: '#fff', fontSize: font.small, fontWeight: '600', textDecorationLine: 'underline' },
  body: { flex: 1, backgroundColor: colors.background },
  tabs: { flexDirection: 'row', backgroundColor: colors.surface, borderTopWidth: 1, borderTopColor: colors.border },
  tab: { flex: 1, alignItems: 'center', paddingTop: space.md, minHeight: 52 },
  tabText: { fontSize: font.small, color: colors.muted, fontWeight: '600' },
  tabTextActive: { color: colors.brand },
  tabBar: { marginTop: space.sm, height: 3, width: '60%', borderRadius: 2, backgroundColor: 'transparent' },
  tabBarActive: { backgroundColor: colors.brand },
});
