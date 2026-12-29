import { randomBytes } from 'node:crypto';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';

import { makeCacheableSignalKeyStore, MessageSecretStore } from 'baileys';
import { expect, it } from 'vitest';

// What stays after a collection is what somebody keeps.
setFlagsFromString('--expose-gc');
const collect = runInNewContext('gc') as () => void;
const keptMB = async () => {
  for (let i = 0; i < 3; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    collect();
  }
  return process.memoryUsage().arrayBuffers / 1024 / 1024;
};

/** The small buffers of the rest of a send, that share their memory with whatever is copied meanwhile. */
const restOfASend = () => {
  for (let i = 0; i < 48; i++) Buffer.from('x'.repeat(1000));
};
const MESSAGES = 512;
const keyOf = (n: number) => ({ remoteJid: '15550100002@s.whatsapp.net', fromMe: true, id: `MESSAGE${n}` });
const storeOver = (get: (type: string, ids: string[]) => Promise<any>) =>
  new MessageSecretStore(
    // With the same cache in front as a connection, that keeps what it read for five minutes.
    makeCacheableSignalKeyStore({ get, set: async () => undefined } as any, undefined as any),
    () => '15550100001@s.whatsapp.net',
    undefined as any,
  );

// With the block that they share, 512 secrets keep from 4 MB (blocks of 8 KB) to 32 MB (of 64 KB). Alone, 16 KB.
const LIMIT_MB = 1;

it('the secrets of the last messages keep their 32 bytes, and not the block of memory where they were copied', async () => {
  const store = storeOver(async () => ({}));
  const before = await keptMB();
  const secrets = Array.from({ length: MESSAGES }, () => randomBytes(32).toString('hex'));
  secrets.forEach((secret, n) => {
    restOfASend();
    store.remember(keyOf(n), { messageContextInfo: { messageSecret: Buffer.from(secret, 'hex') } }, 1);
  });
  await store.flush();
  expect((await keptMB()) - before).toBeLessThan(LIMIT_MB);
  for (const n of [0, MESSAGES - 1]) {
    expect(Buffer.from((await store.get(keyOf(n)))!.messageSecret).toString('hex')).toBe(secrets[n]);
  }
});

it('nor when they are read from the database', async () => {
  const stored = randomBytes(32).toString('base64');
  const store = storeOver(async (_type, [id]) => {
    restOfASend();
    return { [id]: { secret: Buffer.from(stored, 'base64'), timestampS: 7 } };
  });
  const before = await keptMB();
  for (let n = 0; n < MESSAGES; n++) await store.get(keyOf(n));
  expect((await keptMB()) - before).toBeLessThan(LIMIT_MB);
  const read = await store.get(keyOf(0));
  expect(read).toMatchObject({ timestampS: 7 });
  expect(Buffer.from(read!.messageSecret).toString('base64')).toBe(stored);
});
