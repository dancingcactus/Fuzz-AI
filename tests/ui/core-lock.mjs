/* One throwaway core at a time across the UI test files. `node --test` runs the files at once, and each core that boots
   (uv, then Python, then a browser) takes CPU from the others until they time out. A directory is the lock: mkdir is atomic.
   A lock left by a run that was killed is taken over after twenty minutes. */
import { mkdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const LOCK = join(tmpdir(), 'fuzz-ui-core.lock');
const STALE_MS = 20 * 60 * 1000;

export async function acquireCore() {
  for (;;) {
    try { mkdirSync(LOCK); return; } catch (e) { if (e.code !== 'EEXIST') throw e; }
    try { if (Date.now() - statSync(LOCK).mtimeMs > STALE_MS) rmSync(LOCK, { recursive: true, force: true }); } catch { /* gone already */ }
    await new Promise(r => setTimeout(r, 500));
  }
}
export function releaseCore() { try { rmSync(LOCK, { recursive: true, force: true }); } catch { /* nothing to release */ } }
