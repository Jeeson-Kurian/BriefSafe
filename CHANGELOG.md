# Changelog

## 1.2.0 – 2026-12

### Safety and help
- Scam warning signs, found on the device before anything is sent: payment with gift-card codes or cryptocurrency, requests to send a PIN or TAN, a foreign bank account or messenger contact in a letter from an "authority", unusual links, premium-rate numbers, a deadline of hours combined with threats. Each rule is tested against scam examples and against 400 generated genuine letters, which raise no warning
- "Before you pay" checks for debt collection letters (Rechtsdienstleistungsregister, GISA) and QR codes
- Free help next to every letter: state-recognised debt counselling, free legal information, migration counselling, consumer and fraud advice for Austria or Germany, chosen by letter type and country. Every entry and cost statement is sourced in docs/HELP_SOURCES.md
- Every explanation and reply draft is labelled "AI-generated", with "not legal advice", for EU AI Act Article 50 transparency; calendar entries say whether a date came from the AI or from the letter

### PDF and Word letters
- Open PDF and Word (.docx) files next to photos. Everything is read in the browser; scanned PDF pages go through the same text recognition as photos (up to 5 pages)
- What a file hides is listed and left out of the letter text: hidden, white and 1-point text, comments, tracked deletions, notes, attachments, author and company metadata, embedded JavaScript (never run). Hidden instructions aimed at an AI cannot reach the model this way
- The Word reader has no dependency (ZIP and XML parsing in `src/core`, browser DecompressionStream) and caps every part at 20 MB to stop ZIP bombs; pdf.js (legacy build, so older phones work) is loaded only when a PDF is opened

### Gemini Nano on Android phones (counsellor app)
- On phones with Android AICore, Gemini Nano runs through the ML Kit GenAI Prompt API (new local module `mobile/modules/briefsafe-nano`)
- A second name check with the web app's prompt and rule: a hint counts only if it occurs literally in the letter
- "Explain on this phone": a shorter English explanation of the redacted text, with nothing sent and therefore no consent step; invented placeholders are removed, and the answer is labelled "AI-generated on this phone"
- Phones without AICore, iPhones and the emulator work exactly as before; covered by five new engine tests with a fake model
- The mobile README no longer says the app lives on the `mobile` branch

### Build
- Ready for Firebase 13 and Vite 8: the photo part carries Firebase 13's `type` tag (still valid for Firebase 12), and the Firebase chunk uses the function form of `manualChunks`, which both Rollup and Rolldown accept

### Languages and accessibility
- 35 explanation languages, up from 12: Dari, Pashto, Kurmanji and Sorani Kurdish, Urdu, Bengali, Somali, Tigrinya, Chechen, Russian, Polish, Hungarian, Albanian, Bulgarian, Macedonian, Slovak, Czech, Slovenian, Italian, Greek, Portuguese, Vietnamese and Chinese
- The model gets an unambiguous English language name; right-to-left scripts are laid out right to left on web and mobile; less common languages show a note to double-check dates and amounts
- "Larger text" switch (remembered on the device)

### Privacy fix
- Gemini Nano text recognition could send the raw photo to the cloud in browsers without on-device AI: Firebase AI Logic 12 routes even `ONLY_ON_DEVICE` requests to the cloud when the browser has no `LanguageModel` API (fixed upstream in `@firebase/ai` 3.2.0). Every on-device call now checks the model first and stops with "nothing was sent", the option is disabled where the model is missing, and a test fails the build if an on-device call skips the check. The name check, quick look and offline explanation were already limited to an available model
- IBANs from every country in the SWIFT IBAN registry are detected, redacted and stopped by the send gate. Before, only 25 European countries were known, so a Lithuanian, Maltese, Turkish or Ukrainian IBAN could reach the cloud unredacted

### Counsellor app (merged into main on 30 Nov)

