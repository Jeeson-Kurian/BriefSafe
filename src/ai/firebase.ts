/**
 * Firebase AI Logic setup and the two model handles BriefSafe uses.
 *
 * Routing is explicit on purpose. `PREFER_*` modes pick a source at runtime,
 * which is right for most apps but wrong for a privacy product: the raw letter
 * must never be able to fall back to the cloud. So:
 *
 *   - `onDevice`  -> InferenceMode.ONLY_ON_DEVICE. Sees raw text. Throws instead
 *                    of falling back when Gemini Nano is unavailable.
 *   - `cloud`     -> InferenceMode.ONLY_IN_CLOUD. Only ever receives text that
 *                    passed the redaction send gate.
 *
 * The offline path (no network) reuses `onDevice` on already-redacted text.
 */
import { initializeApp, type FirebaseApp } from 'firebase/app';
import { getToken, initializeAppCheck, ReCaptchaEnterpriseProvider, type AppCheck } from 'firebase/app-check';
import {
  getAI,
  getGenerativeModel,
  GoogleAIBackend,
  InferenceMode,
  Schema,
  type GenerativeModel,
} from 'firebase/ai';
import { config } from '../config.ts';
import { requireAppCheckToken } from '../core/cloud-guard.ts';
import { ENTITY_JSON_SCHEMA } from '../core/explanation.ts';

export interface Models {
  /** Raw-text model. Never leaves the device. */
  onDevice: GenerativeModel;
  /** Same on-device model, constrained to the entity JSON schema. */
  onDeviceEntities: GenerativeModel;
  /** Cloud model for redacted text only. */
  cloud: GenerativeModel;
  /** Cloud model for reply drafts (redacted text only). */
  cloudReply: GenerativeModel;
  cloudModelName: string;
}

let models: Models | null = null;
let app: FirebaseApp | null = null;
let appCheck: AppCheck | null = null;

export function isCloudConfigured(): boolean {
  return config.firebase !== null;
}

const explanationSchema = Schema.object({
  properties: {
    sender: Schema.string({ description: 'Sending authority or company, generic (e.g. "Tax office").' }),
    documentType: Schema.string({ description: 'Kind of letter, e.g. "Request for documents".' }),
    summary: Schema.string({ description: 'Three to five plain sentences: what this letter is and what it wants.' }),
    urgency: Schema.enumString({ enum: ['low', 'medium', 'high'] }),
    actions: Schema.array({
      items: Schema.object({
        properties: {
          title: Schema.string(),
          detail: Schema.string(),
          dueDate: Schema.string({ nullable: true, description: 'YYYY-MM-DD or null' }),
        },
      }),
    }),
    deadlines: Schema.array({
      items: Schema.object({
        properties: {
          date: Schema.string({ description: 'YYYY-MM-DD' }),
          description: Schema.string(),
          consequence: Schema.string({ description: 'What happens if the deadline is missed.' }),
        },
      }),
    }),
    amounts: Schema.array({
      items: Schema.object({ properties: { amount: Schema.string(), purpose: Schema.string() } }),
    }),
    glossary: Schema.array({
      items: Schema.object({ properties: { term: Schema.string(), explanation: Schema.string() } }),
    }),
    caveats: Schema.array({ items: Schema.string() }),
  },
});

const replySchema = Schema.object({
  properties: {
    subject: Schema.string({ description: 'German subject line' }),
    german: Schema.string({ description: 'Formal German letter body' }),
    translation: Schema.string({ description: "Translation of the body into the user's language" }),
  },
});

function initAppCheck(firebaseApp: FirebaseApp): AppCheck | null {
  if (config.appCheckDebugToken !== null) {
    (self as unknown as { FIREBASE_APPCHECK_DEBUG_TOKEN?: string | boolean }).FIREBASE_APPCHECK_DEBUG_TOKEN =
      config.appCheckDebugToken;
  }
  if (!config.recaptchaSiteKey && config.appCheckDebugToken === null) {
    console.warn('[BriefSafe] No App Check provider configured; cloud calls are disabled.');
    return null;
  }
  return initializeAppCheck(firebaseApp, {
    // With a debug token set, the SDK uses it instead of reCAPTCHA.
    provider: new ReCaptchaEnterpriseProvider(config.recaptchaSiteKey ?? 'debug-only'),
    isTokenAutoRefreshEnabled: true,
  });
}

/**
 * Chrome's Prompt API asks apps to declare languages up front: German letters
 * in, English out (Gemini Nano writes only a few languages; cloud answers cover
 * all of BriefSafe's output languages). Cast because the SDK's type for these
 * Chrome options trails the browser API.
 */
const NANO_CREATE_OPTIONS = {
  expectedInputs: [{ type: 'text', languages: ['de', 'en'] }],
  expectedOutputs: [{ type: 'text', languages: ['en'] }],
} as const;

export function getModels(): Models {
  if (models) return models;
  if (!config.firebase) throw new Error('Firebase is not configured. Copy .env.example to .env.local.');

  app = initializeApp(config.firebase);
  appCheck = initAppCheck(app);
  const ai = getAI(app, {
    backend: new GoogleAIBackend(),
    // One-time tokens: a token copied out of a request cannot be replayed.
    useLimitedUseAppCheckTokens: true,
  });

  models = {
    onDevice: getGenerativeModel(ai, {
      mode: InferenceMode.ONLY_ON_DEVICE,
      onDeviceParams: { createOptions: NANO_CREATE_OPTIONS as never },
    }),
    onDeviceEntities: getGenerativeModel(ai, {
      mode: InferenceMode.ONLY_ON_DEVICE,
      onDeviceParams: { createOptions: NANO_CREATE_OPTIONS as never, promptOptions: { responseConstraint: ENTITY_JSON_SCHEMA } },
    }),
    cloud: getGenerativeModel(ai, {
      mode: InferenceMode.ONLY_IN_CLOUD,
      inCloudParams: {
        model: config.cloudModel,
        generationConfig: {
          responseMimeType: 'application/json',
          responseSchema: explanationSchema,
          temperature: 0.2,
        },
      },
    }),
    cloudReply: getGenerativeModel(ai, {
      mode: InferenceMode.ONLY_IN_CLOUD,
      inCloudParams: {
        model: config.cloudModel,
        generationConfig: { responseMimeType: 'application/json', responseSchema: replySchema, temperature: 0.3 },
      },
    }),
    cloudModelName: config.cloudModel,
  };
  return models;
}

/**
 * Fail-closed pre-check for every cloud request: App Check must hand out a
 * token first. Throws CloudUnavailableError otherwise, before any payload is
 * recorded or sent. (Enforcement itself is switched on in the Firebase
 * console, App Check > APIs > Firebase AI Logic; see SECURITY.md.)
 */
export async function assertCloudReady(): Promise<void> {
  getModels();
  await requireAppCheckToken(appCheck ? () => getToken(appCheck as AppCheck, false) : null);
}
