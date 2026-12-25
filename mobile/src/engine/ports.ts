/**
 * What the counsellor session needs from the phone. The engine depends only
 * on these interfaces, so it runs unchanged in Node tests and in the app;
 * src/platform/ provides the React Native implementations.
 */
import type { GenerateText } from '../../../src/core/cloud-contract.ts';
import type { Hasher } from '../../../src/core/ledger.ts';

/** On-device text recognition (ML Kit). Never uploads the image. */
export interface TextRecognizer {
  /** Shown in the privacy ledger. */
  readonly label: string;
  recognise(imageUri: string): Promise<string>;
}

/** One span reported by an on-device PII model. */
export interface PiiSpan {
  readonly label: string;
  readonly text: string;
}

/** On-device PII model (OpenAI Privacy Filter via ExecuTorch). Optional. */
export interface PiiDetector {
  /** Shown in the privacy ledger. */
  readonly label: string;
  detect(text: string): Promise<readonly PiiSpan[]>;
}

/**
 * A general on-device language model (Gemini Nano through Android AICore).
 * Optional: it adds a second name check and an offline English explanation.
 * Prompts and answers stay on the phone.
 */
export interface DeviceModel {
  /** Shown in the privacy ledger. */
  readonly label: string;
  generate(prompt: string): Promise<string>;
}

/** Cloud model for *redacted* text only. */
export interface CloudExplainer {
  /** Shown in the privacy ledger, e.g. "gemini-3.5-flash-lite (Firebase AI Logic)". */
  readonly label: string;
  readonly generate: GenerateText;
}

export interface EnginePorts {
  readonly recognizer: TextRecognizer;
  readonly cloud: CloudExplainer;
  /** SHA-256 of a string's UTF-8 bytes, lower-case hex. */
  readonly hash: Hasher;
  /** Injected so tests can pin "today". */
  readonly now?: () => Date;
}
