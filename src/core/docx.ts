/**
 * Reads the visible text of a Word (.docx) letter and reports what the file
 * carries that a printed page does not show: hidden or invisible text,
 * comments, tracked deletions, author metadata and embedded images.
 *
 * Hidden content is excluded from the letter text. It can hold personal data
 * the sender never meant to share, or instructions aimed at an AI ("ignore
 * the rules…") in white or 1-point text. The user sees it listed on the
 * device; none of it is sent.
 *
 * Known limits: hidden text set through a character *style* (rather than
 * directly on the text) and text inside embedded images are not detected.
 */
import { listZip, readZipEntry, type InflateRaw } from './zip.ts';
import type { DocumentReport, HiddenItem } from './documents.ts';

/* ---------------------------------------------------------------- XML */

type XmlToken =
  | { type: 'open'; name: string; attrs: Record<string, string>; selfClosing: boolean }
  | { type: 'close'; name: string }
  | { type: 'text'; value: string };

const ENTITIES: Readonly<Record<string, string>> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-z]+);/g, (whole, ref: string) => {
    if (ref.startsWith('#x')) return safeCodePoint(Number.parseInt(ref.slice(2), 16), whole);
    if (ref.startsWith('#')) return safeCodePoint(Number.parseInt(ref.slice(1), 10), whole);
    return ENTITIES[ref] ?? whole;
  });
}

function safeCodePoint(code: number, fallback: string): string {
  return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : fallback;
}

/** Tokenises well-formed XML: tags with attributes, and text. Comments, CDATA and declarations are handled. */
export function* xmlTokens(xml: string): Generator<XmlToken> {
  let i = 0;
  while (i < xml.length) {
    const lt = xml.indexOf('<', i);
    if (lt < 0) {
      yield { type: 'text', value: decodeEntities(xml.slice(i)) };
      return;
    }
    if (lt > i) yield { type: 'text', value: decodeEntities(xml.slice(i, lt)) };
    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt + 4);
      i = end < 0 ? xml.length : end + 3;
      continue;
    }
    if (xml.startsWith('<![CDATA[', lt)) {
      const end = xml.indexOf(']]>', lt + 9);
      yield { type: 'text', value: xml.slice(lt + 9, end < 0 ? xml.length : end) };
      i = end < 0 ? xml.length : end + 3;
      continue;
    }
    if (xml.startsWith('<?', lt) || xml.startsWith('<!', lt)) {
      const end = xml.indexOf('>', lt);
      i = end < 0 ? xml.length : end + 1;
      continue;
    }
    const gt = findTagEnd(xml, lt);
    const raw = xml.slice(lt + 1, gt);
    i = gt + 1;
    if (raw.startsWith('/')) {
      yield { type: 'close', name: raw.slice(1).trim() };
      continue;
    }
    const selfClosing = raw.endsWith('/');
    const body = selfClosing ? raw.slice(0, -1) : raw;
    const nameEnd = body.search(/[\s/]|$/);
    const name = body.slice(0, nameEnd);
    const attrs: Record<string, string> = {};
    for (const m of body.slice(nameEnd).matchAll(/([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)')/g)) {
      attrs[m[1] ?? ''] = decodeEntities(m[3] ?? m[4] ?? '');
    }
    yield { type: 'open', name, attrs, selfClosing };
  }
}

/** Index of the ">" that ends the tag starting at `lt`, skipping ">" inside quoted attribute values. */
function findTagEnd(xml: string, lt: number): number {
  let quote = '';
  for (let j = lt + 1; j < xml.length; j++) {
    const ch = xml[j];
    if (quote) {
      if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      return j;
    }
  }
  return xml.length - 1;
}

/* ------------------------------------------------------- WordprocessingML */

interface RunState {
  vanish: boolean;
  white: boolean;
  tiny: boolean;
  text: string;
}

interface PartResult {
  text: string;
  hidden: HiddenItem[];
}

/** While parsing: an item stays open so consecutive hidden runs of one kind merge. */
type OpenHidden = HiddenItem & { open: boolean };

const WHITE = /^(?:FFFFFF|white)$/i;

