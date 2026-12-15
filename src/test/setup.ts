/// <reference types="node" />
import '@testing-library/jest-dom/vitest';

// SheetJS ESM requires an explicit filesystem adapter for Node-only fixtures.
import * as fs from 'node:fs';
import * as XLSX from 'xlsx';
XLSX.set_fs(fs);

// jsdom has no Worker. Execute the same archive checks and parser in-process;
// the production worker transport is exercised separately in Chrome.
import { parseUpload } from '../lib/workbookSafety';
if (typeof window !== 'undefined' && !window.Worker) {
  class WorkbookTestWorker {
    onmessage?: (event: { data: { result: Awaited<ReturnType<typeof parseUpload>> } }) => void;
    onerror?: () => void;
    postMessage(bytes: ArrayBuffer) {
      parseUpload(bytes).then(result => this.onmessage?.({ data: { result } }), () => this.onerror?.());
    }
    terminate() {}
  }
  Object.defineProperty(window, 'Worker', { configurable: true, value: WorkbookTestWorker });
}
