# Privacy model

## What leaves the device

| Data | Leaves the device? | Where to |
|---|---|---|
| Photo of the letter | Never | — |
| Raw letter text | Never | — |
| Redacted letter text + instructions | Only when you click **Send** and the send gate passes | Gemini via Firebase AI Logic |
| Placeholder mapping (your real values) | Never | — |
| Explanation from the model | Received, then rehydrated locally | — |
| Your note for a reply draft | Only redacted, together with the letter, through the send gate | Gemini via Firebase AI Logic |
| Read-aloud text | Never: only on-device voices (`localService`) are used | — |
| Tesseract language data | Downloaded once (no letter data sent) | jsDelivr CDN |
| App Check token | Yes, standard Firebase traffic | Firebase |
| Scam warning signs, country guess, help suggestions | Never: computed from the letter on the device | — |
| A help link you click | Your browser opens that website; nothing from the letter is in the link | The service you chose |

Nothing is written to disk or to a server by BriefSafe. The only stored values are the preferred output language and text size (`localStorage`). The service worker caches the app's own files and the OCR engine for offline use; it never sees or stores letter content.

## Threat model

**In scope**

- Accidental disclosure of identifying data to a cloud AI provider.
- Silent fallback from on-device to cloud inference with raw data. Prevented by `ONLY_ON_DEVICE` for every raw-text step.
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
| Rules and model both miss a name | Name is visible in the highlighted preview and the payload preview; user can hide it |
| A high-risk item survives redaction | Send gate blocks the request and names the item type |
| Offline, no Gemini Nano | Explanation unavailable; redaction and deadlines still work |
| Model returns malformed JSON | Error shown, nothing retried with more data |
| Model alters or invents a placeholder | Variants repaired; unknown tokens trigger one retry, then are replaced by `[…]` |
| No on-device voice for the language | Read-aloud disabled for that language; cloud voices are never used |
| IBAN from a country outside DACH (e.g. LT, MT, TR) | Detected and redacted like any IBAN: all countries in the SWIFT IBAN registry are known, each checked with mod-97 |
| Scam rules fire on a genuine letter | Shown as "warning signs, not a verdict" with advice to check through official contact details; the rules are tested against 400 generated genuine letters with zero warnings |

## Verifying the claims yourself

1. Open DevTools → Network and filter for `googleapis`. Click **Send**. The request body contains only the redacted text that the ledger shows.
2. Compare the SHA-256 in the ledger with `sha256sum` of the exported payload.
3. Enable *Simulate offline* and confirm that no network request is made during the explanation.
