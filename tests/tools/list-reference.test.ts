/** @fileoverview Exercises reference filtering and pagination through the MCP tool contract. */

import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { bundledReference } from '@/services/senado/reference.js';

let dir: string;
let tool: typeof import('@/mcp-server/tools/definitions/list-reference.tool.js').listReference;
type Input = z.input<typeof tool.input>;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'brlaw-vocabulary-'));
  vi.resetModules();
  vi.stubEnv('BRLAW_DATA_DIR', dir);
  ({ listReference: tool } = await import('@/mcp-server/tools/definitions/list-reference.tool.js'));
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

async function call(input: Input) {
  const result = await runToolContract(tool, input);
  const [block] = result.content;
  if (block?.type !== 'text') throw new Error('Expected one text block');
  expect(result.isError, block.text).not.toBe(true);
  expect(JSON.parse(block.text)).toEqual(result.structuredContent);
  return tool.output.parse(result.structuredContent);
}

it('treats empty form values as absent on the overview and vocabulary pages', async () => {
  const form: Record<string, unknown> = { topic: '', query: '' };
  const overview = await runToolContract(tool, form);
  expect(overview.structuredContent).toMatchObject({ topic: 'overview', rows: [] });
  const first = await call({ topic: 'types', query: '', limit: 1 });
  expect(first).toMatchObject({ total: 152, next_offset: 1 });
  expect(
    await call({ topic: 'types', offset: 1, limit: 1, page_token: first.page_token }),
  ).toMatchObject({
    rows: [{ code: '36606984' }],
  });
});

it('continues with a token issued by the original unfiltered vocabulary contract', async () => {
  const first = await call({ topic: 'types', limit: 1 });
  const identity = ['brlaw_list_reference', 'types', first.snapshot];
  const priorToken = createHash('sha256').update(JSON.stringify(identity)).digest('base64url');
  expect(first.page_token).toBe(priorToken);
  expect(await call({ topic: 'types', limit: 1, offset: 1, page_token: priorToken })).toMatchObject(
    {
      rows: [{ code: '36606984', sigla: 'ACG' }],
      next_offset: 2,
    },
  );
});

async function failure(input: Input, code: number, reason: string, hint: string) {
  const result = await runToolContract(tool, input);
  const [block] = result.content;
  if (block?.type !== 'text') throw new Error('Expected one text block');
  expect(result.isError, block.text).toBe(true);
  expect(result.structuredContent).toMatchObject({
    error: { code, data: { reason, recovery: { hint: expect.stringContaining(hint) } } },
  });
  expect(block.text).toContain(hint);
}

it.each([
  ['types', '  DELÉGADA ', { label: 'Lei Delegada', sigla: 'LDL' }],
  ['publications', ' pub ', { sigla: 'PUB', version: 'as_published' }],
  ['actions', '17696482', { label: 'Veto de Parte do Texto', code: '17696482' }],
  ['relations', 'alteraÇÃo provisória', { label: 'Declaração de Alteração Provisória' }],
  ['actions', 'REVOGACAO', { label: 'Revogação', changes_text: true }],
  ['actions', '120', { label: 'Supressão', changes_text: true }],
  ['actions', '197', { label: 'Revigoração de Parte do Texto', changes_text: true }],
] as const)('filters %s using %s without changing row data', async (topic, query, row) => {
  const result = await call({ topic, query });
  expect(result.rows).toEqual(expect.arrayContaining([expect.objectContaining(row)]));
  expect(result.notices).toEqual([]);
});

it('paginates filtered rows in source order with normalized query identity', async () => {
  const input = { topic: 'actions', query: ' véto ', limit: 1 } as const;
  const first = await call(input);
  expect(first).toMatchObject({
    total: 3,
    rows: [{ code: '17651076', label: 'Veto' }],
    next_offset: 1,
    page_token: expect.any(String),
  });
  const next = { ...input, query: 'VETO', offset: 1, page_token: first.page_token };
  expect(await call(next)).toMatchObject({
    rows: [{ code: '33107495' }],
    next_offset: 2,
  });
  expect(await call({ ...next, offset: 2 })).toMatchObject({
    rows: [{ code: '17696482' }],
    truncated: false,
  });
  expect(await call({ ...next, offset: 9 })).toMatchObject({ total: 3, rows: [], notices: [] });
  await failure(
    { ...next, query: 'vet' },
    JsonRpcErrorCode.Conflict,
    'page_changed',
    'without page_token',
  );
  await failure(
    { ...next, query: undefined },
    JsonRpcErrorCode.Conflict,
    'page_changed',
    'without page_token',
  );
});

it('distinguishes an unmatched query from an invalid query', async () => {
  expect(await call({ topic: 'types', query: 'invented.zzz', limit: 201 })).toMatchObject({
    total: 0,
    limit: 200,
    rows: [],
    notices: [
      expect.stringMatching(/broaden or remove/i),
      expect.stringMatching(/maximum page size/i),
    ],
  });
  for (const input of [
    { query: 'veto' },
    { topic: 'overview', query: 'veto' },
    { topic: 'types', query: ' ' },
  ] as const)
    await failure(
      input,
      JsonRpcErrorCode.InvalidParams,
      'invalid_reference_query',
      'types, publications, relations, or actions',
    );
  expect(await call({})).toMatchObject({ topic: 'overview', rows: [], notices: [] });
});

it('filters a persisted live snapshot and rejects a bundle token after refresh', async () => {
  const bundle = await call({ topic: 'actions', query: 'veto', limit: 1 });
  const observed_at = '2100-01-01T00:00:00.000Z';
  await writeFile(
    join(dir, 'reference.json'),
    JSON.stringify({
      ...bundledReference,
      source: 'live',
      observed_at,
      actions: [
        {
          code: '792',
          label: 'Veto de teste',
          iri: 'https://example.test/792',
          instantiable: true,
        },
      ],
    }),
  );
  expect(await call({ topic: 'actions', query: 'VETO' })).toMatchObject({
    snapshot: { source: 'live', observed_at },
    total: 1,
    rows: [{ label: 'Veto de teste', changes_text: false }],
  });
  await failure(
    { topic: 'actions', query: 'veto', offset: 1, page_token: bundle.page_token },
    JsonRpcErrorCode.Conflict,
    'page_changed',
    'without page_token',
  );
});