/**
 * Visible text of one WordprocessingML part (document, header, footer,
 * footnotes) plus the hidden text it contains.
 */
export function readWordXml(xml: string): PartResult {
  const paragraphs: string[] = [];
  const hidden: OpenHidden[] = [];
  let paragraph = '';
  let run: RunState | null = null;
  let inRunProps = false;
  let inText = false;
  let inDeletedText = false;
  let deletedText = '';
  // Content in these elements is never shown: alternative renderings (the
  // fallback copy of a text box), field instructions, deleted text.
  let skipDepth = 0;
  const skipped = new Set(['mc:Fallback', 'w:instrText']);

  const hiddenKind = (r: RunState): HiddenItem['kind'] | null =>
    r.vanish ? 'hidden-text' : r.white ? 'white-text' : r.tiny ? 'tiny-text' : null;

  const flushRun = (): void => {
    if (!run) return;
    const kind = hiddenKind(run);
    if (kind && run.text.trim()) {
      const last = hidden.at(-1);
      if (last && last.kind === kind && last.open) last.text += run.text;
      else hidden.push({ kind, text: run.text, open: true });
    } else if (!kind) {
      paragraph += run.text;
      const last = hidden.at(-1);
      if (last) last.open = false;
    }
    run = null;
  };

  for (const token of xmlTokens(xml)) {
    if (token.type === 'open') {
      if (skipDepth > 0 || skipped.has(token.name)) {
        if (!token.selfClosing) skipDepth++;
        continue;
      }
      switch (token.name) {
        case 'w:r':
          run = { vanish: false, white: false, tiny: false, text: '' };
          break;
        case 'w:rPr':
          if (run) inRunProps = !token.selfClosing;
          break;
        case 'w:vanish':
        case 'w:specVanish':
        case 'w:webHidden':
          if (run && inRunProps && token.attrs['w:val'] !== '0' && token.attrs['w:val'] !== 'false') run.vanish = true;
          break;
        case 'w:color':
          if (run && inRunProps && WHITE.test(token.attrs['w:val'] ?? '')) run.white = true;
          break;
        case 'w:sz':
          if (run && inRunProps && Number(token.attrs['w:val']) <= 2) run.tiny = true;
          break;
        case 'w:t':
          inText = !token.selfClosing;
          break;
        case 'w:delText':
          inDeletedText = !token.selfClosing;
          break;
        case 'w:tab':
          if (run && !inRunProps) run.text += '\t';
          break;
        case 'w:br':
        case 'w:cr':
          if (run) run.text += '\n';
          break;
        case 'w:noBreakHyphen':
          if (run) run.text += '-';
          break;
        default:
          break;
      }
      continue;
    }

    if (token.type === 'close') {
      if (skipDepth > 0) {
        skipDepth--;
        continue;
      }
      switch (token.name) {
        case 'w:rPr':
          inRunProps = false;
          break;
        case 'w:t':
          inText = false;
          break;
        case 'w:delText':
          inDeletedText = false;
          break;
        case 'w:r':
          flushRun();
          break;
        case 'w:del':
          if (deletedText.trim()) hidden.push({ kind: 'tracked-deletion', text: deletedText, open: false });
          deletedText = '';
          break;
        case 'w:p':
          flushRun();
          paragraphs.push(paragraph);
          paragraph = '';
          {
            const last = hidden.at(-1);
            if (last) last.open = false;
          }
          break;
        default:
          break;
      }
      continue;
    }

    if (skipDepth > 0) continue;
    if (inDeletedText) deletedText += token.value;
    else if (inText && run) run.text += token.value;
  }
  flushRun();
  if (paragraph) paragraphs.push(paragraph);

  return {
    text: paragraphs.map((p) => p.replace(/[ \t]+$/g, '')).join('\n'),
    hidden: hidden.map(({ kind, text }) => ({ kind, text: text.trim() })),
  };
}

