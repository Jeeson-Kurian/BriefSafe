/**
 * Gemini Nano on the phone through Android AICore (ML Kit GenAI Prompt API),
 * as a small local Expo module. Android only: on iOS, and on Android phones
 * without AICore, the status is "unsupported" or "unavailable" and the app
 * works without it. Prompts never leave the phone.
 */
import { requireOptionalNativeModule } from 'expo';

export type NanoStatus = 'unsupported' | 'unavailable' | 'downloadable' | 'downloading' | 'available';

interface BriefsafeNanoNative {
  status(): Promise<number>;
  download(): Promise<number>;
  generate(prompt: string): Promise<string>;
}

const native = requireOptionalNativeModule<BriefsafeNanoNative>('BriefsafeNano');

/** ML Kit FeatureStatus values: UNAVAILABLE 0, DOWNLOADABLE 1, DOWNLOADING 2, AVAILABLE 3. */
const STATUS: Readonly<Record<number, NanoStatus>> = { 0: 'unavailable', 1: 'downloadable', 2: 'downloading', 3: 'available' };

export function toNanoStatus(value: number): NanoStatus {
  return STATUS[value] ?? 'unavailable';
}

export async function nanoStatus(): Promise<NanoStatus> {
  if (!native) return 'unsupported';
  try {
    return toNanoStatus(await native.status());
  } catch {
    return 'unavailable';
  }
}

export async function downloadNano(): Promise<NanoStatus> {
  if (!native) return 'unsupported';
  return toNanoStatus(await native.download());
}

export function generateWithNano(prompt: string): Promise<string> {
  if (!native) return Promise.reject(new Error('Gemini Nano is not available on this phone.'));
  return native.generate(prompt);
}
