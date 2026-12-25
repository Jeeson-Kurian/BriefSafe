# BriefSafe Counsellor (Android and iOS)

The phone version of BriefSafe, built for one situation first: a counsellor
sits with a client who brought an official German or Austrian letter. The
counsellor photographs the letter, checks what was removed, and the client gets
the explanation in their own language. The client's personal data stays on the
counsellor's phone.

The app is part of `main` (merged on 30 November 2026) and shares `src/core`
with the web app.

## What runs where

| Step | Where | How |
| --- | --- | --- |
| Read the photo | Phone | Google ML Kit on Android, Apple Vision on iOS (both offline) |
| Find personal data | Phone | BriefSafe's rule engine (`src/core`, shared with the web app) |
| Find names in running text | Phone, optional | OpenAI Privacy Filter via ExecuTorch (about 1 GB, downloaded once after opt-in) |
| Second name check | Phone, where supported | Gemini Nano through Android AICore (ML Kit GenAI Prompt API); a hint counts only if it occurs literally in the letter |
| Review | Phone | The counsellor keeps or adds items; bank, ID and contact data can never be kept |
| Explain | Cloud | Gemini through Firebase AI Logic, **redacted text only**, after the client's consent |
| Explain offline | Phone, where supported | Gemini Nano writes a shorter English explanation of the redacted text; nothing is sent, so no consent step |
| Put names back | Phone | Placeholders such as `[PERSON_1]` are replaced locally |
| Privacy receipt | Phone | Every step, with a SHA-256 fingerprint of exactly what was sent |

Two checks run before anything is sent: the send gate re-scans the redacted
text for IBANs, phone numbers, e-mail addresses, tax and social security
numbers, and the placeholder contract rejects answers that invent
placeholders.

## Privacy behaviour

- A session exists only in memory. Leaving the app (home button, app
  switcher, lock screen) ends it. The camera, the photo picker and the share
  sheet are the exceptions, because Android briefly sends the app to the
  background for them.
- The app's own copy of a photo is deleted as soon as it has been read. Photos
  from the gallery are never touched.
- Screenshots and screen recording are blocked, and the app is blank in the
  app switcher.
- Android backups are switched off. The only file the app writes holds two
  settings: whether the name model was downloaded and, in test builds, this
  installation's App Check token.
- ExecuTorch's anonymous download statistics are switched off.

## Architecture

```
mobile/
  index.ts                 entry point
  app.config.js            Expo config (Firebase files are optional, never committed)
  src/
    engine/                platform-free, tested in Node (tests/mobile-engine.test.ts)
      session.ts           CounsellorSession: read → detect → review → explain → receipt
      ports.ts             what the engine needs from the phone
      privacy-filter.ts    model labels → BriefSafe detections (add-only)
      highlight.ts         letter segments for the review screen
      receipt.ts           the shareable privacy receipt (no letter content)
    platform/              React Native implementations of the ports
      ocr.ts               text recognition (native side: modules/briefsafe-ocr)
      privacy-model.tsx    ExecuTorch Privacy Filter, opt-in download
      nano.tsx             Gemini Nano through AICore: status, download, generate
      firebase.ts          Firebase AI Logic + App Check
      crypto.ts            SHA-256 via expo-crypto
      photo.ts, settings.ts
    ui/                    screens and small components
  modules/briefsafe-ocr/   local Expo module: ML Kit (Android), Vision (iOS)
  modules/briefsafe-nano/  local Expo module: ML Kit GenAI Prompt API (Android only)
../src/core/               shared with the web app: rules, redaction, deadlines, prompts
```

The engine never imports React Native, so its behaviour is covered by the same
`npm test` run as the web app. `src/core` is written to run on Hermes too:
`tests/portability.test.ts` keeps it free of regex features Hermes lacks.

## How it is checked

Every push to `main` and every pull request that touches the app, the shared
core or the tests runs `.github/workflows/mobile.yml`:

1. `npm test` in the repository root covers the shared core and the mobile
   engine (fake phone, fake cloud).
2. TypeScript checks the app together with `src/core`; Metro bundles it and
   Hermes compiles it to bytecode.
3. Gradle builds a release APK (arm64 for phones, x86_64 for the emulator).
4. The APK runs on an Android 14 emulator (`scripts/smoke_android.py`): start
   screen, a sample letter redacted with exactly the same result as in Node,
   the privacy tab, the session wipe when the app is left, End session, and a
   logcat check for crashes and JavaScript errors.

The camera, the on-device name model, Gemini Nano and the cloud call are not
part of the emulator test; they need a real phone and a real Firebase app. The
emulator has no AICore, so the test also shows that the app starts and works
normally without Gemini Nano.

## Gemini Nano on Android phones