- Counsellor app for Android and iOS in `mobile/` (Expo SDK 57): on-device text recognition (ML Kit / Apple Vision), optional on-device name model (OpenAI Privacy Filter via ExecuTorch), cloud explanation through Firebase AI Logic with App Check, privacy receipt, in-memory sessions that end when the app is left, screenshots blocked
- `src/core` runs on React Native: no regex depends on the `d` flag, letter classes fall back to explicit ranges where `\p{…}` is missing, the ledger takes an injected SHA-256 function; redactions are byte-identical to before on 400+ generated letters
- The placeholder contract for cloud calls is shared by the web and mobile apps (`src/core/cloud-contract.ts`)
- CI builds a debug-signed Android test APK; each installation creates its own App Check debug token, so no token is built into the app

## 1.1.3 – 2026-11

- "Next deadline" banner at the top of every result, with its source (found, calculated or inferred), after user-test feedback that the deadline should stand out more
- User-test results (5 testers) in docs/USER_STUDY.md, README and the submission draft

## 1.1.2 – 2026-11

Found by a photo test: a fictional letter rendered as a phone photo (tilted, uneven light, blur, JPEG), read with Tesseract and run through the rules (`eval/photo/make_photo.py`):

- Letter type: "Klagenfurt" contains the court cue "klage", so every letter mentioning Klagenfurt was triaged as a court letter with high urgency
- Address blocks where OCR puts a blank line after "Frau" / "Herrn": the full name is now removed (the first name was left next to the placeholder)
- Streets without a street-type ending ("Lakeside-Park B11/3"): the line above the postcode in the recipient block is removed
- Names after an academic title anywhere ("Wahlärztin Dr. Martina Steiner") and after "Sachbearbeiter:", "Ansprechpartnerin:" and similar labels
- Reply signature pre-fill works for these address blocks

The 400-letter evaluation is unchanged (96.9 % of all items, 100 % of high-risk items, 3.3 % over-redaction); its letters do not contain these patterns, which is why the photo test found them.

## 1.1.1 – 2026-11

Fixes from the first live end-to-end run with Firebase AI Logic and Gemini Nano:

- Sending is locked until the on-device name check has finished (it could previously be sent while Gemini Nano was still looking for names); the check now runs before the optional gist and times out after 60 s
- Deadlines counted from a period ("binnen zwei Wochen") are marked "Calculated from the letter" instead of "Found in letter"; the cloud prompt now states the parsed letter date
- The review summary counts only names Gemini Nano added beyond the rules
- Reply drafts get the signature name filled in on the device (pre-filled from the address block, editable)
- Offline results fall back to the rule-based letter type instead of "Unknown sender · Letter"
- Clearer character counts: the ledger total includes the instructions sent with the letter
- Gemini Nano sessions declare their input and output languages (German in, English out)
- Security: the App Check debug token is used only in `npm run dev` and can no longer end up in a production bundle (config reads each variable directly; CI builds with a canary token and fails if it appears in the output)
- Deadline evidence snippets start and end on whole words
- Faster on-device name check (about 2x in live tests, 4–8 s per letter): Gemini Nano no longer re-lists identifiers the rules always remove and focuses on names
- README: live test results, Chrome 148+ (Prompt API on by default, no origin trial), deploy steps

## 1.1.0 – 2026-11

- Quick look: rule-based letter type, urgency and next deadline, plus an on-device Gemini Nano gist
- "You see vs. the cloud sees" split view with linked placeholders
- Placeholder contract: repair, single retry, neutralisation of invented placeholders
- Reply drafting (extension, instalments, question, documents enclosed) with joint redaction of the user's note
- Read-aloud with on-device voices only
- Installable PWA with offline app shell
- Redaction evaluation harness (400 labelled letters) with CI quality gates; found and fixed unlabelled mobile numbers, BG numbers and relationship-cued names
- Privacy receipt download

## 1.0.0 – 2026-11

First public release for #BuildHybridAI 2026.

- On-device OCR (Tesseract.js, optional Gemini Nano multimodal)
- Rule-based PII detection for Austrian and German letters with checksum validation
- Gemini Nano entity hints via Firebase AI Logic `ONLY_ON_DEVICE`
- Review step with highlighted redactions, per-item control and custom terms
- Send gate and privacy ledger with payload hashes
- Cloud explanation via Firebase AI Logic `ONLY_IN_CLOUD` with response schema, 12 output languages
- Deadline grounding and `.ics` export
- Offline explanation with Gemini Nano
