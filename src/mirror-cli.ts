#!/usr/bin/env node
/**
 * @fileoverview Out-of-band Senado index initialization, refresh, and verification.
 * @module mirror-cli
 */

import { config } from '@cyanheads/mcp-ts-core/config';
import { McpError } from '@cyanheads/mcp-ts-core/errors';
import type { SyncProgress } from '@cyanheads/mcp-ts-core/mirror';
import { logger } from '@cyanheads/mcp-ts-core/utils';
import { mirror } from './services/mirror/mirror.js';
import { refreshReferenceSnapshot } from './services/mirror/reference.js';
import { decodeYearCursor } from './services/mirror/year-cursor.js';

const [mode, flag, ...extra] = process.argv.slice(2);
const scheduled = mode === 'refresh' && flag === '--scheduled';
const validMode = mode === 'init' || mode === 'refresh' || mode === 'verify';
if (!validMode || (flag !== undefined && !scheduled) || extra.length) {
  process.stderr.write('Usage: brazil-legislation-mirror init|refresh|verify\n');
  process.exitCode = 2;
} else {
  const stop = new AbortController();
  const interrupt = () => stop.abort();
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);
  const progress: SyncProgress = ({ cursor }) => {
    if (cursor === undefined) return;
    const state = decodeYearCursor(cursor);
    if (state.observed_at === undefined) return;
    process.stderr.write(
      `Validated signature year ${state.next - 1} (${state.from}–${state.to})\n`,
    );
  };

  try {
    await logger.initialize(config.logLevel, 'stdio');
    if (mode === 'verify') {
      const result = await mirror.verify();
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      if (!result.ok) process.exitCode = 1;
    } else {
      let failed = false;
      try {
        const result = await mirror.runSync(mode, stop.signal, progress);
        process.stderr.write(`Index ready with ${result.total} records\n`);
      } catch (error) {
        stop.signal.throwIfAborted();
        const reason = error instanceof McpError ? error.data?.reason : undefined;
        if (!(scheduled && (reason === 'sync_locked' || reason === 'index_unavailable'))) {
          process.stderr.write(
            `${error instanceof Error ? error.message : 'Legislation sync failed'}\n`,
          );
          if (reason === 'index_unavailable')
            process.stderr.write(
              'Initialize the index in a writable data directory with brazil-legislation-mirror init.\n',
            );
          failed = true;
        }
      }
      if (mode === 'refresh') {
        const snapshot = await refreshReferenceSnapshot(stop.signal);
        process.stderr.write(`Senado reference observed at ${snapshot.observed_at}\n`);
      }
      if (failed) process.exitCode = 1;
    }
  } catch (error) {
    if (!stop.signal.aborted)
      process.stderr.write(
        `${error instanceof McpError ? error.message : 'Legislation lifecycle command failed'}\n`,
      );
    process.exitCode = stop.signal.aborted && !scheduled ? 130 : stop.signal.aborted ? 0 : 1;
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
    await mirror.close();
  }
}
