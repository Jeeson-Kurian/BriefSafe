/**
 * Shared types and pure helpers for reading letters from PDF and Word files.
 * The file is read on the device; only the visible letter text continues
 * into the normal pipeline (rules, redaction, review, send gate).
 */

export type HiddenKind =
  | 'hidden-text'
  | 'white-text'
  | 'tiny-text'
  | 'tracked-deletion'
  | 'comment'
  | 'annotation'
  | 'attachment';

export interface HiddenItem {
  readonly kind: HiddenKind;
  text: string;
}

export interface DocumentReport {
  readonly format: 'docx' | 'pdf';
  /** Visible letter text, the only part that continues into the pipeline. */
  readonly text: string;
  /** Content in the file that a printed page does not show. Never sent. */
  readonly hidden: HiddenItem[];
  /** Author, software, dates and similar properties. Never sent. */
  readonly metadata: { label: string; value: string }[];
  readonly notes: string[];
  readonly pages?: number;
  /** Pages read with text recognition because they had no text layer. */
  readonly ocrPages?: number;
  /** The PDF contains JavaScript. BriefSafe never runs it. */
  readonly hasJavaScript?: boolean;
}

export const HIDDEN_LABEL: Readonly<Record<HiddenKind, string>> = {
  'hidden-text': 'Hidden text',
  'white-text': 'White text (invisible on white paper)',
  'tiny-text': 'Text too small to read (1 point or less)',
  'tracked-deletion': 'Deleted text still kept by track changes',
  comment: 'Comment',
  annotation: 'Note or annotation',
  attachment: 'Attached file',
};

export type FileKind = 'pdf' | 'docx' | 'legacy-office' | 'image' | 'unknown';

/** Decides how to read a file from its first bytes, with name and type as a fallback. */
export function detectFileKind(head: Uint8Array, name: string, mime: string): FileKind {
  const startsWith = (...bytes: number[]) => bytes.every((b, i) => head[i] === b);
  if (startsWith(0x25, 0x50, 0x44, 0x46)) return 'pdf'; // %PDF
  if (startsWith(0xd0, 0xcf, 0x11, 0xe0)) return 'legacy-office'; // old .doc, or a password-protected .docx
  if (startsWith(0x50, 0x4b, 0x03, 0x04)) return /\.docx$/i.test(name) || mime.includes('wordprocessingml') ? 'docx' : 'unknown';
  if (
    startsWith(0xff, 0xd8, 0xff) || // JPEG
    startsWith(0x89, 0x50, 0x4e, 0x47) || // PNG
    (startsWith(0x52, 0x49, 0x46, 0x46) && head[8] === 0x57 && head[9] === 0x45) || // RIFF....WEBP
    mime.startsWith('image/')
  ) {
    return 'image';
  }
  return 'unknown';
}

/** One page of PDF text items, as pdf.js returns them. */
export interface PdfTextPage {
  items: readonly { str?: string; hasEOL?: boolean }[];
}

/** Joins pdf.js text items into lines and pages. */
export function assemblePdfText(pages: readonly PdfTextPage[]): string {
  return pages
    .map((page) => {
      let text = '';
      for (const item of page.items) {
        if (typeof item.str !== 'string') continue; // marked-content markers
        text += item.str;
        if (item.hasEOL) text += '\n';
      }
      return text.replace(/[ \t]+\n/g, '\n').trim();
    })
    .filter((t) => t.length > 0)
    .join('\n\n');
}

/** Fewer characters than this on a page means it is probably a scan without a text layer. */
export const MIN_TEXT_PER_PAGE = 40;

/** One line for the privacy ledger: what was found and excluded, without the content itself. */
export function reportSummary(report: DocumentReport): string {
  const counts = new Map<HiddenKind, number>();
  for (const item of report.hidden) counts.set(item.kind, (counts.get(item.kind) ?? 0) + 1);
  const parts = [...counts.entries()].map(([kind, n]) => `${n} × ${HIDDEN_LABEL[kind].toLowerCase()}`);
  if (report.metadata.length) parts.push(`${report.metadata.length} metadata field(s)`);
  if (report.hasJavaScript) parts.push('JavaScript (not run)');
  const read = report.format === 'pdf' ? `PDF, ${report.pages ?? 0} page(s)${report.ocrPages ? `, ${report.ocrPages} read by text recognition` : ''}` : 'Word document';
  return parts.length ? `${read}. Excluded and not sent: ${parts.join(', ')}.` : `${read}. Nothing hidden found.`;
}
