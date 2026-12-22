import fs from 'node:fs';
import path from 'node:path';

/**
 * Wait until Chrome reports the download complete, then return its text.
 * The file can appear on disk before its bytes are written, so waiting for it to exist is not enough.
 * `events` must collect Browser.downloadWillBegin and Browser.downloadProgress (eventsEnabled: true).
 */
export async function readDownload(events, dir, name) {
  for (let i = 0; i < 100; i++) {
    const begun = events.findLast((e) => e.method === 'Browser.downloadWillBegin' && e.params.suggestedFilename === name);
    if (begun && events.some((e) => e.method === 'Browser.downloadProgress' && e.params.guid === begun.params.guid && e.params.state === 'completed'))
      return fs.readFileSync(path.join(dir, name), 'utf8');
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Download did not complete: ${name}; have ${fs.readdirSync(dir)}`);
}
