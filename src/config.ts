/**
 * Build-time configuration from Vite env variables (see .env.example).
 * The app runs without Firebase config in "local only" mode: OCR, redaction
 * and deadline detection work, the cloud explanation is disabled.
 */

export interface AppConfig {
  firebase: {
    apiKey: string;
    authDomain: string;
    projectId: string;
    storageBucket: string;
    messagingSenderId: string;
    appId: string;
  } | null;
  recaptchaSiteKey: string | null;
  appCheckDebugToken: string | true | null;
  cloudModel: string;
  /** Also block the cloud send while a person's name is still visible (VITE_BLOCK_RESIDUAL_NAMES=true). */
  blockResidualNames: boolean;
}

// Every variable is read as a direct `import.meta.env.X` access. Assigning
// `import.meta.env` to a variable would make Vite inline *all* VITE_ values
// into the bundle, including the dev-only App Check debug token.

function value(v: string | undefined): string {
  return (v ?? '').trim();
}

function loadFirebase(): AppConfig['firebase'] {
  const cfg = {
    apiKey: value(import.meta.env.VITE_FIREBASE_API_KEY),
    authDomain: value(import.meta.env.VITE_FIREBASE_AUTH_DOMAIN),
    projectId: value(import.meta.env.VITE_FIREBASE_PROJECT_ID),
    storageBucket: value(import.meta.env.VITE_FIREBASE_STORAGE_BUCKET),
    messagingSenderId: value(import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID),
    appId: value(import.meta.env.VITE_FIREBASE_APP_ID),
  };
  return cfg.apiKey && cfg.projectId && cfg.appId ? cfg : null;
}

function loadDebugToken(): AppConfig['appCheckDebugToken'] {
  // A debug token bypasses App Check, so it must never be baked into a
  // production bundle, even if it is still set in .env.local.
  if (!import.meta.env.DEV) return null;
  const raw = value(import.meta.env.VITE_APPCHECK_DEBUG_TOKEN);
  if (raw) return raw;
  // In `vite dev` without an explicit token, let the SDK print one to the console.
  return true;
}

export const config: AppConfig = {
  firebase: loadFirebase(),
  recaptchaSiteKey: value(import.meta.env.VITE_RECAPTCHA_ENTERPRISE_SITE_KEY) || null,
  appCheckDebugToken: loadDebugToken(),
  cloudModel: value(import.meta.env.VITE_CLOUD_MODEL) || 'gemini-3.5-flash-lite',
  blockResidualNames: value(import.meta.env.VITE_BLOCK_RESIDUAL_NAMES).toLowerCase() === 'true',
};
