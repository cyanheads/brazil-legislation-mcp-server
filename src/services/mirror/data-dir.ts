/**
 * @fileoverview Shared local storage for the server, MCPB, and lifecycle CLI.
 * @module services/mirror/data-dir
 */

import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

/** Resolve the persistent directory before crossing a process boundary. */
export function legislationDataDir(): string {
  if (process.env.BRLAW_DATA_DIR) return resolve(process.env.BRLAW_DATA_DIR);
  const base =
    process.platform === 'darwin'
      ? join(homedir(), 'Library', 'Application Support')
      : process.platform === 'win32'
        ? process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local')
        : process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share');
  return join(base, 'brazil-legislation-mcp-server');
}
