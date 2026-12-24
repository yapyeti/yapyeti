import { guardedSend, isAlbumItem, reserve, validLimits, withFullPace } from '@api/services/send-limits';
import {
  cancelWithCaller,
  clock,
  inOrder,
  kindOf,
  noteIncoming,
  paceDefaults,
  planSend,
  SendRefusedError,
  vary,
} from '@api/services/send-pace';
import { EventEmitter } from 'events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ordered } from '../support/ordered';

const PEER_A = '1001@s.whatsapp.net';
const PEER_B = '1002@s.whatsapp.net';
const original = { ...clock };
let now = 0;
let sequence = 0;

/** Simulated clock: a wait moves the time forward and yields, so competing sends can interleave. */
beforeEach(() => {
  now = 1_700_000_000_000;
  clock.now = () => now;
  clock.sleep = async (ms, signal) => {
    await new Promise((resolve) => setImmediate(resolve));
    if (signal.aborted) throw signal.reason;
    now += ms;
  };
});
afterEach(() => void Object.assign(clock, original));

function setup(pace: Partial<typeof paceDefaults> = {}, stored: any[] = []) {
  const id = 'inst-' + ++sequence;
  const row: any = {
    sendLimits: withFullPace({ perMinute: 60, perDay: 2000, unknownPerDay: 100, typingMs: 3000, pace }),
    sendRevision: 0,
    sendWindow: null,
    sendStop: null,
  };
  const events: Array<{ at: number; type: string; jid?: string; keys?: any[] }> = [];
  const db: any = {
    instance: {
      findUniqueOrThrow: vi.fn(async () => ({ ...row })),
      updateMany: vi.fn(async ({ where, data }) => {
        if (where.sendRevision !== row.sendRevision) return { count: 0 };
        row.sendWindow = data.sendWindow;
        row.sendRevision++;
        return { count: 1 };
      }),
    },
    inboundPeer: { findUnique: vi.fn(async () => ({})) },
    message: { findMany: vi.fn(async () => stored) },
  };
  const typing = vi.fn(async (type: string, jid: string) => void events.push({ at: now, type, jid }));
  // Online status and subscriptions, with the number of events there were by then.
  const presence: Array<[string, number]> = [];
  const socket: any = {
    sendPresenceUpdate: vi.fn(async (type: string, jid?: string) =>
      jid ? typing(type, jid) : void presence.push([type, events.length]),
    ),
    presenceSubscribe: vi.fn(async (jid: string) => void presence.push([jid, events.length])),
    readMessages: vi.fn(async (keys: any[]) => void events.push({ at: now, type: 'read', keys })),
  };
  const send = (jid: string, content: any, transport?: () => Promise<any>) =>
    guardedSend(
      db,
      id,
      socket,
      jid,
      transport ?? (async () => void events.push({ at: now, type: 'sent', jid })),
      vi.fn(),
      false,
      content,
    );
  return { id, row, events, db, socket, typing, presence, send, types: () => events.map((event) => event.type) };
}

const incoming = (jid: string, text = 'hola', id = 'IN') => ({ key: { id, remoteJid: jid, fromMe: false }, message: { conversation: text } }) as any;

