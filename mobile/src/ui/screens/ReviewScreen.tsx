/**
 * The counsellor's check before anything leaves the phone: what was removed,
 * what will be sent, and the client's consent.
 */
import { useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { daysUntil } from '../../../../src/core/deadlines.ts';
import { HIGH_RISK_KINDS } from '../../../../src/core/detectors.ts';
import { isLessCommonLanguage, OUTPUT_LANGUAGES } from '../../../../src/core/explanation.ts';
import { letterSafety } from '../../../../src/core/safety.ts';
import { VERIFY_ADVICE } from '../../../../src/core/scam.ts';
import { highlightSegments, keptSpans } from '../../engine/highlight';
import { deviceBlocker, ON_DEVICE_LANGUAGE, sendBlocker } from '../../engine/session';
import { Badge, Button, Card, Checkbox, Chip, Muted, Notice } from '../components/basics';
import { daysLabel, formatDate, KIND_LABEL, SOURCE_LABEL, URGENCY_BADGE } from '../labels';
import { useSession } from '../session-context';
import { colors, font, radius, space } from '../theme';

export function ReviewScreen(props: { language: string; onLanguage: (code: string) => void; onExplained: () => void }) {
  const { session, snapshot } = useSession();
  const [term, setTerm] = useState('');
  const [showPayload, setShowPayload] = useState(false);
  const [allLanguages, setAllLanguages] = useState(false);
  const { text, redaction, triage } = snapshot;
  const applied = useMemo(() => redaction?.applied ?? [], [redaction]);
  const segments = useMemo(() => highlightSegments(text, applied), [text, applied]);
  const kept = useMemo(() => keptSpans(text, snapshot.keep), [text, snapshot.keep]);
  const blocker = sendBlocker(snapshot);
  const signals = useMemo(() => letterSafety(text).signals, [text]);
  const warnings = signals.filter((s) => s.severity === 'warning');
  // The first twelve languages fit on one screen; the rest open on request,
  // and the chosen language always stays visible.
  const FIRST = 12;
  const chosenIndex = OUTPUT_LANGUAGES.findIndex((l) => l.code === props.language);
  const languages = allLanguages || chosenIndex >= FIRST ? OUTPUT_LANGUAGES : OUTPUT_LANGUAGES.slice(0, FIRST);

  function addTerm() {
    session.addCustomTerm(term);
    setTerm('');
  }

  function explain() {
    void session.explain(props.language);
    props.onExplained();
  }

  function explainOnPhone() {
    void session.explainOnDevice();
    props.onLanguage(ON_DEVICE_LANGUAGE);
    props.onExplained();
  }

  return (
    <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      {triage ? (
        <Card title={triage.label}>
          <View style={styles.row}>
            <Badge {...URGENCY_BADGE[triage.urgency]} />
            {triage.nextDeadline ? (
              <Text style={styles.body}>
                Next date in the letter: {formatDate(triage.nextDeadline)} ({daysLabel(daysUntil(triage.nextDeadline))})
              </Text>
            ) : null}
          </View>
          <Muted>A first look from rules on this phone. The explanation below checks it in detail.</Muted>
        </Card>
      ) : null}

      {signals.length > 0 ? (
        <Card title={warnings.length > 0 ? `Warning signs of a scam (${warnings.length})` : 'Before paying'}>
          {signals.map((s) => (
            <View key={s.id} style={styles.signal}>
              <Text style={[styles.signalTitle, s.severity === 'warning' && styles.signalWarning]}>{s.title}</Text>
              <Text style={styles.body}>{s.detail}</Text>
              <Muted>In the letter: {s.evidence}</Muted>
            </View>
          ))}
          {warnings.length > 0 ? <Muted>{VERIFY_ADVICE}</Muted> : null}
        </Card>
      ) : null}

      <NameCheckStatus />

      <Card title={`Removed on this phone (${applied.length})`}>
        <Muted>Tap “Keep” only for items the explanation needs, e.g. the name of an authority. Bank, ID and contact data are always removed.</Muted>
        {applied.map((d) => {
          const locked = HIGH_RISK_KINDS.has(d.kind);
          return (
            <View key={`${d.start}:${d.end}`} style={styles.item}>
              <View style={styles.itemText}>
                <Text style={styles.itemValue}>{d.text}</Text>
                <Text style={styles.itemMeta}>
                  {d.placeholder} · {KIND_LABEL[d.kind]} · {SOURCE_LABEL[d.source]}
                </Text>
              </View>
              {locked ? (
                <Badge label="Always removed" tone="device" />
              ) : (
                <Pressable accessibilityRole="button" onPress={() => session.toggleKeep(d)} style={styles.keep}>
                  <Text style={styles.keepText}>Keep</Text>
                </Pressable>
              )}
            </View>
          );
        })}
        {kept.length > 0 ? (
          <View style={styles.kept}>
            <Text style={styles.subTitle}>Kept, will be sent as written</Text>
            {kept.map((k) => (
              <View key={k.key} style={styles.item}>
                <Text style={[styles.itemValue, styles.itemText]}>{k.text}</Text>
                <Pressable accessibilityRole="button" onPress={() => session.unkeep(k.key)} style={styles.keep}>
                  <Text style={styles.keepText}>Remove</Text>
                </Pressable>
              </View>
            ))}
          </View>
        ) : null}
        <View style={styles.addRow}>
          <TextInput
            accessibilityLabel="Something else to remove"
            value={term}
            onChangeText={setTerm}
            onSubmitEditing={addTerm}
            placeholder="Something else to remove"
            placeholderTextColor={colors.muted}
            style={styles.addInput}
            autoCorrect={false}
            autoComplete="off"
            importantForAutofill="no"
          />
          <Button label="Remove" variant="secondary" onPress={addTerm} disabled={term.trim().length < 2} />
        </View>
        {snapshot.customTerms.length > 0 ? (
          <View style={styles.chips}>
            {snapshot.customTerms.map((t) => (
              <Chip key={t} label={`${t}  ✕`} onPress={() => session.removeCustomTerm(t)} />
            ))}
          </View>
        ) : null}
      </Card>

      <Card title="The letter">
        <Muted>Highlighted parts are replaced before sending. Check that nothing personal is left.</Muted>
        <Text selectable={false} style={styles.letter}>
          {segments.map((s, i) =>
            s.placeholder ? (
              <Text key={i} style={styles.marked}>
                {s.text}
              </Text>
            ) : (
              s.text
            ),
          )}
        </Text>
        <Button
          label={showPayload ? 'Hide what will be sent' : 'Show exactly what will be sent'}
          variant="ghost"
          onPress={() => setShowPayload(!showPayload)}
        />
        {showPayload && redaction ? <Text style={styles.payload}>{redaction.redactedText}</Text> : null}
      </Card>

      <Card title="Explain">
        <Text style={styles.subTitle}>Client's language</Text>
        <View style={styles.chips}>
          {languages.map((l) => (
            <Chip key={l.code} label={l.label} selected={props.language === l.code} onPress={() => props.onLanguage(l.code)} />
          ))}
          {languages.length < OUTPUT_LANGUAGES.length ? (
            <Chip label={`More languages (${OUTPUT_LANGUAGES.length - languages.length})`} onPress={() => setAllLanguages(true)} />
          ) : null}
        </View>
        {isLessCommonLanguage(props.language) ? (
          <Muted>AI translations in this language can be less reliable. Check dates and amounts with the original letter.</Muted>
        ) : null}
        <Checkbox
          checked={snapshot.consent}
          onChange={(c) => session.setConsent(c)}
          label="The client agrees that the redacted text above is sent to Google's Gemini model (Firebase AI Logic) to write the explanation."
        />
        {snapshot.residual.length > 0 ? (
          <Notice tone="danger" text={`Blocked: ${snapshot.residual.length} high-risk item(s) would leave the phone. Add them above.`} />
        ) : null}
        <Button label="Explain the letter" onPress={explain} disabled={blocker !== null} />
        {blocker ? <Muted>{blocker}</Muted> : null}
        {snapshot.onDeviceAi ? (
          <>
            <Button label="Explain on this phone (English, offline)" variant="secondary" onPress={explainOnPhone} disabled={deviceBlocker(snapshot) !== null} />
            <Muted>Gemini Nano on this phone writes a shorter explanation in English. Nothing is sent, so no consent is needed.</Muted>
          </>
        ) : null}
      </Card>
    </ScrollView>
  );
}

function NameCheckStatus() {
  const { session, snapshot } = useSession();
  const { nameCheck, nameCheckNote } = snapshot;
  if (nameCheck === 'idle') return null;
  if (nameCheck === 'running') {
    return (
      <Card>
        <View style={styles.row}>
          <ActivityIndicator color={colors.brand} />
          <Text style={styles.body}>{nameCheckNote}</Text>
        </View>
      </Card>
    );
  }
  if (nameCheck === 'failed') {
    return (
      <Card>
        <Notice tone="warn" text={nameCheckNote} />
        <Button label="Try the on-device check again" variant="secondary" onPress={() => void session.retryNameCheck()} />
      </Card>
    );
  }
  return <Notice tone={nameCheck === 'done' ? 'ok' : 'neutral'} text={nameCheckNote} />;
}

const styles = StyleSheet.create({
  content: { padding: space.lg, gap: space.lg, paddingBottom: space.xl * 2 },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, flexWrap: 'wrap' },
  body: { fontSize: font.body, color: colors.text, flexShrink: 1 },
  subTitle: { fontSize: font.body, fontWeight: '700', color: colors.text, marginTop: space.sm },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingVertical: space.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  itemText: { flex: 1 },
  itemValue: { fontSize: font.body, color: colors.text, fontWeight: '600' },
  itemMeta: { fontSize: 12, color: colors.muted, marginTop: 2 },
  keep: { paddingHorizontal: space.md, paddingVertical: space.sm, borderRadius: radius.sm, borderWidth: 1, borderColor: colors.border },
  keepText: { fontSize: font.small, color: colors.brand, fontWeight: '600' },
  kept: { marginTop: space.sm },
  addRow: { flexDirection: 'row', gap: space.sm, alignItems: 'center', marginTop: space.sm },
  addInput: {
    flex: 1,
    minHeight: 48,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    paddingHorizontal: space.md,
    fontSize: font.body,
    color: colors.text,
  },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  signal: { gap: space.xs, paddingVertical: space.sm, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  signalTitle: { fontSize: font.body, fontWeight: '700', color: colors.text },
  signalWarning: { color: colors.danger },
  letter: { fontSize: font.body, lineHeight: 22, color: colors.text },
  marked: { backgroundColor: colors.redaction, color: colors.text },
  payload: {
    fontFamily: font.mono,
    fontSize: 12,
    lineHeight: 18,
    color: colors.text,
    backgroundColor: colors.background,
    padding: space.md,
    borderRadius: radius.md,
  },
});
