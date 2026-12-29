import { defaults, guardedSend, reserve, warning, validLimits } from '@api/services/send-limits';
import { paceDefaults } from '@api/services/send-pace';
import { describe, expect, it, vi } from 'vitest';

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

describe('stopNewChats', () => {
  const quickPace = {
    ...paceDefaults,
    readMaxMs: 1,
    typingMinMs: 1,
    typingMaxMs: 1,
    shortMinMs: 1,
    shortMaxMs: 1,
    gapMaxMs: 1,
  };
  const stranger = '15550100001@s.whatsapp.net';
  const me = { id: '15550100000:1@s.whatsapp.net', lid: '100000000000001:1@lid' };
  const stop = { reason: 'WhatsApp has restricted the new chats of this account', waitMs: 90_500 };

  /** `known`: who has written before. `token`: who gave this account one. */
  function setup({
    known = [] as string[],
    token = false,
    option = { stopNewChats: true } as object,
    lid = null,
  } = {}) {
    const row = { sendLimits: { ...defaults, typingMs: 1, ...option }, sendRevision: 1, sendWindow: [] };
    const db = {
      instance: { findUniqueOrThrow: async () => row, updateMany: vi.fn(async () => ({ count: 1 })) },
      inboundPeer: { findUnique: async ({ where }: any) => known.includes(where.instanceId_jid.jid) || null },
      $queryRaw: async () => [],
    };
    const entry = { token: Buffer.from('t'), timestamp: Math.floor(Date.now() / 1000) };
    const socket = {
      user: me,
      sendPresenceUpdate: async () => undefined,
      signalRepository: { lidMapping: { getLIDForPN: async () => lid, getPNForLID: async () => null } },
      authState: { keys: { get: async (_: string, [id]: string[]) => (token ? { [id]: entry } : {}) } },
    };
    const send = vi.fn(async () => 'sent');
    const stopSending = vi.fn();
    const newChatsStop = vi.fn(async (_mayAsk: boolean) => stop as typeof stop | undefined);
    const to = (jid: string, continuation = false, content?: object) =>
      guardedSend(db as any, 'inst', socket as any, jid, send, stopSending, continuation, content, newChatsStop);
    return { db, send, stopSending, newChatsStop, to };
  }

  it('is a yes or a no next to the four limits, and nobody has it until they write it', () => {
    expect(validLimits({ ...defaults, stopNewChats: true })).toBe(true);
    expect(validLimits({ ...defaults, stopNewChats: false, pace: {} })).toBe(true);
    expect(validLimits({ ...defaults, stopNewChats: 'yes' as any })).toBe(false);
    expect(validLimits({ ...defaults, another: true } as any)).toBe(false);
    expect(defaults).not.toHaveProperty('stopNewChats');
  });

  it('refuses a message to somebody new while WhatsApp limits the account, without using quota or a turn', async () => {
    const { db, send, stopSending, to } = setup();
    await expect(to(stranger)).rejects.toMatchObject({ status: 429, message: stop.reason, retryAfter: 91 });
    expect(send).not.toHaveBeenCalled();
    expect(db.instance.updateMany).not.toHaveBeenCalled();
    // The rest of the account goes on.
    expect(stopSending).not.toHaveBeenCalled();
  });

  it('gives no Retry-After when nobody knows the end', async () => {
    const { newChatsStop, to } = setup();
    newChatsStop.mockResolvedValue({ ...stop, waitMs: undefined });
    const error = await to(stranger).catch((reason) => reason);
    expect(error.status).toBe(429);
    expect(error.retryAfter).toBeUndefined();
  });

  it.each([
    ['whoever has written before', stranger, { known: [stranger] }],
    [
      'whoever has written before, by their LID',
      stranger,
      { known: ['100000000000002@lid'], lid: '100000000000002@lid' },
    ],
    ['whoever gave this account a token', stranger, { token: true }],
    ['a group', '120363000000000002@g.us', {}],
    ['the own number', '15550100000@s.whatsapp.net', {}],
    ['the own number, by its LID', '100000000000001@lid', {}],
    ['the statuses', 'status@broadcast', {}],
    ['a channel', '120363000000000003@newsletter', {}],
  ])('lets through %s, and does not ask WhatsApp for it', async (_, jid, options) => {
    const { send, newChatsStop, to } = setup(options);
    expect(await to(jid)).toBe('sent');
    expect(send).toHaveBeenCalledTimes(1);
    expect(newChatsStop).not.toHaveBeenCalledWith(true);
  });

  it.each([
    { delete: { id: 'M1' } },
    { text: 'Hello', edit: { id: 'M1' } },
    { react: { text: '👍', key: { id: 'M1' } } },
  ])('lets through what is about a message that is already there: %o', async (content) => {
    expect(await setup().to(stranger, false, content)).toBe('sent');
  });

  it.each([{}, { pace: quickPace }])(
    'refuses it too when WhatsApp limits the account while it waits its turn, and asks only once: %o',
    async (pace) => {
      const { db, send, newChatsStop, to } = setup({ option: { stopNewChats: true, ...pace } });
      newChatsStop.mockResolvedValueOnce(undefined);
      await expect(to(stranger)).rejects.toMatchObject({ status: 429, message: stop.reason });
      expect(send).not.toHaveBeenCalled();
      expect(db.instance.updateMany).toHaveBeenCalledTimes(1);
      expect(newChatsStop.mock.calls.filter(([mayAsk]) => mayAsk)).toHaveLength(1);
    },
  );

  it('lets through the rest of an album that has begun', async () => {
    expect(await setup().to(stranger, true)).toBe('sent');
  });

  it('lets everything through when WhatsApp has said nothing against it', async () => {
    const { newChatsStop, to } = setup();
    newChatsStop.mockResolvedValue(undefined);
    expect(await to(stranger)).toBe('sent');
  });

  it.each([{}, { stopNewChats: false }])('does nothing while it is off: %o', async (option) => {
    const { newChatsStop, to } = setup({ option });
    expect(await to(stranger)).toBe('sent');
    expect(newChatsStop).not.toHaveBeenCalled();
  });
});