describe('plan', () => {
  it('varies inside the limits even for texts beyond the maximum or below the minimum', () => {
    for (const base of [0, 60_000]) {
      const values = Array.from({ length: 50 }, () => vary(base, 1500, 20000, 30));
      expect(Math.min(...values)).toBeGreaterThanOrEqual(1500);
      expect(Math.max(...values)).toBeLessThanOrEqual(20000);
      expect(new Set(values).size).toBeGreaterThan(20);
    }
  });

  it('keeps pauses inside the maximum', () => {
    for (let i = 0; i < 100; i++) {
      const size = { length: 500, audioSeconds: 90, readLength: 0, elapsedMs: 0 };
      const text = planSend(paceDefaults, 'text', size).steps;
      const voice = planSend(paceDefaults, 'voice', size).steps;
      for (const steps of [text, voice]) {
        expect(steps.reduce((sum, step) => sum + step.ms, 0)).toBeLessThanOrEqual(20000);
      }
      expect(text.some((step) => step.state === 'paused')).toBe(true);
      expect(voice.every((step) => step.state === 'recording')).toBe(true);
    }
  });

  it.each([
    [{ text: 'a' }, 'text'],
    [{ text: 'a', edit: {} }, 'silent'],
    [{ delete: {} }, 'silent'],
    [{ react: { text: 'x' } }, 'silent'],
    [{ pollUpdateMessage: {} }, 'silent'],
    [{ audio: Buffer.from(''), ptt: true }, 'voice'],
    [{ forward: { message: { imageMessage: {} } } }, 'short'],
    [{ poll: {} }, 'short'],
    [{ viewOnceMessage: {} }, 'short'],
  ])('classifies %j as %s', (content, kind) => {
    expect(kindOf(PEER_A, content)).toBe(kind);
    expect(kindOf('status@broadcast', content)).toBe('silent');
  });

  it('accepts a partial pace, stores it whole and rejects fixed or unknown values', () => {
    const limits = { perMinute: 10, perDay: 200, unknownPerDay: 3, typingMs: 3000 };
    expect(validLimits({ ...limits, pace: {} })).toBe(true);
    expect(withFullPace({ ...limits, pace: { charsPerSecond: 7 } }).pace).toEqual({ ...paceDefaults, charsPerSecond: 7 });
    for (const pace of [null, [], { other: 1 }, { typingMinMs: 20000 }, { gapMaxMs: 1e9 }, { constructor: 1 }] as any[])
      expect(validLimits({ ...limits, pace })).toBe(false);
  });
});

