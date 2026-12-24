import { defaults, guardedSend, reserve, warning, validLimits } from '@api/services/send-limits';
import { expect, it, vi } from 'vitest';

it('rejects the eleventh attempt within a minute', () => {
  const entries = Array(10).fill({ at: 0, unknown: false });
  expect(() => reserve(entries, defaults, false, 59999)).toThrow('60 segundos');
  expect(reserve(entries, defaults, false, 60000)).toHaveLength(11);
});
it('keeps replies available when unknown quota is exhausted', () => {
  const entries = Array(3).fill({ at: 0, unknown: true });
  expect(() => reserve(entries, defaults, true, 60000)).toThrow('sem contato');
  expect(reserve(entries, defaults, false, 60000)).toHaveLength(4);
  expect(reserve(entries, defaults, true, 86400000)).toHaveLength(1);
});
it('limits replies too over a rolling day', () => {
  expect(() => reserve(Array(200).fill({ at: 0, unknown: false }), defaults, false, 86399999)).toThrow('24 horas');
});
it('validates full limits', () => {
  expect(validLimits(defaults)).toBe(true);
  expect(validLimits({ ...defaults, perDay: -1 })).toBe(false);
});
it.each([401, 403, 440, 429])('stops on %i', (statusCode) =>
  expect(warning({ output: { statusCode } }, 'close')).toBe(String(statusCode)),
);
it('stops on pairing refusal', () => expect(warning(new Error('rate-overlimit'))).toBe('rate-overlimit'));

it('retries a competing reservation and exempts an inbound peer', async () => {
  const row = { sendLimits: { ...defaults, typingMs: 1, unknownPerDay: 0 }, sendRevision: 1 };
  const db = {
    instance: {
      findUniqueOrThrow: vi.fn(async () => row),
      updateMany: vi.fn().mockResolvedValueOnce({ count: 0 }).mockResolvedValue({ count: 1 }),
    },
    inboundPeer: { findUnique: vi.fn(async () => ({ jid: 'peer' })) },
  };
  const socket = { sendPresenceUpdate: vi.fn(async () => undefined) };
  const send = vi.fn(async () => true);
  await guardedSend(db as any, 'inst', socket as any, 'peer', send, vi.fn());
  expect(db.instance.updateMany).toHaveBeenCalledTimes(2);
  expect(db.inboundPeer.findUnique).toHaveBeenCalledWith({
    where: { instanceId_jid: { instanceId: 'inst', jid: 'peer' } },
  });
  expect(socket.sendPresenceUpdate.mock.calls).toEqual([
    ['available'],
    ['composing', 'peer'],
    ['paused', 'peer'],
    ['unavailable'],
  ]);
  expect(send).toHaveBeenCalledTimes(1);
});

it('cancels a queued send when suspended during typing', async () => {
  const db = {
    instance: {
      findUniqueOrThrow: vi
        .fn()
        .mockResolvedValueOnce({ sendLimits: { ...defaults, typingMs: 1 } })
        .mockResolvedValueOnce({})
        .mockResolvedValue({ sendStop: '429' }),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    inboundPeer: { findUnique: vi.fn() },
    $queryRaw: vi.fn(async () => []),
  };
  const send = vi.fn();
  await expect(
    guardedSend(db as any, 'inst', { sendPresenceUpdate: vi.fn(async () => undefined) } as any, 'peer', send, vi.fn()),
  ).rejects.toThrow('suspenso');
  expect(send).not.toHaveBeenCalled();
});

it.each([401, 403, 429])('keeps the socket after HTTP %i', async (statusCode) => {
  const stop = vi.fn();
  const db = { instance: { findUniqueOrThrow: async () => ({}) } };
  const error = { message: 'Failed to fetch stream', output: { statusCode } };
  await expect(
    guardedSend(
      db as any,
      'inst',
      {} as any,
      'peer',
      async () => {
        throw error;
      },
      stop,
    ),
  ).rejects.toBe(error);
  expect(stop).not.toHaveBeenCalled();
});

it.each([401, 403])('ignores a peer refusal %i', (data) => {
  expect(warning({ data, message: 'forbidden' })).toBeUndefined();
  expect(warning({ statusCode: data }, 'whatsapp')).toBeUndefined();
});
it('recognizes a WhatsApp rate response on send and pairing', () => {
  expect(warning({ data: 429 })).toBe('429');
  expect(warning({ output: { statusCode: 429 } }, 'whatsapp')).toBe('429');
});

it('does not reclassify local suspension as another refusal', () => {
  expect(warning(new Error('Envio suspenso: rate-overlimit'))).toBeUndefined();
});
it('keeps existing instances unlimited', async () => {
  const db = { instance: { findUniqueOrThrow: async () => ({ sendLimits: null }) } };
  const send = vi.fn();
  for (let i = 0; i < 50; i++) await guardedSend(db as any, 'inst', {} as any, 'peer', send, vi.fn());
  expect(send).toHaveBeenCalledTimes(50);
});
