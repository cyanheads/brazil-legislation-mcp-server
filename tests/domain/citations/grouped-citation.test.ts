/** @fileoverview Grouped article selectors through citation lookup's MCP boundary. */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { expect, it, vi } from 'vitest';

it('returns the same canonical provision for grouped and ungrouped citations', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'brlaw-grouped-citation-'));
  vi.stubEnv('BRLAW_DATA_DIR', directory);
  const { mirror } = await import('@/services/mirror/mirror.js');
  try {
    const fetchUpstream = vi.fn(async () =>
      Response.json({
        DetalheDocumento: {
          documentos: {
            documento: {
              id: '552282',
              identificacao: {
                tipo: 'LEI-n',
                descricao: 'Lei Numerada',
                numero: '10406',
                norma: 'LEI-10406-2002-01-10',
                normaNome: 'Lei nº 10.406 de 10/01/2002',
                dataassinatura: '10/01/2002',
              },
            },
          },
        },
      }),
    );
    vi.stubGlobal('fetch', fetchUpstream);
    const { lookupCitation } = await import(
      '@/mcp-server/tools/definitions/lookup-citation.tool.js'
    );
    const result = await runToolContract(lookupCitation, {
      citations: ['Lei 10.406/2002, Art. 1.052', 'Lei 10.406/2002, Art. 1052'],
    });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({
      results: [
        { status: 'found', provision: 'Art. 1052', norm: { id: '552282' } },
        { status: 'found', provision: 'Art. 1052', norm: { id: '552282' } },
      ],
    });
    const [block] = result.content;
    if (block?.type !== 'text') throw new Error('Expected citation results as JSON text.');
    expect(JSON.parse(block.text)).toEqual(result.structuredContent);
    expect(fetchUpstream).toHaveBeenCalledTimes(1);
  } finally {
    await mirror.close();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await rm(directory, { recursive: true });
  }
});