describe('paced send', () => {
  it('reads, waits, types and sends, in that order', async () => {
    const { send, types, events } = setup({}, [{ ...incoming(PEER_A), messageTimestamp: now / 1000 }]);
    await send(PEER_A, { text: 'respuesta' });
    expect(types()).toEqual(['read', 'composing', 'paused', 'sent']);
    expect(events[1].at - events[0].at).toBeGreaterThanOrEqual(1000);
    expect(events[2].at - events[1].at).toBeGreaterThanOrEqual(1500);
  });

  it('is online and subscribed to the person, by LID, only around the typing', async () => {
    const { send, presence, socket, types } = setup({}, [{ ...incoming(PEER_A), messageTimestamp: now / 1000 }]);
    socket.signalRepository = { lidMapping: { getLIDForPN: async () => '77:3@lid' } };
    await send(PEER_A, { text: 'respuesta' });
    expect(types()).toEqual(['read', 'composing', 'paused', 'sent']);
    expect(presence).toEqual([['available', 1], ['77@lid', 1], ['unavailable', 4]]);
  });

  it('does not subscribe to a group nor go online for a reaction', async () => {
    const { send, presence } = setup();
    await send(PEER_A, { react: { text: 'x' } });
    expect(presence).toEqual([]);
    await send('1203@g.us', { text: 'hola' });
    expect(presence.map(([type]) => type)).toEqual(['available', 'unavailable']);
  });

  it('goes offline when the delivery fails', async () => {
    const { send, presence } = setup();
    await expect(send(PEER_A, { text: 'uno' }, async () => Promise.reject(new Error('closed')))).rejects.toThrow('closed');
    expect(presence.at(-1)[0]).toBe('unavailable');
  });

  it('sends the message even when the online status and the subscription fail', async () => {
    const { send, types, socket, typing } = setup();
    socket.presenceSubscribe.mockRejectedValue(new Error('closed'));
    socket.sendPresenceUpdate.mockImplementation(async (type: string, jid?: string) => {
      if (!jid) throw new Error('closed');
      return typing(type, jid);
    });
    await send(PEER_A, { text: 'uno' });
    expect(types()).toEqual(['composing', 'paused', 'sent']);
  });

  it('never types in two chats at once, not even when a delivery is slower than planned', async () => {
    const { send, events } = setup();
    const slow = async () => {
      await clock.sleep(20_000, new AbortController().signal);
      events.push({ at: now, type: 'sent', jid: PEER_A });
    };
    await Promise.all([send(PEER_A, { text: 'uno' }, slow), send(PEER_B, { text: 'dos' }), send(PEER_A, { text: 'tres' })]);
    let owner: string | undefined;
    for (const { type, jid } of events) {
      if (type === 'composing') {
        expect(owner ?? jid).toBe(jid);
        owner = jid;
      }
      if (type === 'sent') {
        expect(owner).toBe(jid);
        owner = undefined;
      }
    }
    const firstSent = events.find((event) => event.type === 'sent').at;
    const secondTyping = events.find((event) => event.type === 'composing' && event.jid === PEER_B).at;
    expect(secondTyping - firstSent).toBeGreaterThanOrEqual(1000);
  });

  it('counts the time since the message arrived as reading', async () => {
    const { id, send, events, socket } = setup();
    await send(PEER_B, { text: 'abre' });
    noteIncoming(id, [incoming(PEER_A, 'x'.repeat(200))]);
    now += 60_000;
    events.length = 0;
    await send(PEER_A, { text: 'tarde' });
    expect(socket.readMessages).toHaveBeenCalledTimes(1);
    expect(events[1].at - events[0].at).toBeLessThanOrEqual(600);
  });

  it('marks as read by either address, once, and does not wait to read again', async () => {
    const { id, send, socket } = setup();
    await send(PEER_B, { text: 'abre' });
    const message = incoming('77@lid', 'hola', 'IN-LID');
    message.key.remoteJidAlt = PEER_A;
    noteIncoming(id, [message]);
    await send(PEER_A, { text: 'uno' });
    await send(PEER_A, { text: 'dos' });
    expect(socket.readMessages.mock.calls).toEqual([[[message.key]]]);
  });

  it('after a restart reads only what arrived since our last message', async () => {
    const own = { key: { id: 'OWN', remoteJid: PEER_A, fromMe: true }, message: { conversation: 'yo' }, messageTimestamp: 2 };
    const stored = [
      { ...incoming(PEER_A, 'b', 'IN-2'), messageTimestamp: 4 },
      { ...incoming(PEER_A, 'a', 'IN-1'), messageTimestamp: 3 },
      own,
      { ...incoming(PEER_A, 'z', 'OLD'), messageTimestamp: 1 },
    ];
    const { send, socket } = setup({}, stored);
    await send(PEER_A, { text: 'uno' });
    expect(socket.readMessages.mock.calls[0][0].map((key: any) => key.id)).toEqual(['IN-1', 'IN-2']);
  });

  it('after a restart reads what arrived in the same second as our last message, after it', async () => {
    const at = { messageTimestamp: 2 };
    const own = { id: '2', key: { id: 'OWN', remoteJid: PEER_A, fromMe: true }, message: { conversation: 'yo' }, ...at };
    const stored = [
      own,
      { id: '1', ...incoming(PEER_A, 'a', 'BEFORE'), ...at },
      { id: '3', ...incoming(PEER_A, 'b', 'AFTER'), ...at },
    ];
    const { db, send, socket } = setup();
    db.message.findMany.mockImplementation(async ({ orderBy }: any) => ordered(stored, orderBy));
    await send(PEER_A, { text: 'uno' });
    expect(socket.readMessages.mock.calls[0]?.[0].map((key: any) => key.id)).toEqual(['AFTER']);
  });

  it('sends reactions without typing, even when the read receipt fails', async () => {
    const { send, types, socket } = setup({}, [{ ...incoming(PEER_A), messageTimestamp: 1 }]);
    socket.readMessages.mockRejectedValue(new Error('timeout'));
    await send(PEER_A, { react: { text: 'x' } });
    expect(types()).toEqual(['sent']);
  });

  it('refuses the queue beyond its maximum without spending quota, and says when to retry', async () => {
    const { send, row } = setup({ maxQueueMs: 5000 });
    const request = (n: number) =>
      cancelWithCaller({} as any, () => send(`${n}@s.whatsapp.net`, { text: 'x'.repeat(200) }));
    const results = await Promise.allSettled([1, 2, 3].map(request));
    expect(results.map((result) => result.status)).toEqual(['fulfilled', 'rejected', 'rejected']);
    const { reason } = results[1] as PromiseRejectedResult;
    expect(reason).toBeInstanceOf(SendRefusedError);
    expect(reason).toMatchObject({ status: 429, message: 'Fila de envio cheia' });
    expect(reason.retryAfter).toBeGreaterThan(5);
    expect(row.sendWindow).toHaveLength(1);
  });

  it.each([true, false])('makes a bot wait instead of losing its reply to the queue or minute quota (pace %s)', async (paced) => {
    const { send, row, types } = setup({ maxQueueMs: 0 });
    if (!paced) delete row.sendLimits.pace;
    row.sendLimits.perMinute = 2;
    await Promise.all([1, 2, 3, 4].map((n) => send(`${n}@s.whatsapp.net`, { text: 'ok' })));
    expect(types().filter((type) => type === 'sent')).toHaveLength(4);
  });

  it('frees the lane after a failed delivery and after a suspension while typing', async () => {
    const { send, row, typing, events } = setup();
    await expect(send(PEER_A, { text: 'uno' }, async () => Promise.reject(new Error('closed')))).rejects.toThrow('closed');
    typing.mockImplementationOnce(async () => void (row.sendStop = '429'));
    await expect(send(PEER_A, { text: 'dos' })).rejects.toThrow('suspenso');
    row.sendStop = null;
    await send(PEER_B, { text: 'tres' });
    expect(events.at(-1)).toMatchObject({ type: 'sent', jid: PEER_B });
  });

  it('does not deliver when the caller hangs up while it waits', async () => {
    const { send, types, typing, presence } = setup();
    const response: any = Object.assign(new EventEmitter(), { writableEnded: false });
    typing.mockImplementationOnce(async () => void response.emit('close'));
    const request = cancelWithCaller({ res: response } as any, () => send(PEER_A, { text: 'uno' }));
    await expect(request).rejects.toThrow('encerrou a conexão');
    expect(types()).toEqual(['paused']);
    expect(presence.at(-1)[0]).toBe('unavailable');
    await send(PEER_B, { text: 'dos' });
    expect(types().at(-1)).toBe('sent');
  });

  it('cancels when the connection was already closed before the send', async () => {
    const { send, types } = setup();
    const response: any = Object.assign(new EventEmitter(), { writableEnded: false, destroyed: true });
    await expect(
      cancelWithCaller({ res: response } as any, () => send(PEER_A, { text: 'uno' })),
    ).rejects.toThrow('encerrou a conexão');
    expect(types()).toEqual([]);
  });

  it('delivers without limits even if the caller is gone, as before', async () => {
    const { send, types, row } = setup();
    row.sendLimits = null;
    const response: any = Object.assign(new EventEmitter(), { writableEnded: false });
    await cancelWithCaller({ res: response } as any, async () => {
      response.emit('close');
      await send(PEER_A, { text: 'uno' });
    });
    expect(types()).toEqual(['sent']);
  });

  it('replies when the read receipt never answers', async () => {
    const { send, types, socket } = setup({}, [{ ...incoming(PEER_A), messageTimestamp: 1 }]);
    socket.readMessages.mockReturnValue(new Promise(() => undefined));
    await send(PEER_A, { text: 'uno' });
    expect(types()).toEqual(['composing', 'paused', 'sent']);
  }, 10_000);
});

