// A retry of a status names who asks for it. After a restart Baileys no longer knows who the status was for, so what
// gives it back has to (GHSA-x2pr-g2wh-m7pq).
import { execFileSync } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@api/server.module', () => ({ chatbotController: { emit: vi.fn() } }));

import { BaileysStartupService } from '@api/integrations/channel/whatsapp/whatsapp.baileys.service';

const phone = (n: number) => ['5511', String(900000000 + n)].join('') + '@s.whatsapp.net';
const OWN = phone(0);
const CHOSEN = Array.from({ length: 25 }, (_, i) => phone(i + 1));
const OTHER = phone(99);
const LID_OF_CHOSEN = '100000000000001@lid';

const stored = {
  key: { id: 'STATUS1', remoteJid: 'status@broadcast', fromMe: true },
  message: { conversation: 'for some' },
};

// The cache outlives the service, as Redis does a restart.
function serviceWith(cache: Map<string, unknown>) {
  const service = Object.create(BaileysStartupService.prototype);
  Object.assign(service, {
    instance: { name: 'status-retry' },
    instanceId: 'instance-id',
    logger: { log: vi.fn(), error: vi.fn(), verbose: vi.fn(), warn: vi.fn(), info: vi.fn() },
    localSettings: {},
    baileysCache: { get: async (key: string) => cache.get(key), set: async (k: string, v: unknown) => cache.set(k, v) },
    client: { user: { id: OWN }, sendMessage: vi.fn(async () => ({ key: { id: 'STATUS1' } })) },
    findStoredMessage: vi.fn(async () => stored),
    phoneOfLid: vi.fn(async (lid: string) => (lid === LID_OF_CHOSEN ? CHOSEN[20] : null)),
  });
  return service;
}

const retryOf = (participant?: string) => ({
  id: 'STATUS1',
  remoteJid: 'status@broadcast',
  fromMe: true,
  participant,
});

async function sent() {
  const cache = new Map<string, unknown>();
  const status = { content: { text: 'for some' }, option: { statusJidList: CHOSEN } };
  await serviceWith(cache).sendMessage('status@broadcast', { status });
  return serviceWith(cache);
}

describe('a retry of a status of ours', () => {
  it.each([
    ['one of the first batch', CHOSEN[0]],
    ['one of the last batch, from another of their devices', CHOSEN[24].replace('@', ':7@')],
    ['one of them by their LID', LID_OF_CHOSEN],
    ['our own phone', OWN],
  ])('is answered to %s', async (_, participant) => {
    const service = await sent();

    expect(await service.getMessageForBaileys(retryOf(participant))).toEqual(stored.message);
  });

  it.each([
    ['somebody who was not chosen', OTHER],
    ['a LID of nobody known', '100000000000002@lid'],
  ])('is not answered to %s', async (_, participant) => {
    const service = await sent();

    expect(await service.getMessageForBaileys(retryOf(participant))).toBeUndefined();
  });

  it('is not answered when who it was for is not stored', async () => {
    expect(await serviceWith(new Map()).getMessageForBaileys(retryOf(CHOSEN[0]))).toBeUndefined();
  });

  it.each([
    ['its row says so', { ...stored, status: 'DELETED' }],
    ['its key says so', { ...stored, key: { ...stored.key, deleted: true } }],
  ])('is not answered once it was deleted and %s', async (_, row) => {
    const service = await sent();
    service.findStoredMessage = vi.fn(async () => row);

    expect(await service.getMessageForBaileys(retryOf(CHOSEN[0]))).toBeUndefined();
  });

  it('keeps giving the secret of a vote or a reaction, which names nobody', async () => {
    expect(await serviceWith(new Map()).getMessageForBaileys(retryOf())).toEqual(stored.message);
  });
});

// The real Baileys, apart and against the simulated WhatsApp: it keeps its own record of who got what.
describe('a status that went in batches', () => {
  it('is asked again by anyone it was sent to, and by nobody else', () => {
    const printed = execFileSync(
      process.execPath,
      ['--import', './test/support/simulated-whatsapp.mjs', 'test/support/status-retry.mjs'],
      { env: { PATH: process.env.PATH }, encoding: 'utf8', timeout: 30_000 },
    );

    expect(JSON.parse(printed.trim().split('\n').at(-1)).refused).toEqual(['15550100099@s.whatsapp.net']);
  }, 40_000);
});
