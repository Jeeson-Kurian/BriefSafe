<img src="docs/logo.png" alt="BriefSafe logo" width="80" align="right" />

# BriefSafe

**The cloud understands your letter. Only your device knows who you are.**

BriefSafe explains official German letters (tax office, municipality, insurer, landlord, court) in your language and helps you answer them. Names, addresses, IBANs, tax and social security numbers are removed **on your device** first. Only the redacted text reaches Gemini in the cloud, and your data is put back into the answer locally.

> Built for **#BuildHybridAI 2026** · Firebase AI Logic hybrid inference · Web, plus a counsellor app for [Android and iOS](mobile/README.md) · **Live: [briefsafe-45263.web.app](https://briefsafe-45263.web.app)**

[![CI](https://github.com/Jeeson-Kurian/BriefSafe/actions/workflows/ci.yml/badge.svg)](https://github.com/Jeeson-Kurian/BriefSafe/actions/workflows/ci.yml)
[![Live demo](https://img.shields.io/badge/live_demo-briefsafe--45263.web.app-1a73e8)](https://briefsafe-45263.web.app)
![License: MIT](https://img.shields.io/badge/license-MIT-green)

**Scan or open → protect → understand → act**

| | |
|---|---|
| **Photos, PDF and Word files** | Read on the device; scanned PDF pages go through text recognition. Hidden text, white or 1-point text, comments, tracked deletions, attachments and author metadata are listed and left out, so nothing hidden is sent and hidden instructions cannot reach the AI |
| **Quick look** before anything is sent | Letter type, urgency and next deadline from rules; a one-line gist from Gemini Nano on the device |
| **You see vs. the cloud sees** | Side-by-side view of the letter and the exact payload, every item linked to its placeholder |
| **Explanation in 35 languages** | Summary, steps, amounts, official terms, caveats, from Dari and Tigrinya to Slovenian; right-to-left scripts laid out correctly; read aloud with on-device voices |
| **Scam warning signs** | Gift-card or crypto payment, requests for a PIN, foreign bank accounts or messenger contact from an "authority", premium-rate numbers: found on the device before anything is sent |
| **Free help next to every letter** | Debt counselling, free legal information, migration counselling and fraud advice for Austria or Germany, chosen by letter type; every entry sourced ([docs/HELP_SOURCES.md](docs/HELP_SOURCES.md)) |
| **Deadlines you can trust** | Every AI date checked against the letter: *Found in letter*, *Calculated from the letter* (periods such as "binnen zwei Wochen") or *Inferred by AI, check it*; calendar export |
| **Reply drafting** | Formal German reply (extension, instalments, question, documents enclosed), written in the cloud from placeholders, completed on the device |
| **Privacy receipt** | Every step, where it ran, the exact characters sent and their SHA-256 |
| **Clearly labelled AI** | Every explanation and reply draft is marked "AI-generated, not legal advice" (EU AI Act Article 50); larger-text switch |
| **Offline** | Installable app; Gemini Nano explains the letter with no network |

| What you see vs. what the cloud receives | The explanation, with every step in the privacy ledger |
|---|---|
| ![Split view: the letter on the device next to the redacted payload with placeholders](docs/screenshots/split-view.jpg) | ![Explanation with a calculated deadline and the privacy ledger showing the cloud call](docs/screenshots/explanation.jpg) |

<sub>Real screenshots from the running app (Chrome 157, Gemini Nano + gemini-3.5-flash-lite), using the fictional parking-fine sample letter.</sub>

---

## Why I built this

I'm Jeeson. I run a German language institute and I'm doing my master's in AI and Cybersecurity in Austria. Official letters are where both of those worlds meet: formal German that is hard even for native speakers, a deadline, and a real cost if you miss it. A lot of people deal with that by pasting the letter into a chatbot, with their name, address and bank details in it. BriefSafe is my attempt to get the explanation without giving that away.

## The problem

On 1 January 2026, 1,881,309 people with a foreign citizenship lived in Austria, 20.4 % of the population ([Statistik Austria](https://www.statistik.at/fileadmin/announcement/2026/08/20260629Demographie.pdf)). At the end of 2025, about 14.07 million foreign nationals were registered in Germany ([Destatis, Ausländerzentralregister](https://www.destatis.de/DE/Themen/Gesellschaft-Umwelt/Bevoelkerung/Migration-Integration/auslaenderstatistik-stichtag.html)). Many of them receive official letters in a language they are still learning. These letters have deadlines: a missed objection period makes a fine final, a missed document request costs a tax refund, an ignored reminder turns into fees.

Pasting the letter into a chatbot works, but it uploads the most sensitive data a person has: full name, home address, bank account, tax ID, social security number, date of birth, children's names.

## How the hybrid split works

| Step | Runs | Firebase AI Logic mode | Sees personal data? |
|---|---|---|---|
| Read photo | Tesseract WASM, or Gemini Nano | `ONLY_ON_DEVICE` | Yes, never leaves the tab |
| Read PDF or Word file | pdf.js / built-in .docx reader; scans via the photo path | — | Yes, never leaves the tab; hidden content is listed and left out |
| Quick look | Rules + Gemini Nano | `ONLY_ON_DEVICE` | Yes, never leaves the tab |
| Find personal data | Rules + Gemini Nano | `ONLY_ON_DEVICE` | Yes, never leaves the tab |
| Redact, send gate | Browser | — | Yes, never leaves the tab |
| Explain, translate, draft reply | Gemini | `ONLY_IN_CLOUD` | **No, placeholders only** |
| Placeholder check, rehydrate | Browser | — | Yes, never leaves the tab |
| Offline explanation | Gemini Nano | `ONLY_ON_DEVICE` | Redacted text only |

The small on-device model handles everything that needs the raw letter; the large cloud model does the reasoning and language work on text that no longer says who you are.

**Why explicit `ONLY_*` modes and not `PREFER_ON_DEVICE`?** `PREFER_*` falls back silently. For BriefSafe that would mean the raw letter *could* reach the cloud whenever Gemini Nano is missing. Raw-text steps therefore fail closed with `ONLY_ON_DEVICE`, and the app routes explicitly, so the privacy receipt states the true source of every call. BriefSafe does not rely on the SDK alone for this: Firebase AI Logic 12 sends even `ONLY_ON_DEVICE` requests to the cloud when the browser has no on-device API (fixed upstream in `@firebase/ai` 3.2.0). Every on-device call therefore checks Chrome's model first and stops if it is missing, and a test fails the build if a new on-device call skips that check.

```mermaid
flowchart LR
    A[Photo or text] --> B[Raw text]
    B --> T[Quick look<br/>rules + Nano]
    B --> C{Detect PII}
    C -->|rules + checksums| D[Detections]
    C -->|Gemini Nano ONLY_ON_DEVICE| D
    D --> E[Review: you see vs. cloud sees]
    E --> F{Send gate}
    F -->|blocked| E
    F -->|online| G[Gemini ONLY_IN_CLOUD<br/>placeholders only]
    F -->|offline| H[Gemini Nano ONLY_ON_DEVICE]
    G --> I{Placeholder check<br/>repair / retry once}
    H --> I
    I --> J[Rehydrate locally]
    J --> K[Explanation · deadlines · reply · .ics]
    subgraph Device
      A
      B
      T
      C
      D
      E
      F
      H
      I
      J
      K
    end
```

## How well the redaction works

`npm run eval` generates 400 fictional, labelled letters (8 letter types, 3,250 personal-data items with valid check digits) and runs the real redactor on them. CI fails if a gate is missed.

| Metric (rule engine only, without Gemini Nano) | Result | Gate |
|---|---|---|
| High-risk items fully protected (IBAN, tax/social security no., phone, e-mail, birth date) | 100 % | 100 % |
| All personal-data items fully protected | 96.9 % | ≥ 90 % |
| Non-personal characters redacted (over-redaction) | 3.3 % | ≤ 10 % |

These letters come from templates written alongside the detectors, so read the numbers as a regression test, not as real-world accuracy. The known gap is names in running text without any cue ("Ihre Ansprechpartnerin ist …"); Gemini Nano and the review step exist for exactly those. Independent letters can be added to `eval/external/` (fictional) or `eval/private/` (real, git-ignored). Full report: [eval/REPORT.md](eval/REPORT.md).

The evaluation has already found and fixed real gaps: unlabelled mobile numbers, Jobcenter BG numbers, and names introduced by "Ihr Kind" or "die klagende Partei". A fictional letter rendered as a phone photo ([eval/photo](eval/photo/make_photo.py)) found more: OCR puts a blank line after "Frau", which let a first name through, and "Klagenfurt" contains the court keyword "klage". Both are fixed and tested.

### Tested with people

Five testers used the live app with a sample letter: **5/5** correctly said what the letter wants and found the deadline, in a median of **3 minutes**, and rated their trust that their data stayed private **4.6/5**. "It would be better if the deadline stood out a bit more," said Aljihan, which led to the "Next deadline" banner. "The original letter was a bit confusing. With the app, I could understand the important parts without having to read everything." (Christo) Small sample, recruited by the developer, sample letters only: see [docs/USER_STUDY.md](docs/USER_STUDY.md).

### Tested live

On 26 Nov 2026 I ran the full pipeline end to end in Chrome 157 on Windows with Gemini Nano on the device and `gemini-3.5-flash-lite` through Firebase AI Logic (App Check enforced): all three sample letters through the cloud and offline, reply drafting with a note containing a name, IBAN and customer number, read-aloud, calendar export and the privacy receipt. Payloads were checked in the ledger: no real names, IBANs or reference numbers left the device.

That run found four issues, all fixed in 1.1.1 and covered by tests where they are testable: sending was possible while Gemini Nano was still checking for names; a deadline counted from "binnen zwei Wochen" was labelled *Found in letter*; the model once counted a period from today instead of the letter date; and replies left the signature for the user to fill in. See [CHANGELOG.md](CHANGELOG.md).

## Safeguards

- **No send before the name check.** While Gemini Nano is still looking for names, sending is locked; a stuck model times out after 60 s and the rules still apply.
- **Send gate.** Before every cloud call, the high-risk detectors run again on the exact payload; any hit blocks the request.
- **High-risk items cannot be un-redacted.** You can choose to show a case number to the AI, never an IBAN or an ID number.
- **The model can add redactions, never invent or remove them.** Gemini Nano's suggestions only count if they literally occur in the letter.
- **Placeholder contract.** If the cloud model alters a placeholder (`[Person_1]`, `PERSON 1`) it is repaired; if it invents one, the request is retried once with a stricter instruction, and anything still unknown is neutralised, so a wrong value can never be filled in.
- **Grounded deadlines.** A deterministic German date and period parser checks every date the model returns and labels it found, calculated or inferred.
- **On-device voices only.** Read-aloud uses voices with `localService`; cloud voices are never used.
- **No markup injection.** All letter and model text is rendered with `textContent`.

Details: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) · [docs/PRIVACY.md](docs/PRIVACY.md)

## Try it in 60 seconds (for judges)

1. Open the deployed app in desktop Chrome and click a **sample letter**. Rules, quick look and the review step work in any browser.
2. Switch to **You see vs. cloud sees**, hover a highlighted name: its placeholder lights up on the right.
3. Choose a language and click **Send redacted text to Gemini**. Open the **privacy receipt** on the right to see exactly what was sent.
4. In the result, try **Add to calendar** and **Draft reply**.
5. For the full on-device experience you need desktop Chrome 148 or later, where the Prompt API is on by default: click **Download** next to *On-device AI* (once, a few GB), load a sample again and watch the name check and quick look run on the device, then tick **Simulate offline** and explain again. Reading photos with Gemini Nano instead of Tesseract additionally needs `chrome://flags/#prompt-api-for-gemini-nano-multimodal-input`.

## Run it locally

Requirements: Node.js 22.18+, desktop Chrome 148+ for Gemini Nano (Prompt API enabled by default).

```bash
git clone https://github.com/Jeeson-Kurian/BriefSafe.git
cd BriefSafe
npm install
cp .env.example .env.local   # Firebase web config, see below
npm run dev                  # http://localhost:5173
```

Without Firebase config the app runs in **local mode**: OCR, quick look, redaction, review and deadline detection work; AI steps are disabled.

### Firebase setup

1. Create a Firebase project and a **Web app**; copy its config into `.env.local`.
2. Open **AI Logic** in the console and enable the **Gemini Developer API**.
3. Open **App Check**, register the web app with **reCAPTCHA Enterprise**, put the site key in `VITE_RECAPTCHA_ENTERPRISE_SITE_KEY`.
4. In **App Check > APIs**, set **Firebase AI Logic** to **Enforce**. The app also refuses to call the cloud when App Check gives no token (see [SECURITY.md](SECURITY.md)).
5. For local development, run `npm run dev`, copy the debug token the SDK prints in the browser console, and add it under **App Check → Apps → Manage debug tokens**.

### Deploy

The production build reads `.env.local` at build time; use the reCAPTCHA Enterprise key (debug tokens are only used in `npm run dev`). Add your hosting domains (`<project>.web.app`, `<project>.firebaseapp.com`) to the reCAPTCHA key.

```bash
npm install -g firebase-tools        # once
firebase login                       # once, opens the browser
cp .firebaserc.example .firebaserc   # set your project id
npm run deploy                       # type-check, build, deploy to Firebase Hosting
```

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Vite dev server |
| `npm test` | Unit tests (Node's built-in runner) |
| `npm run eval` | Redaction evaluation, writes `eval/REPORT.md` |
| `npm run check` | Typecheck + tests + quality gates |
| `npm run build` | Production build to `dist/` |
| `npm run deploy` | Build + Firebase Hosting deploy |

## Project structure

```
src/core/        Pure, tested logic (no browser, no network)
  detectors.ts     Rule-based PII detection for AT/DE letters
  checksums.ts     IBAN mod-97, Austrian SVNR, German Steuer-ID
  redactor.ts      Merge, placeholders, send gate, rehydration
  integrity.ts     Placeholder contract: repair, detect, neutralise
  triage.ts        Letter type, urgency, next deadline
  deadlines.ts     German date and period parser, grounding
  explanation.ts   Prompts and output validation
  reply.ts         Reply drafting prompts and validation
  ledger.ts        Privacy receipt
  ics.ts           RFC 5545 calendar export
  docx.ts          Word reader: visible text, hidden content report
  zip.ts           Minimal ZIP reader with size limits
  documents.ts     Shared types for PDF and Word letters
  scam.ts          Scam warning signs, tested against genuine letters
  help.ts          Free help services for AT and DE, chosen by letter type
  unicode.ts       Letter classes that also work on React Native (Hermes)
  cloud-contract.ts Placeholder contract around every cloud call (web and mobile)
src/ai/          Firebase AI Logic (ONLY_ON_DEVICE / ONLY_IN_CLOUD), OCR, pipeline
src/ui/          DOM helpers, labels, on-device speech
mobile/          Counsellor app for Android and iOS (Expo), see mobile/README.md
eval/            Labelled letter generator, evaluation and report
tests/           Unit tests
docs/            Architecture, privacy, demo script, user study kit, asset prompts
public/          Icons, web manifest, service worker
```

## Limitations and safeguards

- Redaction is a strong safeguard, not a guarantee: unusual layouts can hide a name from rules and model alike. That is why the review step shows both the letter and the exact payload before anything is sent.
- Relative deadlines are counted from the letter date; the legal start is often the delivery date. BriefSafe shows the earliest plausible date and says so.
- In the web app, Gemini Nano runs in desktop Chrome with the model downloaded; the counsellor app uses it on Android phones with AICore, which has not yet been tested on a real device. Everywhere else BriefSafe keeps the full privacy guarantee (rules, send gate, review) without on-device AI hints or the offline explanation, and on-device steps stop instead of falling back to the cloud.
- Replies are procedural only. BriefSafe does not draft legal objections and is not legal advice.

## Roadmap

- Store release of the counsellor app ([`mobile/`](mobile/README.md)), which is built and smoke-tested on an Android emulator in CI
- Measure Gemini Nano on real Android phones with AICore
- An independent privacy and security review, and a pilot with counselling services in Carinthia

## How this was built

I built BriefSafe during the hackathon with Claude (Anthropic) as an AI coding assistant; commits where it helped carry a `Co-Authored-By` line. I set up Firebase, AI Logic and App Check, tested every feature live in Chrome with Gemini Nano, ran the user tests, and decided what to fix and what to ship. The test letters, sample letters and test photo are fictional.

## License

[MIT](LICENSE)
