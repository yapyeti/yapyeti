import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

const resolve = createRequire(__filename).resolve;

describe('call identity isolation', () => {
  it('Baileys call offers have read-only access to the LID map (GHSA-gr39-hf76-ppfv)', () => {
    const dir = dirname(resolve('baileys/package.json'));
    const source = readFileSync(join(dir, 'lib/Socket/messages-recv.js'), 'utf8');
    const handler = source.match(/const handleCall = async \(node\) => \{[\s\S]*?\n    \};/)?.[0];
    expect(handler).toBeDefined();
    // Reject a write anywhere in this handler, regardless of which offer fields reach it.
    const operations = [...handler.matchAll(/lidMapping\.(\w+)\(/g)].map((match) => match[1]);
    expect(operations).not.toContain('storeLIDPNMappings');
    expect(operations.every((op) => ['getPNForLID', 'getLIDForPN'].includes(op))).toBe(true);
    expect(handler.includes('migrateSession(')).toBe(false);
  });

  it('the voice host ignores an unconfirmed phone claim and preserves the existing session', async () => {
    const path = join(dirname(resolve('baileys-voip')), 'baileys-host.js');
    const { createVoipHost } = await import(pathToFileURL(path).href);
    const lid = '111@lid';
    const original = '222@s.whatsapp.net';
    const map = new Map([[lid, original]]);
    const storeLIDPNMappings = vi.fn(async (pairs) => {
      for (const pair of pairs) map.set(pair.lid, pair.pn);
    });
    const migrateSession = vi.fn();
    const host = createVoipHost({ signalRepository: { lidMapping: { storeLIDPNMappings }, migrateSession } }, vi.fn());
    await host.learnIdentity(lid, '333@s.whatsapp.net', false, false);
    expect(map.get(lid)).toBe(original);
    expect(storeLIDPNMappings).not.toHaveBeenCalled();
    expect(migrateSession).not.toHaveBeenCalled();
  });
});
