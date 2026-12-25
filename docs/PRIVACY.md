# Privacy model

## What leaves the device

| Data | Leaves the device? | Where to |
|---|---|---|
| Photo of the letter | Never | — |
| PDF or Word file | Never: read in the browser | — |
| Hidden content of a file (hidden or white text, comments, tracked deletions, attachments, author metadata) | Never: listed on the device and left out of the letter text | — |
| pdf.js character maps, standard fonts, image decoders | Downloaded only when a PDF needs them (no letter data sent) | jsDelivr CDN, the same pinned pdf.js release |
| Raw letter text | Never | — |
| Redacted letter text + instructions | Only when you click **Send** and the send gate passes | Gemini via Firebase AI Logic |
| Placeholder mapping (your real values) | Never | — |
| Explanation from the model | Received, then rehydrated locally | — |
| Your note for a reply draft | Only redacted, together with the letter, through the send gate | Gemini via Firebase AI Logic |
| Read-aloud text | Never: only on-device voices (`localService`) are used | — |
| Tesseract language data | Downloaded once (no letter data sent) | jsDelivr CDN |
| App Check token | Yes, standard Firebase traffic | Firebase |
| Scam warning signs, country guess, help suggestions | Never: computed from the letter on the device | — |
| Letter text in the counsellor app's Gemini Nano steps (Android) | Never: Gemini Nano runs in Android AICore on the phone and sees only the redacted text | — |
| A help link you click | Your browser opens that website; nothing from the letter is in the link | The service you chose |

Nothing is written to disk or to a server by BriefSafe. The only stored values are the preferred output language and text size (`localStorage`). The service worker caches the app's own files and the OCR engine for offline use; it never sees or stores letter content.

## Threat model

**In scope**

- Accidental disclosure of identifying data to a cloud AI provider.
- Silent fallback from on-device to cloud inference with raw data. Prevented twice: `ONLY_ON_DEVICE` for every raw-text step, and BriefSafe's own check that Chrome's on-device model is present and ready before each such call. The second check matters because Firebase AI Logic 12 sends `ONLY_ON_DEVICE` requests to the cloud in browsers without the on-device API (fixed upstream in `@firebase/ai` 3.2.0); `tests/device-model.test.ts` fails if an on-device call skips it.
- Model hallucination of redactions or deadlines. Model hints must match the text literally; deadlines are grounded against a deterministic parser.
- Injection of markup through letter content. All rendering uses `textContent`.

**Out of scope**

- A compromised browser or operating system.
- Re-identification from the *content* of a letter (e.g. a very specific situation described in the body). BriefSafe removes identifiers, not context. The review step lets the user hide anything else.
- Policies of the cloud provider after data is received. See Google's terms for the Gemini Developer API.

## Failure modes and what happens

| Situation | Behaviour |
|---|---|
| Gemini Nano not available | Rule-based redaction only; user is told; cloud call still possible after review |
| Gemini Nano text recognition chosen in a browser without on-device AI | The option is disabled; if it is called anyway, the on-device check stops it with "nothing was sent" |
| Rules and model both miss a name | Name is visible in the highlighted preview and the payload preview; user can hide it |
| A high-risk item survives redaction | Send gate blocks the request and names the item type |
| Offline, no Gemini Nano | Explanation unavailable; redaction and deadlines still work |
| A Word file hides text (vanish, white, 1-point) or a PDF carries notes and attachments | Listed on the device, left out of the letter text; the user can paste anything that really belongs to the letter |
| A PDF contains JavaScript | Reported; never run (pdf.js runs no PDF scripts without a scripting sandbox, which BriefSafe does not load) |
| Old .doc, password-protected or oversized file, ZIP bomb | Refused with a clear message: ZIP entries are capped at 20 MB after decompression, files at 25 MB |
| Model returns malformed JSON | Error shown, nothing retried with more data |
| Model alters or invents a placeholder | Variants repaired; unknown tokens trigger one retry, then are replaced by `[…]` |
| No on-device voice for the language | Read-aloud disabled for that language; cloud voices are never used |
| IBAN from a country outside DACH (e.g. LT, MT, TR) | Detected and redacted like any IBAN: all countries in the SWIFT IBAN registry are known, each checked with mod-97 |
| Counsellor app on a phone without AICore (or an iPhone) | No Gemini Nano card or "not available"; rules, the optional Privacy Filter model, the review and the cloud explanation work as before |
| Gemini Nano invents a name or a placeholder | A name hint is used only if it occurs literally in the letter; invented placeholders are removed from the answer |
| Scam rules fire on a genuine letter | Shown as "warning signs, not a verdict" with advice to check through official contact details; the rules are tested against 400 generated genuine letters with zero warnings |

## Verifying the claims yourself

1. Open DevTools → Network and filter for `googleapis`. Click **Send**. The request body contains only the redacted text that the ledger shows.
2. Compare the SHA-256 in the ledger with `sha256sum` of the exported payload.
3. Enable *Simulate offline* and confirm that no network request is made during the explanation.
