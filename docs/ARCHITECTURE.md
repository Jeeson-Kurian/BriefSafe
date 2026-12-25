# Architecture

## Goals

1. The raw letter never leaves the browser tab.
2. The cloud model gets enough context to explain the letter well.
3. The user can verify both of the above without trusting us.

## Layers

```
src/core       pure functions, no I/O         -> unit-tested in Node, shared by web and mobile
src/ai         Firebase AI Logic, Chrome AI   -> thin, orchestrates core (web)
src/ui         DOM helpers                    -> no logic
src/main       controller and rendering
mobile/src     React Native counsellor app    -> engine (tested in Node), platform adapters, screens
```

Everything that decides *what* is redacted, *what* is sent and *which* dates are real lives in `src/core` and is covered by tests. The AI layer only moves data between the core and the models.

## Mobile (counsellor app, `mobile/`)

The Expo app reuses `src/core` unchanged. Its `engine/` holds the session logic (read, detect, review, explain, receipt) behind small ports, so the same Node test run covers it with fake OCR, model and cloud adapters (`tests/mobile-engine.test.ts`). `platform/` implements the ports on the phone:

| Port | Android | iOS |
| --- | --- | --- |
| Text recognition | ML Kit, bundled Latin model | Apple Vision |
| Name hints (optional) | OpenAI Privacy Filter via ExecuTorch | same |
| Gemini Nano (optional): second name check, offline English explanation | ML Kit GenAI Prompt API on AICore (`modules/briefsafe-nano`) | not available; the app works without it |
| Cloud explanation | Firebase AI Logic (`@react-native-firebase/ai`), App Check | same |
| SHA-256 for the ledger | expo-crypto | same |

Two things keep `src/core` portable to Hermes: no regex uses the `d` (match indices) flag, and letter classes come from `unicode.ts`, which falls back to explicit ranges where `\p{…}` is unsupported. `tests/portability.test.ts` enforces both and checks that the fallback gives identical redactions. The cloud placeholder contract (`cloud-contract.ts`) is shared by both apps.

## Model routing

| Handle | Firebase AI Logic mode | Input | Used for |
|---|---|---|---|
| `onDevice` | `ONLY_ON_DEVICE` | raw text or image | OCR (optional), offline explanation |
| `onDeviceEntities` | `ONLY_ON_DEVICE` + `responseConstraint` | raw text, chunked | name/address hints |
| `cloud` | `ONLY_IN_CLOUD` + `responseSchema` | redacted text | explanation, translation, deadlines |
| `cloudReply` | `ONLY_IN_CLOUD` + `responseSchema` | redacted letter + redacted note | reply drafts |

`ONLY_ON_DEVICE` throws if Gemini Nano is unavailable. BriefSafe catches that and continues with rule-based redaction; it never retries the raw text in the cloud.

The router (`explainLetter` in `src/ai/pipeline.ts`) picks cloud when online and on-device when offline or when the user enables *Simulate offline*. Because the choice is explicit, the ledger records the true source of every call.

## Redaction pipeline

1. **Rules** (`detectors.ts`)
   - IBANs: walk from the country code and take exactly the country's IBAN length, then validate mod-97. A greedy regex would swallow a following `BIC`.
   - National IDs: Austrian SVNR (weighted mod-11) and German Steuer-ID (ISO 7064 MOD 11,10) are only flagged when the check digit is valid, which keeps ordinary reference numbers from being flagged.
   - Labelled IDs: about 50 German labels (*Geschäftszahl*, *Kundennummer*, *Kennzeichen*, …). The value is redacted, the label is kept so the model still knows what the number is.
   - Contacts, street addresses, postcode + city lines, dates of birth.
   - Names from letter structure: salutations, *Frau/Herrn* address blocks, *Name:* labels, signatures (*i.A.*, *gez.*).
2. **Gemini Nano hints** (`entitiesToDetections`): the model returns strings; only strings that literally occur in the text become detections. The model can add redactions, never invent or remove them.
3. **User terms**: anything typed into *Hide something else*.
4. **Merge** (`redactor.ts`): overlapping spans merge, the higher-risk kind wins. Every name is propagated to all other occurrences of the full name and of each name token.
5. **Placeholders**: equal values get equal placeholders (`[PERSON_1]` everywhere), so the cloud model can still say "you, [PERSON_1], must…".
6. **Send gate**: the high-risk detectors run again on the redacted payload. Any hit blocks the request.
7. **Rehydration**: placeholders in the model's answer are replaced with the originals in the browser.

## Placeholder contract (`integrity.ts`)

Language models sometimes translate or re-format placeholders (`[PERSONA_1]` in Spanish, `PERSON 1`, `[Person_1]`). Every string in a cloud answer is checked:

1. Harmless variants of an existing placeholder are repaired to the exact form. Lower-case words without brackets ("person 1") are never touched.
2. Placeholder-like tokens that do not exist in the mapping are collected.
3. If any exist, the request is retried once with an instruction listing the valid placeholders. The retry is a separate ledger entry.
4. Anything still unknown after the retry is replaced by `[…]`, so no wrong value can ever be filled in.

## Quick look (`triage.ts`)

Runs as soon as the text is available, before the review step. German cue words classify the letter (court, fine, payment, documents, decision, appointment, information, in that order of severity); the deadline parser supplies the next date. Urgency is high for court matters or deadlines within 14 days. With Gemini Nano available, a one-sentence gist is added (`ONLY_ON_DEVICE`).

## Reply drafting (`reply.ts`)

The user's optional note is redacted *together with* the letter (joined by a separator, split afterwards), so a name typed into the note gets the same placeholder as in the letter and the send gate covers both. The model is told not to invent names, dates, amounts or numbers and to end with `[IHR NAME]`. The app replaces it on the device with the name from an editable field, pre-filled from the address block (`guessRecipientName`), so the cloud never sees who is signing. Only procedural replies are offered: extension, instalments, question, documents enclosed.

## Evaluation (`eval/`)

`generate.ts` builds labelled letters from eight templates with a seeded PRNG; identifiers carry valid check digits. `run.ts` redacts each letter and classifies every labelled item as protected, partial or missed, and measures over-redaction. CI enforces the gates. Independent letters can be added as JSON in `eval/external` (fictional) or `eval/private` (git-ignored).

## Deadline grounding

`deadlines.ts` parses numeric and named-month dates and relative periods (*binnen zwei Wochen*, *innerhalb eines Monats*) counted from the detected letter date. Each model deadline is checked against these dates:

- **Found in letter**: the date is written in the letter.
- **Calculated from the letter**: the date follows from a stated period counted from the letter date; the UI adds that the legal start may be the delivery date.
- **Inferred by AI, check it**: the model produced a date the parser cannot find in the letter.

The cloud prompt states the letter date parsed on the device, so the model counts periods from it rather than from today.

Dates found by the parser but missing from the model's answer are shown as well, so a deadline can never disappear because the model skipped it.

## Why no framework

The UI has four steps and a side panel. Plain TypeScript and DOM APIs keep the dependency list to two runtime packages (Firebase, Tesseract.js), which matters for an app whose main promise is about where data goes. All dynamic text is set through `textContent`.
