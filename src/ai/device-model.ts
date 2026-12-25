/**
 * Availability and download of Gemini Nano through Chrome's built-in
 * Prompt API (`LanguageModel`). Firebase AI Logic uses the same model for
 * on-device inference; we talk to the browser API directly only to report
 * status and to show download progress, which the user must trigger with a
 * click (Chrome requires a user activation for the first download).
 */

export type DeviceAvailability = 'available' | 'downloadable' | 'downloading' | 'unavailable' | 'unsupported';

interface DownloadProgressEvent extends Event {
  loaded: number;
}

interface ChromeLanguageModel {
  availability(options?: Record<string, unknown>): Promise<Exclude<DeviceAvailability, 'unsupported'>>;
  create(options?: Record<string, unknown> & { monitor?: (monitor: EventTarget) => void }): Promise<{ destroy(): void }>;
}

/** Same language declaration as the Firebase on-device models (German in, English out). */
const LANGUAGE_OPTIONS = {
  expectedInputs: [{ type: 'text', languages: ['de', 'en'] }],
  expectedOutputs: [{ type: 'text', languages: ['en'] }],
};

function api(): ChromeLanguageModel | undefined {
  return (globalThis as { LanguageModel?: ChromeLanguageModel }).LanguageModel;
}

/** Thrown before an on-device call when Gemini Nano is missing or not ready. Nothing was sent. */
export class DeviceModelUnavailableError extends Error {
  readonly availability: DeviceAvailability;
  constructor(availability: DeviceAvailability) {
    super(
      availability === 'unsupported'
        ? 'This browser has no built-in Gemini Nano, so nothing was sent. Use Tesseract or desktop Chrome.'
        : `Gemini Nano is ${availability} in this browser, so nothing was sent.`,
    );
    this.name = 'DeviceModelUnavailableError';
    this.availability = availability;
  }
}

/**
 * Fails closed before every ONLY_ON_DEVICE call. Firebase AI Logic 12 sends
 * ONLY_ON_DEVICE requests to the cloud when the browser has no LanguageModel
 * API (fixed upstream in @firebase/ai 3.2.0), so BriefSafe checks the model
 * itself and never relies on the SDK alone for this guarantee.
 */
export async function assertDeviceModelReady(): Promise<void> {
  const availability = await getDeviceAvailability();
  if (availability !== 'available') throw new DeviceModelUnavailableError(availability);
}

export async function getDeviceAvailability(): Promise<DeviceAvailability> {
  const lm = api();
  if (!lm) return 'unsupported';
  try {
    return await lm.availability(LANGUAGE_OPTIONS);
  } catch {
    return 'unavailable';
  }
}

/**
 * Downloads Gemini Nano if needed. Must be called from a click handler.
 * `onProgress` receives values from 0 to 1.
 */
export async function downloadDeviceModel(onProgress: (fraction: number) => void): Promise<void> {
  const lm = api();
  if (!lm) throw new Error('This browser has no built-in AI. Use Chrome 139+ on desktop.');
  const session = await lm.create({
    ...LANGUAGE_OPTIONS,
    monitor(monitor: EventTarget) {
      monitor.addEventListener('downloadprogress', (event) => {
        onProgress(Math.min(1, Math.max(0, (event as DownloadProgressEvent).loaded)));
      });
    },
  });
  session.destroy();
}
