/**
 * Text recognition, entirely on the device.
 *
 * Default engine: Tesseract.js (WebAssembly). The German/English language data
 * is downloaded once from the jsDelivr CDN; the photo itself never leaves the
 * browser.
 *
 * Optional engine: Gemini Nano multimodal through Firebase AI Logic in
 * ONLY_ON_DEVICE mode. Better on skewed phone photos, but needs the
 * `prompt-api-for-gemini-nano-multimodal-input` Chrome flag.
 */
import { assertDeviceModelReady } from './device-model.ts';
import { getModels } from './firebase.ts';

export type OcrEngine = 'tesseract' | 'nano';

const MAX_EDGE = 2_000;

/**
 * Re-encodes the image as JPEG, scaled to at most 2000 px. This drops EXIF
 * metadata (including GPS) and keeps the image within on-device limits.
 */
export async function prepareImage(file: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas is not available in this browser.');
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Could not encode image.'))), 'image/jpeg', 0.92);
  });
}

async function toBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

async function recogniseWithTesseract(image: Blob, onProgress: (fraction: number) => void): Promise<string> {
  // Loaded lazily: the WASM bundle is only fetched when a photo is used.
  const { createWorker } = await import('tesseract.js');
  const worker = await createWorker('deu+eng', undefined, {
    logger: (m: { status: string; progress: number }) => {
      if (m.status === 'recognizing text') onProgress(m.progress);
    },
  });
  try {
    const result = await worker.recognize(image);
    return result.data.text;
  } finally {
    await worker.terminate();
  }
}

async function recogniseWithNano(image: Blob): Promise<string> {
  // The raw photo must never reach the cloud: check the model before calling.
  await assertDeviceModelReady();
  const { onDevice } = getModels();
  // `type` is required by Firebase 13 and ignored by Firebase 12, which
  // accepts the extra property because the part is not an object literal here.
  const photo = { type: 'inlineData' as const, inlineData: { data: await toBase64(image), mimeType: 'image/jpeg' } };
  const result = await onDevice.generateContent([
    'Transcribe all text in this photo of a German letter exactly as written, line by line. Output only the text.',
    photo,
  ]);
  return result.response.text();
}

export async function recogniseText(file: Blob, engine: OcrEngine, onProgress: (fraction: number) => void = () => {}): Promise<string> {
  const image = await prepareImage(file);
  const text = engine === 'nano' ? await recogniseWithNano(image) : await recogniseWithTesseract(image, onProgress);
  return text.replace(/\r\n/g, '\n').replace(/[ \t]+\n/g, '\n').trim();
}
