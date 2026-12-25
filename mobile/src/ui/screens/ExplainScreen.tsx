/** The explanation, rehydrated on the phone, with every date's origin marked. */
import { ActivityIndicator, Linking, ScrollView, StyleSheet, Text, View } from 'react-native';
import { daysUntil } from '../../../../src/core/deadlines.ts';
import { isRtlLanguage, languageLabel, OUTPUT_LANGUAGES } from '../../../../src/core/explanation.ts';
import type { HelpService } from '../../../../src/core/help.ts';
import { letterSafety } from '../../../../src/core/safety.ts';
import { sendBlocker, type ExplanationState } from '../../engine/session';
import { Badge, Button, Card, Chip, Muted, Notice } from '../components/basics';
import { daysLabel, formatDate, GROUNDING_BADGE, URGENCY_BADGE } from '../labels';
import { useSession } from '../session-context';
import { colors, font, space } from '../theme';

export function ExplainScreen(props: { language: string; onLanguage: (code: string) => void }) {
  const { session, snapshot } = useSession();
  const state: ExplanationState | undefined = snapshot.explanations[props.language];
  const requested = OUTPUT_LANGUAGES.filter((l) => snapshot.explanations[l.code] !== undefined);
  const blocker = sendBlocker(snapshot);

  return (
    <ScrollView contentContainerStyle={styles.content}>
      {requested.length > 1 ? (
        <View style={styles.chips}>
          {requested.map((l) => (
            <Chip key={l.code} label={l.label} selected={l.code === props.language} onPress={() => props.onLanguage(l.code)} />
          ))}
        </View>
      ) : null}

      {!state ? (
        <Card title={`Explain in ${languageLabel(props.language)}`}>
          <Muted>Nothing has been sent yet for this language.</Muted>
          <Button label="Explain the letter" onPress={() => void session.explain(props.language)} disabled={blocker !== null} />
          {blocker ? <Muted>{blocker}</Muted> : null}
        </Card>
      ) : null}

      {state?.status === 'loading' ? (
        <Card>
          <View style={styles.row}>
            <ActivityIndicator color={colors.brand} />
            <Text style={styles.body}>Explaining the redacted letter…</Text>
          </View>
          <Muted>Only the redacted text was sent. Names and numbers are put back on this phone.</Muted>
        </Card>
      ) : null}

      {state?.status === 'failed' ? (
        <Card>
          <Notice tone="danger" text={state.message} />
          <Button label="Try again" onPress={() => void session.explain(props.language)} disabled={blocker !== null} />
        </Card>
      ) : null}

      {state?.status === 'done' ? <Explanation state={state} rtl={isRtlLanguage(props.language)} services={letterSafety(snapshot.text).services} /> : null}
    </ScrollView>
  );
}

function Explanation({
  state,
  rtl,
  services,
}: {
  state: Extract<ExplanationState, { status: 'done' }>;
  rtl: boolean;
  services: readonly HelpService[];
}) {
  const e = state.explanation;
  // Right-to-left languages (Arabic, Farsi, Dari, Pashto, Urdu, Sorani) read from the right.
  const dir = rtl ? styles.rtl : null;
  return (
    <>
      <Card title={e.documentType || 'Letter'}>
        <View style={styles.row}>
          <Badge {...URGENCY_BADGE[e.urgency]} />
          {state.route === 'on-device' ? <Badge label="AI-generated on this phone" tone="device" /> : <Badge label="AI-generated" tone="cloud" />}
          {e.sender ? <Text style={styles.meta}>{e.sender}</Text> : null}
        </View>
        <Text style={[styles.summary, dir]}>{e.summary}</Text>
      </Card>

      {state.deadlines.length > 0 ? (
        <Card title="Dates">
          {state.deadlines.map((d, i) => (
            <View key={`${d.date}-${i}`} style={styles.block}>
              <Text style={styles.date}>
                {formatDate(d.date)} · {daysLabel(daysUntil(d.date))}
              </Text>
              <Badge {...GROUNDING_BADGE[d.grounding]} />
              <Text style={[styles.body, dir]}>{d.description}</Text>
              {d.consequence ? <Muted>If missed: {d.consequence}</Muted> : null}
            </View>
          ))}
        </Card>
      ) : null}

      {e.actions.length > 0 ? (
        <Card title="What to do">
          {e.actions.map((a, i) => (
            <View key={i} style={styles.block}>
              <Text style={[styles.strong, dir]}>
                {i + 1}. {a.title}
              </Text>
              {a.detail ? <Text style={[styles.body, dir]}>{a.detail}</Text> : null}
              {a.dueDate ? <Muted>By {formatDate(a.dueDate)}</Muted> : null}
            </View>
          ))}
        </Card>
      ) : null}

      {e.amounts.length > 0 ? (
        <Card title="Amounts">
          {e.amounts.map((a, i) => (
            <Text key={i} style={styles.body}>
              <Text style={styles.strong}>{a.amount}</Text> {a.purpose}
            </Text>
          ))}
        </Card>
      ) : null}

      {e.glossary.length > 0 ? (
        <Card title="Words in the letter">
          {e.glossary.map((g, i) => (
            <Text key={i} style={[styles.body, dir]}>
              <Text style={styles.strong}>{g.term}</Text>: {g.explanation}
            </Text>
          ))}
        </Card>
      ) : null}

      {e.caveats.length > 0 ? (
        <Card title="Please check">
          {e.caveats.map((c, i) => (
            <Text key={i} style={[styles.body, dir]}>
              • {c}
            </Text>
          ))}
        </Card>
      ) : null}

      {services.length > 0 ? (
        <Card title="Get free help">
          {services.map((s) => (
            <View key={s.id} style={styles.block}>
              <Text accessibilityRole="link" style={styles.link} onPress={() => void Linking.openURL(s.url)}>
                {s.name}
              </Text>
              <Text style={styles.body}>{s.helpsWith}</Text>
              <Muted>{s.cost}</Muted>
            </View>
          ))}
          <Muted>Links open the service's own website. Nothing from the letter is sent to them.</Muted>
        </Card>
      ) : null}

      <Muted>AI-generated explanation: general information, not legal advice. Dates marked “check it” were not found in the letter. {state.note}</Muted>
    </>
  );
}

const styles = StyleSheet.create({
  content: { padding: space.lg, gap: space.lg, paddingBottom: space.xl * 2 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, flexWrap: 'wrap' },
  body: { fontSize: font.body, color: colors.text, lineHeight: 22 },
  strong: { fontSize: font.body, color: colors.text, fontWeight: '700' },
  meta: { fontSize: font.small, color: colors.muted },
  summary: { fontSize: font.large, color: colors.text, lineHeight: 25 },
  block: { gap: space.xs, paddingVertical: space.sm, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  date: { fontSize: font.large, fontWeight: '700', color: colors.text },
  link: { fontSize: font.body, color: colors.brand, fontWeight: '700', textDecorationLine: 'underline' },
  rtl: { writingDirection: 'rtl', textAlign: 'right' },
});
