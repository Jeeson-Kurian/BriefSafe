# Security policy

BriefSafe handles highly sensitive documents, so privacy bugs are security bugs.

**Please report privately** via GitHub's *Report a vulnerability* (Security tab), not in a public issue. Include a fictional example that reproduces the problem; never send real letters.

We especially want to hear about:

- personal data that reaches the cloud payload despite redaction,
- any path where raw text could be sent with a non-`ONLY_ON_DEVICE` model,
- injection through letter content or model output.

We aim to acknowledge reports within 72 hours.

## Hardening notes

**Prompt injection.** Letters are untrusted. Cloud prompts (`buildCloudPrompt`, `buildReplyPrompt`) put the rules outside a delimited data block and state that the block holds no instructions. Marker-like text, triple quotes and invisible characters inside the letter are neutralised first (`src/core/untrusted.ts`). Model output is parsed only into the known fields, with length and list caps, ISO dates and an urgency enum, and is rendered as text (never HTML). Placeholder integrity checks still apply. This lowers the risk; it cannot make a model immune. The redaction send gate, not the prompt, is what keeps personal data off the cloud: the model never receives it, so an injected "reveal the original values" has nothing to reveal.

**Cloud path fails closed.** Before any cloud request the web app asks App Check for a token (`assertCloudReady`). If no provider is configured, attestation fails or the check times out, nothing is sent: the explanation falls back to the on-device model (recorded in the privacy ledger) or, for reply drafts, shows an error. Requests use limited-use App Check tokens, so a captured token cannot be replayed.

**App Check enforcement is a server setting.** Nothing in this repository can switch it on. In the Firebase console go to App Check > APIs > Firebase AI Logic (and Vertex AI / Gemini Developer API if listed) and choose **Enforce**; keep the debug token out of production. The client check above only avoids sending unprotected requests; enforcement is what stops others from using your quota.

**Person names and the send gate.** `residualHighRisk` gates IBAN, e-mail, phone, tax ID, social security number and date of birth. Names are not gated by default, because rule-based name detection is the weakest detector and officials' names the user keeps on purpose would block every send. Set `VITE_BLOCK_RESIDUAL_NAMES=true` to also block while a name the rules recognise is still visible. Names in running text with no cue are caught only by the on-device model and the review step.

**Known gaps.** The mobile app (`mobile/`) shares the prompts and output validation but does not yet run the App Check pre-check or the name gate; its SDK sends a placeholder token on failure, so server-side enforcement is what protects it.