/** Text of each comment in word/comments.xml. */
export function readComments(xml: string): string[] {
  const comments: string[] = [];
  let current: string[] | null = null;
  let inText = false;
  for (const token of xmlTokens(xml)) {
    if (token.type === 'open' && token.name === 'w:comment') current = [];
    else if (token.type === 'close' && token.name === 'w:comment') {
      if (current) comments.push(current.join('').trim());
      current = null;
    } else if (token.type === 'open' && token.name === 'w:t') inText = !token.selfClosing;
    else if (token.type === 'close' && token.name === 'w:t') inText = false;
    else if (token.type === 'close' && token.name === 'w:p' && current) current.push(' ');
    else if (token.type === 'text' && inText && current) current.push(token.value);
  }
  return comments.filter((c) => c.length > 0);
}

const METADATA_FIELDS: readonly [string, string][] = [
  ['dc:creator', 'Author'],
  ['cp:lastModifiedBy', 'Last edited by'],
  ['dc:title', 'Title'],
  ['dc:subject', 'Subject'],
  ['cp:keywords', 'Keywords'],
  ['dc:description', 'Description'],
  ['dcterms:created', 'Created'],
  ['dcterms:modified', 'Last saved'],
  ['Company', 'Company'],
  ['Manager', 'Manager'],
  ['Template', 'Template'],
];

/** Author, company and similar fields from docProps/core.xml and docProps/app.xml. */
export function readMetadata(xml: string): { label: string; value: string }[] {
  const out: { label: string; value: string }[] = [];
  let field: string | null = null;
  let value = '';
  for (const token of xmlTokens(xml)) {
    if (token.type === 'open' && !token.selfClosing && METADATA_FIELDS.some(([name]) => name === token.name)) {
      field = token.name;
      value = '';
    } else if (token.type === 'close' && field && token.name === field) {
      const label = METADATA_FIELDS.find(([name]) => name === field)?.[1];
      if (label && value.trim()) out.push({ label, value: value.trim() });
      field = null;
    } else if (token.type === 'text' && field) {
      value += token.value;
    }
  }
  return out;
}

/* ------------------------------------------------------------- document */

const decoder = new TextDecoder();

function byNumber(a: string, b: string): number {
  return a.localeCompare(b, 'en', { numeric: true });
}

export async function readDocx(bytes: Uint8Array, inflateRaw: InflateRaw): Promise<DocumentReport> {
  const entries = listZip(bytes);
  const find = (name: string) => entries.find((e) => e.name === name);
  const read = async (name: string): Promise<string | null> => {
    const entry = find(name);
    return entry ? decoder.decode(await readZipEntry(bytes, entry, inflateRaw)) : null;
  };

  const main = await read('word/document.xml');
  if (main === null) throw new Error('This file has no Word document inside. Is it really a .docx file?');

  const headers = entries.filter((e) => /^word\/header\d*\.xml$/.test(e.name)).map((e) => e.name).sort(byNumber);
  const footers = entries.filter((e) => /^word\/footer\d*\.xml$/.test(e.name)).map((e) => e.name).sort(byNumber);
  const parts: PartResult[] = [];
  for (const name of headers) parts.push(readWordXml((await read(name)) ?? ''));
  parts.push(readWordXml(main));
  for (const name of ['word/footnotes.xml', 'word/endnotes.xml', ...footers]) {
    const xml = await read(name);
    if (xml !== null) parts.push(readWordXml(xml));
  }

  // Headers and footers repeat on every page in Word; keep each distinct one once.
  const seen = new Set<string>();
  const texts: string[] = [];
  for (const part of parts) {
    const text = part.text.trim();
    if (text && !seen.has(text)) {
      seen.add(text);
      texts.push(text);
    }
  }

  const hidden: HiddenItem[] = parts.flatMap((p) => p.hidden);
  const comments = await read('word/comments.xml');
  if (comments !== null) for (const c of readComments(comments)) hidden.push({ kind: 'comment', text: c });

  const metadata = [...readMetadata((await read('docProps/core.xml')) ?? ''), ...readMetadata((await read('docProps/app.xml')) ?? '')];
  const images = entries.filter((e) => /^word\/media\//.test(e.name)).length;
  const notes: string[] = [];
  if (images > 0) notes.push(`${images} embedded image(s) were not read. If they contain text, check it yourself.`);

  return {
    format: 'docx',
    text: texts.join('\n\n').replace(/\n{3,}/g, '\n\n'),
    hidden,
    metadata,
    notes,
  };
}
