/**
 * @fileoverview Daily HTTP refresh off the request thread and graceful child shutdown.
 * @module services/mirror/lifecycle
 */

import { type ChildProcess, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { schedulerService } from '@cyanheads/mcp-ts-core/utils';
import { mirror } from './mirror.js';

const job = 'brazil-legislation-refresh';
const stopGraceMs = 5_000;
let scheduled = false;
let running: { child: ChildProcess; done: Promise<void> } | undefined;

/** Start one daily refresh job in the serving process. Call only for HTTP. */
export async function setupMirror(): Promise<void> {
  if (scheduled) return;
  const cli = fileURLToPath(
    new URL(`../../mirror-cli${import.meta.url.endsWith('.ts') ? '.ts' : '.js'}`, import.meta.url),
  );
  await schedulerService.schedule(
    job,
    '23 3 * * *',
    async () => {
      const child = spawn(process.execPath, [...process.execArgv, cli, 'refresh', '--scheduled'], {
        stdio: ['ignore', 'ignore', 'inherit'],
      });
      const done = new Promise<void>((resolve, reject) => {
        child.once('error', reject);
        child.once('close', (code, signal) => {
          if (code === 0 || signal === 'SIGTERM' || signal === 'SIGKILL') resolve();
          else reject(new Error(`Legislation refresh exited with status ${code ?? signal}`));
        });
      });
      running = { child, done };
      try {
        await done;
      } finally {
        running = undefined;
      }
    },
    'Refresh the Senado legislation index and reference vocabularies',
  );
  scheduled = true;
  schedulerService.start(job);
}

/** Stop scheduling, cancel and await the sync process, then close the local reader. */
export async function teardownMirror(): Promise<void> {
  if (scheduled) {
    schedulerService.remove(job);
    scheduled = false;
  }
  const active = running;
  try {
    if (!active) return;
    active.child.kill('SIGTERM');
    const deadline = setTimeout(() => active.child.kill('SIGKILL'), stopGraceMs);
    try {
      await active.done;
    } finally {
      clearTimeout(deadline);
    }
  } finally {
    await mirror.close();
  }
}
