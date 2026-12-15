import { parseUpload } from './workbookSafety';

self.onmessage = async ({ data }: MessageEvent<ArrayBuffer>) => {
  try {
    self.postMessage({ result: await parseUpload(data) });
  } catch {
    // Never echo parser messages, internal paths or worksheet contents.
    self.postMessage({ error: true });
  }
};