it('counts an album as one send', async () => {
  expect(isAlbumItem({ album: { expectedImageCount: 2 } })).toBe(false);
  expect(isAlbumItem({ image: {}, albumParentKey: { id: 'A' } })).toBe(true);
  expect(isAlbumItem({ text: 'x', edit: {}, albumParentKey: { id: 'A' } })).toBe(false);
  expect(isAlbumItem({ image: {}, association: { type: 'MEDIA_ALBUM' } })).toBe(true);
});

it('does not treat a channel as a stranger', async () => {
  const { db, send, row } = setup();
  db.inboundPeer.findUnique.mockResolvedValue(null);
  await send('123@newsletter', { text: 'aviso' });
  expect(row.sendWindow).toEqual([expect.objectContaining({ unknown: false })]);
});

it('says when the quota frees', () => {
  const limits = { perMinute: 2, perDay: 200, unknownPerDay: 3, typingMs: 3000 };
  const entries = [0, 10_000, 20_000].map((at) => ({ at, unknown: false }));
  try {
    reserve(entries, limits, false, 30_000);
    expect.unreachable();
  } catch (error) {
    expect(error).toMatchObject({ status: 429, retryAfter: 40 });
  }
});

describe('sends to one chat, in order', () => {
  it('lets the next one go when the caller of a stuck one hangs up', async () => {
    const { send, types } = setup();
    const response: any = Object.assign(new EventEmitter(), { destroyed: false, writableEnded: false });
    void cancelWithCaller({ res: response } as any, () => inOrder('chat', () => new Promise(() => undefined)));
    const next = inOrder('chat', () => send(PEER_A, { text: 'next' }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(types()).not.toContain('sent');
    response.emit('close');
    await next;
    expect(types()).toContain('sent');
  });
});
