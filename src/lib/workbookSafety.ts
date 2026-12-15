import * as XLSX from 'xlsx';

export const MAX_UPLOAD = 5 * 1024 * 1024;
const MAX_EXPANDED = 24 * 1024 * 1024;
const invalid = '请使用完整、未加密且不含宏或外部数据连接的 .xlsx 文件';
const limit = '工作簿过大或结构过于复杂，请精简后重试';

function check(ok: boolean, reason = invalid): asserts ok {
  if (!ok) throw new Error(reason);
}

const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
  return value;
});
function updateCRC(crc: number, bytes: Uint8Array) {
  for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
  return crc;
}

// Accept a bounded subset of OOXML. Check both ZIP directories before SheetJS
// and count actual decompressed bytes rather than trusting declared sizes.
export async function validateArchive(buffer: ArrayBuffer) {
  const view = new DataView(buffer);
  const u16 = (p: number) => view.getUint16(p, true);
  const u32 = (p: number) => view.getUint32(p, true);
  const nameAt = (p: number, size: number) =>
    new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(buffer, p, size));
  const end = buffer.byteLength - 22;
  check(end >= 30 && buffer.byteLength <= MAX_UPLOAD && u32(0) === 0x04034b50);
  check(u32(end) === 0x06054b50 && !u16(end + 20) && !u32(end + 4));
  const count = u16(end + 10);
  check(count > 0 && count <= 256 && count === u16(end + 8), limit);
  const directory = u32(end + 16);
  check(directory + u32(end + 12) === end);
  let offset = directory;
  let total = 0;
  const names = new Set<string>();
  const spans: [number, number][] = [];
  for (let i = 0; i < count; i++) {
    check(offset + 46 <= end && u32(offset) === 0x02014b50);
    const flags = u16(offset + 8);
    const method = u16(offset + 10);
    const compressed = u32(offset + 20);
    const size = u32(offset + 24);
    const length = u16(offset + 28);
    const local = u32(offset + 42);
    check((flags & ~0x806) === 0 && (method === 0 || method === 8));
    check(local + 30 <= directory && u32(local) === 0x04034b50);
    check(u16(local + 6) === flags && u16(local + 8) === method);
    check(u32(local + 14) === u32(offset + 16) && u32(local + 18) === compressed && u32(local + 22) === size);
    const name = nameAt(offset + 46, length);
    check(length > 0 && u16(local + 26) === length && nameAt(local + 30, length) === name);
    check(!names.has(name.toLowerCase()) && !name.startsWith('/') && !name.includes('\\') && !name.split('/').includes('..'));
    check(!/(?:vbaProject|activeX|embeddings|externalLinks|connections\.xml|macrosheets|\.bin$)/i.test(name));
    names.add(name.toLowerCase());
    const start = local + 30 + length + u16(local + 28);
    check(start + compressed <= directory);
    spans.push([local, start + compressed]);
    total += size;
    check(total <= MAX_EXPANDED && size <= 12 * 1024 * 1024, limit);
    let crc = 0xffffffff;
    if (method === 0) {
      check(size === compressed);
      crc = updateCRC(crc, new Uint8Array(buffer, start, size));
    } else {
      const stream = new Blob([buffer.slice(start, start + compressed)]).stream()
        .pipeThrough(new DecompressionStream('deflate-raw'));
      const reader = stream.getReader();
      let actual = 0;
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        crc = updateCRC(crc, chunk.value);
        actual += chunk.value.byteLength;
        if (actual > size) { await reader.cancel(); throw new Error(limit); }
      }
      check(actual === size);
    }
    check(((crc ^ 0xffffffff) >>> 0) === u32(offset + 16));
    offset += 46 + length + u16(offset + 30) + u16(offset + 32);
  }
  spans.sort((a, b) => a[0] - b[0]);
  check(spans.every(([start], i) => start === (i === 0 ? 0 : spans[i - 1][1])) && spans[count - 1][1] === directory);
  check(offset === end && names.has('[content_types].xml') && names.has('xl/workbook.xml'));
}

export async function parseUpload(buffer: ArrayBuffer) {
  await validateArchive(buffer);
  const workbook = XLSX.read(buffer, { type: 'array', cellDates: true, cellNF: true, cellHTML: false, cellFormula: false });
  check(workbook.SheetNames.length > 0 && workbook.SheetNames.length <= 20, limit);
  let cells = 0;
  for (const name of workbook.SheetNames) {
    check(!['__proto__', 'constructor', 'prototype'].includes(name) && Object.hasOwn(workbook.Sheets, name));
    const sheet = workbook.Sheets[name];
    const { s, e } = XLSX.utils.decode_range(sheet['!ref'] ?? 'A1');
    cells += (e.r + 1) * (e.c + 1);
    check(s.r >= 0 && s.c >= 0 && s.r <= e.r && s.c <= e.c && e.r < 20000 && e.c < 128 && cells <= 300000, limit);
  }
  return { workbook, sheetNames: workbook.SheetNames };
}
