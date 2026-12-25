/**
 * Reads a PDF letter in the browser with pdf.js. Runs entirely on the device:
 * the file is never uploaded. pdf.js itself is loaded only when a PDF is
 * opened, and scripts inside the PDF are never run (pdf.js does not execute
 * PDF JavaScript unless a scripting sandbox is set up, which BriefSafe does
 * not do).
 *
 * Pages with a text layer are read directly. Pages without one (a scan) are
 * rendered to an image and passed to the same text recognition as photos.
 */
import {
  assemblePdfText,
  MIN_TEXT_PER_PAGE,
  type DocumentReport,
  type HiddenItem,
  type PdfTextPage,
} from '../core/documents.ts';

/** Long letters are rare; this keeps memory and time predictable. */
export const MAX_PDF_PAGES = 30;
/** Text recognition is slow; scans longer than this are read only in part. */
export const MAX_OCR_PAGES = 5;

export type OcrPage = (image: Blob, pageNumber: number) => Promise<string>;

interface AnnotationData {
  subtype?: string;
  contentsObj?: { str?: string };
  fieldValue?: unknown;
  file?: { filename?: string };
}

const INFO_FIELDS: readonly [string, string][] = [
  ['Author', 'Author'],
  ['Title', 'Title'],
  ['Subject', 'Subject'],
  ['Keywords', 'Keywords'],
  ['Creator', 'Created with'],
  ['Producer', 'PDF producer'],
  ['CreationDate', 'Created'],
  ['ModDate', 'Last saved'],
];

async function pageToImage(page: { getViewport(p: { scale: number }): { width: number; height: number }; render(p: object): { promise: Promise<void> } }): Promise<Blob> {
  const viewport = page.getViewport({ scale: 2 });
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  await page.render({ canvas, viewport }).promise;
  return await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Could not render the PDF page.'))), 'image/png'),
  );
}

export async function readPdf(bytes: Uint8Array, ocrPage: OcrPage): Promise<DocumentReport> {
  // The legacy build adds polyfills, so PDFs also open in older phone browsers
  // (the modern build needs Promise.withResolvers, e.g. Safari 17.4+).
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const { default: workerUrl } = await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url');
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
  // Character maps, standard fonts and image decoders are fetched only when a
  // PDF needs them, from the same pinned pdf.js release. No letter data is sent.
  const assets = `https://cdn.jsdelivr.net/npm/pdfjs-dist@${pdfjs.version}/`;
  const loading = pdfjs.getDocument({
    data: bytes,
    enableXfa: false,
    cMapUrl: `${assets}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${assets}standard_fonts/`,
    wasmUrl: `${assets}wasm/`,
  });
  const doc = await loading.promise;

  try {
    const pageCount = Math.min(doc.numPages, MAX_PDF_PAGES);
    const pages: PdfTextPage[] = [];
    const hidden: HiddenItem[] = [];
    const formValues: string[] = [];
    let ocrPages = 0;

    for (let n = 1; n <= pageCount; n++) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      const items = content.items as PdfTextPage['items'];
      const chars = items.reduce((sum, item) => sum + (typeof item.str === 'string' ? item.str.trim().length : 0), 0);
      if (chars < MIN_TEXT_PER_PAGE && ocrPages < MAX_OCR_PAGES) {
        ocrPages++;
        const recognised = await ocrPage(await pageToImage(page), n);
        pages.push({ items: [{ str: recognised, hasEOL: true }] });
      } else {
        pages.push({ items });
      }

      for (const annotation of (await page.getAnnotations()) as AnnotationData[]) {
        const note = annotation.contentsObj?.str?.trim();
        if (annotation.subtype === 'Widget') {
          if (typeof annotation.fieldValue === 'string' && annotation.fieldValue.trim()) formValues.push(annotation.fieldValue.trim());
        } else if (annotation.subtype === 'FileAttachment') {
          hidden.push({ kind: 'attachment', text: annotation.file?.filename ?? 'unnamed file' });
        } else if (note && annotation.subtype !== 'Popup' && annotation.subtype !== 'Link') {
          hidden.push({ kind: 'annotation', text: note });
        }
      }
      page.cleanup();
    }

    const attachments = await doc.getAttachments();
    if (attachments) for (const a of attachments.values()) hidden.push({ kind: 'attachment', text: a.filename || 'unnamed file' });

    const info = ((await doc.getMetadata()).info ?? {}) as Record<string, unknown>;
    const metadata = INFO_FIELDS.flatMap(([key, label]) => {
      const value = info[key];
      return typeof value === 'string' && value.trim() ? [{ label, value: value.trim() }] : [];
    });

    const js = await doc.getJSActions();
    const notes: string[] = [];
    if (doc.numPages > MAX_PDF_PAGES) notes.push(`Only the first ${MAX_PDF_PAGES} of ${doc.numPages} pages were read.`);
    if (ocrPages >= MAX_OCR_PAGES && doc.numPages > ocrPages) notes.push(`Text recognition read the first ${MAX_OCR_PAGES} scanned pages.`);
    if (ocrPages > 0) notes.push('Scanned pages were read with text recognition. Check the text below against the letter.');

    let text = assemblePdfText(pages);
    if (formValues.length) text += `\n\n${formValues.join('\n')}`;
    return {
      format: 'pdf',
      text,
      hidden,
      metadata,
      notes,
      pages: doc.numPages,
      ocrPages,
      hasJavaScript: js !== null && Object.keys(js).length > 0,
    };
  } finally {
    // pdf.js 6 releases the document and its worker through the loading task.
    await loading.destroy();
  }
}
