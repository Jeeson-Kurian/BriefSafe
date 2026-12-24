/**
 * Opens a letter file on the device and decides how to read it: photo, PDF or
 * Word. Nothing here uploads the file.
 */
import { detectFileKind, type DocumentReport } from '../core/documents.ts';
import { readDocx } from '../core/docx.ts';
import { ZipError, type InflateRaw } from '../core/zip.ts';
import { readPdf, type OcrPage } from './pdf.ts';

/** Raw DEFLATE with the browser's DecompressionStream; stops reading past `maxBytes`. */
export const inflateRawWithStreams: InflateRaw = async (data, maxBytes) => {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) {
      await reader.cancel();
      throw new ZipError('A part of the file is too large after decompression.');
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
};

/** Files larger than this are refused before reading: letters are small. */
export const MAX_DOCUMENT_BYTES = 25 * 1024 * 1024;

export class UnsupportedFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsupportedFileError';
  }
}

/**
 * Reads a PDF or Word file. Returns null for images, which go through the
 * photo pipeline instead.
 */
export async function readDocumentFile(file: File, ocrPage: OcrPage): Promise<DocumentReport | null> {
  const head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
  const kind = detectFileKind(head, file.name, file.type);
  if (kind === 'image') return null;
  if (kind === 'legacy-office') {
    throw new UnsupportedFileError('This is an old Word (.doc) file or a password-protected document. Save it as .docx or PDF without a password and try again.');
  }
  if (kind === 'unknown') throw new UnsupportedFileError('BriefSafe reads photos (JPEG, PNG, WebP), PDF and Word (.docx) files.');
  if (file.size > MAX_DOCUMENT_BYTES) throw new UnsupportedFileError('This file is larger than 25 MB. Letters are usually much smaller; try a single letter.');

  const bytes = new Uint8Array(await file.arrayBuffer());
  return kind === 'pdf' ? await readPdf(bytes, ocrPage) : await readDocx(bytes, inflateRawWithStreams);
}
