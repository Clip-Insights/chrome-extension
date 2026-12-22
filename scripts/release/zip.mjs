// Minimal ZIP writer and strict reader for Chrome Web Store packages.
// No dependencies. The writer is deterministic: sorted entries, fixed timestamps
// and permissions, so the same build output always has the same SHA-256.
// The reader refuses anything a store package should never contain: unsafe or
// duplicate paths, symlinks, encryption, ZIP64, multi-disk archives and data
// that does not match its recorded CRC or size.
import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib';

const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const END = 0x06054b50;
const UTF8 = 0x0800;
const DOS_DATE_1980 = 0x21; // 1980-01-01
const FILE_MODE = 0o100644;
const MAX_ENTRY_BYTES = 64 * 1024 * 1024;

export class ZipError extends Error {}

export function checkEntryName(name) {
  if (!name || name.includes('\\') || name.includes('\0')) throw new ZipError(`unsafe entry name: ${JSON.stringify(name)}`);
  if (name.startsWith('/') || /^[A-Za-z]:/.test(name)) throw new ZipError(`absolute entry path: ${name}`);
  const parts = name.replace(/\/$/, '').split('/');
  if (parts.some((part) => part === '' || part === '.' || part === '..')) {
    throw new ZipError(`unsafe entry path: ${name}`);
  }
}

/** @param {Array<[string, Buffer]>} files */
export function writeZip(files) {
  const sorted = [...files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, data] of sorted) {
    checkEntryName(name);
    const nameBytes = Buffer.from(name, 'utf8');
    const packed = deflateRawSync(data, { level: 9 });
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(LOCAL, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(UTF8, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(DOS_DATE_1980, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(CENTRAL, 0);
    central.writeUInt16LE(0x0314, 4); // made by Unix, spec 2.0
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(UTF8, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(DOS_DATE_1980, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE((FILE_MODE << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, packed);
    centrals.push(central, nameBytes);
    offset += local.length + nameBytes.length + packed.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(END, 0);
  end.writeUInt16LE(sorted.length, 8);
  end.writeUInt16LE(sorted.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

/** @returns {Map<string, Buffer>} file entries; directory entries are skipped. */
export function readZip(zip) {
  const minimum = Math.max(0, zip.length - 22 - 0xffff);
  let endAt = -1;
  for (let i = zip.length - 22; i >= minimum; i -= 1) {
    if (zip.readUInt32LE(i) === END) {
      endAt = i;
      break;
    }
  }
  if (endAt < 0) throw new ZipError('not a ZIP archive');
  if (zip.readUInt16LE(endAt + 4) !== 0 || zip.readUInt16LE(endAt + 6) !== 0) {
    throw new ZipError('multi-disk archives are not supported');
  }
  const count = zip.readUInt16LE(endAt + 10);
  const dirSize = zip.readUInt32LE(endAt + 12);
  let at = zip.readUInt32LE(endAt + 16);
  if (count === 0xffff || at === 0xffffffff || at + dirSize > endAt) throw new ZipError('ZIP64 or corrupt directory');
  const entries = new Map();
  const seen = new Set();
  for (let n = 0; n < count; n += 1) {
    if (at + 46 > endAt || zip.readUInt32LE(at) !== CENTRAL) throw new ZipError('corrupt central directory');
    const flags = zip.readUInt16LE(at + 8);
    const method = zip.readUInt16LE(at + 10);
    const crc = zip.readUInt32LE(at + 16);
    const packedSize = zip.readUInt32LE(at + 20);
    const size = zip.readUInt32LE(at + 24);
    const nameLength = zip.readUInt16LE(at + 28);
    const extraLength = zip.readUInt16LE(at + 30);
    const commentLength = zip.readUInt16LE(at + 32);
    const madeBy = zip.readUInt16LE(at + 4) >> 8;
    const mode = zip.readUInt32LE(at + 38) >>> 16;
    const localAt = zip.readUInt32LE(at + 42);
    if (at + 46 + nameLength + extraLength + commentLength > endAt) throw new ZipError('corrupt central directory');
    const name = zip.subarray(at + 46, at + 46 + nameLength).toString('utf8');
    at += 46 + nameLength + extraLength + commentLength;

    checkEntryName(name);
    const key = name.toLowerCase();
    if (seen.has(key)) throw new ZipError(`duplicate entry: ${name}`);
    seen.add(key);
    if (flags & 0x1) throw new ZipError(`encrypted entry: ${name}`);
    if (madeBy === 3 && (mode & 0o170000) === 0o120000) throw new ZipError(`symbolic link: ${name}`);
    if (name.endsWith('/')) continue;
    if (size > MAX_ENTRY_BYTES || packedSize === 0xffffffff) throw new ZipError(`entry too large: ${name}`);
    if (localAt + 30 > zip.length || zip.readUInt32LE(localAt) !== LOCAL) throw new ZipError(`corrupt local header: ${name}`);
    const localNameLength = zip.readUInt16LE(localAt + 26);
    const localExtraLength = zip.readUInt16LE(localAt + 28);
    const dataAt = localAt + 30 + localNameLength + localExtraLength;
    if (dataAt + packedSize > zip.length) throw new ZipError(`corrupt local header: ${name}`);
    const localName = zip.subarray(localAt + 30, localAt + 30 + localNameLength).toString('utf8');
    if (localName !== name) throw new ZipError(`local/central name mismatch: ${name}`);
    const packed = zip.subarray(dataAt, dataAt + packedSize);
    let data;
    if (method === 0) data = Buffer.from(packed);
    else if (method === 8) data = inflateRawSync(packed, { maxOutputLength: MAX_ENTRY_BYTES });
    else throw new ZipError(`unsupported compression ${method}: ${name}`);
    if (data.length !== size || crc32(data) !== crc) throw new ZipError(`corrupt data: ${name}`);
    entries.set(name, data);
  }
  return entries;
}
