/** Start of a session: get the letter in, and manage the on-device name model. */
import { useState } from 'react';
import { ActivityIndicator, Alert, ScrollView, Share, StyleSheet, Text, TextInput, View } from 'react-native';
import { SAMPLE_LETTERS } from '../../../../src/samples/letters.ts';
import { config } from '../../config';
import { choosePhoto, deletePhoto, takePhoto, type PhotoResult } from '../../platform/photo';
import { useNano } from '../../platform/nano';
import { usePrivacyModel } from '../../platform/privacy-model';
import { installationDebugToken } from '../../platform/settings';
import { Button, Card, Muted, Notice } from '../components/basics';
import { useSession } from '../session-context';
import { colors, font, radius, space } from '../theme';

export function StartScreen() {
  const { session, snapshot, whileExternal } = useSession();
  const [typing, setTyping] = useState(false);
  const [draft, setDraft] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const reading = snapshot.phase === 'reading';

  async function fromCamera(pick: () => Promise<PhotoResult>) {
    setProblem(null);
    session.clearError();
    let result: PhotoResult;
    try {
      result = await whileExternal(pick);
    } catch (error) {
      setProblem(`The camera could not be opened: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    if (result.kind === 'denied') {
      setProblem('Camera access was denied. Allow it in the phone settings, choose a photo, or type the text.');
      return;
    }
    if (result.kind === 'cancelled') return;
    try {
      await session.loadPhoto(result.uri);
    } finally {
      deletePhoto(result.uri);
    }
  }

  async function fromText() {
    setProblem(null);
    await session.loadTypedText(draft);
    if (session.getSnapshot().phase === 'ready') setDraft('');
  }

  return (
    <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <Text accessibilityRole="header" style={styles.title}>
        New session
      </Text>
      <Text style={styles.lead}>
        Photograph your client's letter. Names, addresses, account and ID numbers are removed on this phone before
        anything is sent. Leaving the app ends the session and clears everything.
      </Text>

      {reading ? (
        <Card>
          <View style={styles.row}>
            <ActivityIndicator color={colors.brand} />
            <Text style={styles.body}>Reading the letter on this phone…</Text>
          </View>
        </Card>
      ) : (
        <View style={styles.actions}>
          <Button label="Photograph letter" onPress={() => void fromCamera(takePhoto)} />
          <Button label="Choose a photo" variant="secondary" onPress={() => void fromCamera(choosePhoto)} />
          <Button label={typing ? 'Hide text field' : 'Type or paste the text'} variant="ghost" onPress={() => setTyping(!typing)} />
        </View>
      )}

      {problem ? <Notice text={problem} tone="danger" /> : null}
      {snapshot.error ? <Notice text={snapshot.error} tone="danger" /> : null}

      {typing && !reading ? (
        <Card title="Letter text">
          <TextInput
            accessibilityLabel="Letter text"
            multiline
            value={draft}
            onChangeText={setDraft}
            placeholder="Paste or type the letter here"
            placeholderTextColor={colors.muted}
            style={styles.input}
            textAlignVertical="top"
            autoCorrect={false}
            autoComplete="off"
            importantForAutofill="no"
          />
          <Button label="Use this text" onPress={() => void fromText()} disabled={draft.trim().length === 0} />
        </Card>
      ) : null}

      {!reading ? (
        <Card title="Practice with a sample letter">
          <Muted>Fictional letters for training and demos. Nothing personal in them is real.</Muted>
          {SAMPLE_LETTERS.map((sample) => (
            <Button key={sample.id} label={sample.title} variant="secondary" onPress={() => void session.loadTypedText(sample.text)} />
          ))}
        </Card>
      ) : null}

      <PrivacyModelCard />
      <NanoCard />
      {config.appCheckMode === 'debug' ? <TestBuildCard /> : null}
    </ScrollView>
  );
}

function PrivacyModelCard() {
  const model = usePrivacyModel();
  return (
    <Card title="On-device name finder">
      <Muted>
        Rules find IBANs, ID numbers, addresses and most names. An optional AI model on this phone also finds names in
        running text. It is a one-time download of about 1 GB (use Wi-Fi) and then works offline.
      </Muted>
      {model.status === 'off' ? <Button label="Download the model" variant="secondary" onPress={model.enable} /> : null}
      {model.status === 'downloading' ? (
        <View style={styles.row}>
          <ActivityIndicator color={colors.brand} />
          <Text style={styles.body}>Downloading… {model.progress}%</Text>
        </View>
      ) : null}
      {model.status === 'loading' ? (
        <View style={styles.row}>
          <ActivityIndicator color={colors.brand} />
          <Text style={styles.body}>Loading the model…</Text>
        </View>
      ) : null}
      {model.status === 'ready' ? <Notice text="Ready. Every letter is also checked by the on-device model." tone="ok" /> : null}
      {model.status === 'error' ? (
        <>
          <Notice text={`The model could not be loaded: ${model.error ?? 'unknown error'}`} tone="danger" />
          <Button label="Turn off" variant="secondary" onPress={model.disable} />
        </>
      ) : null}
      {model.status === 'ready' || model.status === 'downloading' || model.status === 'loading' ? (
        <Button label="Turn off" variant="ghost" onPress={model.disable} />
      ) : null}
    </Card>
  );
}

/** Gemini Nano through Android AICore: shown only where the phone supports it. */
function NanoCard() {
  const nano = useNano();
  if (nano.status === 'unsupported') return null;
  return (
    <Card title="Gemini Nano on this phone">
      <Muted>
        Google's small AI model can run on some newer Android phones. BriefSafe then uses it for a second name check and to
        explain a letter in English without internet. Nothing is sent.
      </Muted>
      {nano.status === 'available' ? <Notice text="Ready: second name check and offline explanations in English." tone="ok" /> : null}
      {nano.status === 'downloadable' ? <Button label="Download Gemini Nano" variant="secondary" onPress={nano.download} /> : null}
      {nano.status === 'downloading' ? (
        <View style={styles.row}>
          <ActivityIndicator color={colors.brand} />
          <Text style={styles.body}>Android is downloading Gemini Nano. This can take a while; use Wi-Fi.</Text>
        </View>
      ) : null}
      {nano.status === 'unavailable' ? <Muted>Not available on this phone. Everything else works as usual.</Muted> : null}
      {nano.error ? <Notice text={`Download failed: ${nano.error}`} tone="danger" /> : null}
    </Card>
  );
}

/**
 * Test builds only: this installation's App Check debug token, which the
 * developer registers once in the Firebase console. Store builds use Play
 * Integrity / App Attest and never show this.
 */
function TestBuildCard() {
  const { whileExternal } = useSession();
  const [token] = useState(() => installationDebugToken());

  async function share() {
    try {
      await whileExternal(() => Share.share({ message: token }));
    } catch (error) {
      Alert.alert('Could not share', error instanceof Error ? error.message : String(error));
    }
  }

  return (
    <Card title="Test build: App Check">
      <Muted>
        Before the first explanation, register this phone once: Firebase console → App Check → Apps → your Android app
        → ⋮ → Manage debug tokens → Add debug token, and paste the token below. Keep it private.
      </Muted>
      <Text selectable style={styles.token}>
        {token}
      </Text>
      <Button label="Share token" variant="secondary" onPress={() => void share()} />
    </Card>
  );
}

const styles = StyleSheet.create({
  token: { fontFamily: font.mono, fontSize: 13, color: colors.text, backgroundColor: colors.background, padding: space.sm, borderRadius: radius.sm },
  content: { padding: space.lg, gap: space.lg, paddingBottom: space.xl * 2 },
  title: { fontSize: font.title, fontWeight: '700', color: colors.text },
  lead: { fontSize: font.body, color: colors.muted, lineHeight: 22 },
  actions: { gap: space.sm },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  body: { fontSize: font.body, color: colors.text },
  input: {
    minHeight: 180,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    padding: space.md,
    fontSize: font.body,
    color: colors.text,
    backgroundColor: colors.background,
  },
});