On phones with Android AICore, the app uses Gemini Nano through Google's
[ML Kit GenAI Prompt API](https://developers.google.com/ml-kit/genai/prompt/android/get-started)
(`com.google.mlkit:genai-prompt:1.0.0`, local module `modules/briefsafe-nano`):

- **Second name check.** The same prompt and the same rule as the web app: a
  hint is used only if it occurs literally in the letter, so an invented name
  can never change the text. It runs together with the optional Privacy Filter
  model; sending stays locked until both have finished.
- **Explain on this phone.** A shorter explanation in English, written from the
  redacted text. Nothing leaves the phone, so the client's consent is not
  needed; the placeholder contract still applies and invented placeholders are
  removed. The answer is labelled "AI-generated on this phone".

Which phones: AICore runs on a list of newer phones (for example the Pixel 9
series and several Honor, Motorola, POCO and realme models); Google keeps the
current list on the [ML Kit GenAI overview](https://developers.google.com/ml-kit/genai).
Phones with an unlocked bootloader are not supported. Everywhere else,
including iPhones and the CI emulator, the card stays hidden or says "not
available" and everything else works as before.

Why English only, and why the cloud stays the main route: Google lists English
and Korean as the validated languages for the Prompt API, and input plus output
must fit a context window of about 4,000 tokens. BriefSafe therefore uses
Gemini Nano for name hints (checked against the letter) and a short English
explanation, and keeps the 35-language explanation in the cloud, where it is
sent only after redaction and consent.

Status: built, type-checked and covered by the engine tests with a fake model
(`tests/mobile-engine.test.ts`); the APK builds and passes the emulator smoke
test. It has not yet been run on a phone with AICore.

## Get a test APK on an Android phone (Windows, no Android Studio)

GitHub Actions builds the app; nothing needs to be installed on the laptop.

1. **Register the Android app in Firebase** (project `briefsafe-45263`):
   Project settings → Your apps → Add app → Android. Package name
   `ai.frischgeist.briefsafe`. Download `google-services.json`.
2. **Give it to GitHub Actions:** repository → Settings → Secrets and variables
   → Actions → New repository secret. Name `GOOGLE_SERVICES_JSON`, value: the
   whole content of the file. (Without it, CI still builds an APK, but
   explanations fail.)
3. **Register the app for App Check:** Firebase console → App Check → Apps →
   the Android app → Play Integrity. It asks for the SHA-256 fingerprint of the
   signing certificate; the "Android test APK" job prints it in the step
   "Signing certificate".
4. **Build:** Actions → Mobile → Run workflow (it also runs on every push to
   `main`). The Android job takes about 30–40 minutes.
5. **Install:** open the finished run, download the artifact
   `briefsafe-counsellor-android-test`, unzip it, copy the `.apk` to the phone
   and open it (allow "Install unknown apps" for your file manager when asked).
   Android 13 or newer is required.
6. **Unlock the cloud for this phone:** the start screen shows a card
   "Test build: App Check" with a token. Firebase console → App Check → Apps →
   the Android app → ⋮ → Manage debug tokens → Add debug token, paste it, save.
   Every installation creates its own token; none is built into the APK.
7. **Try it:** the start screen offers three fictional sample letters, so the
   whole flow can be tried without a real letter.

Test builds use the App Check debug provider. Store builds
(`EXPO_PUBLIC_APPCHECK_PROVIDER=attestation`, the default for release builds)
use Play Integrity on Android and App Attest on iOS.

## Developing locally (optional)

Needs Node 22, JDK 17 and the Android SDK (Android Studio installs it). On a
phone with USB debugging:

```powershell
cd mobile
npm install
copy path\to\google-services.json .
npx expo run:android
```

Development builds use the debug provider as well, so the same "Test build"
card appears.

## iOS

The code is cross-platform, but the iOS build has not been run yet: it needs a
Mac or EAS Build plus an Apple Developer account. With EAS:

```bash
npm install -g eas-cli
cd mobile
eas build --platform ios --profile preview
```

Add `GoogleService-Info.plist` from Firebase (iOS app, bundle ID
`ai.frischgeist.briefsafe`) as an EAS file environment variable named
`GOOGLE_SERVICE_INFO_PLIST`. React Native Firebase v27 needs dynamic
frameworks, which `app.config.js` already sets; if CocoaPods reports a static
linking conflict with ExecuTorch, see its troubleshooting page.

## Known limitations

- Text recognition is tuned for printed Latin script. Letters are German, so
  that fits; handwritten notes on a letter are read poorly.
- The name model is large. Without it, the rules and the counsellor's review
  are the protection; the app says which mode it is in.
- Explanations need a connection. Unlike the Chrome version there is no
  on-device fallback model yet.
- If the counsellor leaves the app from inside the camera, the session is only
  cleared when Android ends the app or the counsellor returns and ends it.
- Typed text goes through the phone's keyboard app, which may learn words from
  it. Prefer photos, or use the keyboard's incognito mode when typing a letter.
- The UI is in English for now; the explanation language is chosen per client.

## Versions

Expo SDK 57 (React Native 0.86), react-native-executorch 0.11.1 (the Expo SDK
it is tested with), React Native Firebase 27.2.0, ML Kit text recognition
16.0.1.
