/**
 * Minimal ZIP reader for Word (.docx) files, without a dependency.
 *
 * Reads the central directory and inflates single entries on demand with an
 * injected inflate function (src/ai/documents.ts passes DecompressionStream). Limits keep a hostile file from exhausting
 * memory: entry count, declared and actual uncompressed size. ZIP64 archives
 * and encrypted entries are refused; a .docx letter needs neither.
 */

export interface ZipEntry {
  readonly name: string;
  /** 0 = stored, 8 = deflate. */
  readonly method: number;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly localHeaderOffset: number;
}

export class ZipError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ZipError';
  }
}

/** Inflates raw DEFLATE data, refusing to produce more than `maxBytes`. */
export type InflateRaw = (data: Uint8Array, maxBytes: number) => Promise<Uint8Array>;

export const MAX_ENTRIES = 2_000;
/** Per entry. A letter's document.xml is a few hundred kilobytes at most. */
export const MAX_ENTRY_BYTES = 20 * 1024 * 1024;

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;

function u16(bytes: Uint8Array, offset: number): number {
  if (offset + 2 > bytes.length) throw new ZipError('The file is truncated.');
  return bytes[offset]! | (bytes[offset + 1]! << 8);
}

function u32(bytes: Uint8Array, offset: number): number {
  if (offset + 4 > bytes.length) throw new ZipError('The file is truncated.');
  return (bytes[offset]! | (bytes[offset + 1]! << 8) | (bytes[offset + 2]! << 16) | (bytes[offset + 3]! << 24)) >>> 0;
}

/** True when the bytes start like a ZIP archive ("PK\3\4"). */
export function looksLikeZip(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && u32(bytes, 0) === LOCAL_SIGNATURE;
}

export function listZip(bytes: Uint8Array): ZipEntry[] {
  // The end-of-central-directory record is in the last 22 + 65535 bytes.
  const searchFrom = Math.max(0, bytes.length - 22 - 0xffff);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= searchFrom; i--) {
    if (u32(bytes, i) === EOCD_SIGNATURE) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ZipError('This is not a valid Word file (no ZIP directory found).');

  const count = u16(bytes, eocd + 10);
  const size = u32(bytes, eocd + 12);
  const offset = u32(bytes, eocd + 16);
  if (count === 0xffff || size === 0xffffffff || offset === 0xffffffff) throw new ZipError('ZIP64 files are not supported.');
  if (count > MAX_ENTRIES) throw new ZipError('The file contains too many parts.');
  if (offset + size > bytes.length) throw new ZipError('The file is truncated.');

  const decoder = new TextDecoder();
  const entries: ZipEntry[] = [];
  let p = offset;
  for (let i = 0; i < count; i++) {
    if (u32(bytes, p) !== CENTRAL_SIGNATURE) throw new ZipError('The ZIP directory is damaged.');
    const flags = u16(bytes, p + 8);
    const method = u16(bytes, p + 10);
    const compressedSize = u32(bytes, p + 20);
    const uncompressedSize = u32(bytes, p + 24);
    const nameLength = u16(bytes, p + 28);
    const extraLength = u16(bytes, p + 30);
    const commentLength = u16(bytes, p + 32);
    const localHeaderOffset = u32(bytes, p + 42);
    if (p + 46 + nameLength > bytes.length) throw new ZipError('The file is truncated.');
    const name = decoder.decode(bytes.subarray(p + 46, p + 46 + nameLength));
    if (flags & 0x1) throw new ZipError('Encrypted files are not supported.');
    entries.push({ name, method, compressedSize, uncompressedSize, localHeaderOffset });
    p += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

export async function readZipEntry(bytes: Uint8Array, entry: ZipEntry, inflateRaw: InflateRaw): Promise<Uint8Array> {
  if (entry.uncompressedSize > MAX_ENTRY_BYTES) throw new ZipError(`Part ${entry.name} is too large.`);
  const p = entry.localHeaderOffset;
  if (u32(bytes, p) !== LOCAL_SIGNATURE) throw new ZipError('The file is damaged.');
  const start = p + 30 + u16(bytes, p + 26) + u16(bytes, p + 28);
  const end = start + entry.compressedSize;
  if (end > bytes.length) throw new ZipError('The file is truncated.');
  const data = bytes.subarray(start, end);
  if (entry.method === 0) return data;
  if (entry.method === 8) {
    const out = await inflateRaw(data, MAX_ENTRY_BYTES);
    if (out.length > MAX_ENTRY_BYTES) throw new ZipError(`Part ${entry.name} is too large.`);
    return out;
  }
  throw new ZipError(`Compression method ${entry.method} is not supported.`);
}
