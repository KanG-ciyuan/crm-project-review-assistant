// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { parseUpload, validateArchive, MAX_UPLOAD } from './workbookSafety';
import { inspectWorkbook } from './workbook';

const sample = () => new Uint8Array(readFileSync('public/CRM历史项目表-脱敏适配样表.xlsx')).buffer;
function encoded(name = '数据', ref = 'A1:B2') {
  const book = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([['日期', '概率'], [new Date(2026, 5, 2), 0.8]]);
  sheet['!ref'] = ref;
  XLSX.utils.book_append_sheet(book, sheet, name);
  return XLSX.write(book, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
}

describe('bounded workbook import', () => {
  it('accepts a normal compressed CRM export', async () => {
    expect((await parseUpload(sample())).sheetNames).toEqual(['分析表']);
  });
  it('preserves date and decimal values in an uncompressed workbook', async () => {
    const sheet = (await parseUpload(encoded())).workbook.Sheets['数据'];
    expect(sheet.A2.v.getDate()).toBe(2);
    expect(sheet.B2.v).toBe(0.8);
  });
  it('rejects disguised plaintext', async () => {
    await expect(validateArchive(new TextEncoder().encode('a,b').buffer)).rejects.toThrow();
  });
  it('detects corrupted content even when ZIP sizes match', async () => {
    const bytes = encoded();
    const view = new DataView(bytes);
    const start = 30 + view.getUint16(26, true) + view.getUint16(28, true);
    new Uint8Array(bytes)[start] ^= 1;
    await expect(validateArchive(bytes)).rejects.toThrow();
  });
  it('rejects a truncated archive', async () => {
    await expect(validateArchive(sample().slice(0, -8))).rejects.toThrow();
  });
  it('rejects inconsistent local flags', async () => {
    const bytes = sample();
    new DataView(bytes).setUint16(6, 1, true);
    await expect(validateArchive(bytes)).rejects.toThrow();
  });
  it('rejects out-of-policy worksheet dimensions', async () => {
    await expect(parseUpload(encoded('数据', 'A1:EZ2'))).rejects.toThrow(/过大/);
  });
  it('blocks reserved property names', async () => {
    await expect(parseUpload(encoded('constructor'))).rejects.toThrow();
  });
  it('refuses oversized files before reading', async () => {
    await expect(inspectWorkbook({ name: 'test.xlsx', size: MAX_UPLOAD + 1 } as File)).rejects.toThrow(/5 MiB/);
  });
});
