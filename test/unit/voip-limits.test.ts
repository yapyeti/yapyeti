import { EventEmitter } from 'events';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@api/server.module', () => ({}));

import {
  CallQuota,
  CallSlots,
  DEFAULT_LIMITS,
  isAllowedDestination,
  isAllowedTransfer,
} from '@api/integrations/channel/whatsapp/voip/call-limits';
import { VoipCallService } from '@api/integrations/channel/whatsapp/voip/voip.service';
import { CALL_ID, caught, FakeCall, FakeManager, FakeSocket, ring } from '../fixtures/voip-fakes';

const NUMBER = '34600000000';
const JID = `${NUMBER}@s.whatsapp.net`;
const open = { allowedDestinations: ['*'], maxConcurrentCalls: 5 };

async function setup(options: Record<string, unknown> = {}, limits?: Record<string, unknown>, sock = {}) {
  const manager = new FakeManager();
  let id = 0;
  manager.place.mockImplementation(async (jid: string) => {
    const call = new FakeCall(`CALL${++id}`, jid, 'offering');
    manager.placed.push(call);
    return call;
  });
  const emitted: any[] = [];
  const player = { play: vi.fn(), stop: vi.fn() };
  const voip = new VoipCallService({
    enabled: true,
    recordingsDir: '/nonexistent',
    maxCallSeconds: 300,
    ffmpegPath: 'ffmpeg',
    instanceId: () => 'instance-1',
    loadBackend: async () =>
      ({
        createCallManager: () => manager,
        createAudioPlayer: () => player,
        createPcmResource: () => ({ playbackDuration: 0 }),
      }) as any,
    emit: (event, data) => emitted.push({ event, data }),
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    callSlots: new CallSlots(),
    ...options,
  });
  if (limits) voip.setSettings({ limits });
  voip.attach(sock);
  await vi.waitFor(() => expect(voip.connected).toBe(true));
  return { voip, manager, emitted };
}

describe('allowed destinations', () => {
  it('lets nobody be called by default, and says which limit it was without the whole number', async () => {
    const { voip, manager } = await setup();
    const error = await caught(() => voip.place(JID));
    expect(error).toMatchObject({ status: 403, limit: 'allowedDestinations' });
    expect(error.message).toContain('ending in 0000');
    expect(error.message).not.toContain(NUMBER);
    expect(manager.place).not.toHaveBeenCalled();
  });

  it('takes whole numbers, explicit prefixes and *', () => {
    expect(isAllowedDestination(NUMBER, [NUMBER])).toBe(true);
    expect(isAllowedDestination(`${NUMBER}1`, [NUMBER])).toBe(false);
    expect(isAllowedDestination(NUMBER, ['346*'])).toBe(true);
    expect(isAllowedDestination(NUMBER, ['44*'])).toBe(false);
    expect(isAllowedDestination(NUMBER, ['*'])).toBe(true);
    expect(isAllowedDestination(NUMBER, [])).toBe(false);
    // WhatsApp writes this number without the ninth digit.
    expect(isAllowedDestination('553188887777', ['5531988887777'])).toBe(true);
  });

  it('never calls a group, a channel or an address that hides its number', async () => {
    const { voip, manager } = await setup({}, open);
    for (const jid of ['1203630000@g.us', '1203630000@newsletter', 'status@broadcast', '1000000001@lid', 'x@y']) {
      expect(await caught(() => voip.place(jid))).toMatchObject({ status: 403 });
    }
    expect(manager.place).not.toHaveBeenCalled();
  });

  it('checks the real number behind a LID', async () => {
    const confirmedNumber = vi.fn(async () => NUMBER);
    const { voip, manager } = await setup({ confirmedNumber }, { allowedDestinations: ['44*'] });
    expect(await caught(() => voip.place('1000000001@lid'))).toMatchObject({ status: 403 });
    voip.setSettings({ limits: { allowedDestinations: [NUMBER] } });
    await voip.place('1000000001@lid');
    expect(manager.place).toHaveBeenCalledWith('1000000001@lid');
  });
});

describe('call limits', () => {
  it('allows one call at a time by default, also when two come together', async () => {
    const { voip, manager } = await setup({}, { allowedDestinations: ['*'] });
    const results = await Promise.allSettled([voip.place(JID), voip.place(JID)]);
    expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(results.find((result) => result.status === 'rejected')).toMatchObject({
      reason: { status: 429, limit: 'maxConcurrentCalls' },
    });
    await manager.placed[0].hangup();
    await voip.place(JID);
    expect(manager.place).toHaveBeenCalledTimes(2);
  });

  it('shares the total of the server among instances', async () => {
    const shared = { callSlots: new CallSlots(), maxTotalCalls: 2 };
    const first = await setup(shared, open);
    const second = await setup(shared, open);
    await first.voip.place(JID);
    await second.voip.place(JID);
    expect(await caught(() => second.voip.place(JID))).toMatchObject({ status: 429, limit: 'maxTotalCalls' });
    await first.manager.placed[0].hangup();
    await second.voip.place(JID);
  });

  it('counts the calls of a rolling day, says when to try again and keeps the count across restarts', async () => {
    const row: any = { config: {}, limits: { ...open, maxCallsPerDay: 2 } };
    const settingsStore = {
      read: async () => row,
      write: vi.fn(),
      saveAttempts: vi.fn(),
      saveCalls: vi.fn(async (_id: string, calls: any[]) => void (row.calls = calls)),
    };
    const first = await setup({ settingsStore });
    await first.voip.place(JID);
    await first.voip.place(JID);
    const restarted = await setup({ settingsStore });
    const error = await caught(() => restarted.voip.place(JID));
    expect(error).toMatchObject({ status: 429, limit: 'maxCallsPerDay' });
    expect(error.retryAfter).toBeGreaterThan(86_000);
    expect(restarted.voip.status()).toMatchObject({ callsLastDay: { placed: 2, answered: 0 } });

    // As a development version saved them.
    row.calls = row.calls.map(({ time }) => time);
    const older = await setup({ settingsStore });
    expect(await caught(() => older.voip.place(JID))).toMatchObject({ status: 429, limit: 'maxCallsPerDay' });

    row.calls = row.calls.map((time) => ({ time: time - 86_400_000 }));
    const nextDay = await setup({ settingsStore });
    await nextDay.voip.place(JID);
  });

  it('does not dial when the count cannot be saved or the limits cannot be read', async () => {
    const down = async () => {
      throw new Error('database down');
    };
    const store = { read: async () => ({ config: {}, limits: open }), write: vi.fn(), saveAttempts: vi.fn() };
    const unsaved = await setup({ settingsStore: { ...store, saveCalls: down } });
    expect(await caught(() => unsaved.voip.place(JID))).toMatchObject({ status: 400, message: [expect.any(String)] });
    expect(unsaved.manager.place).not.toHaveBeenCalled();
    // The place is given back.
    expect(unsaved.voip.status()).toMatchObject({ callsLastDay: { placed: 0 } });

    const unread = await setup({ settingsStore: { ...store, read: down } });
    expect(await caught(() => unread.voip.place(JID))).toMatchObject({ status: 400 });
    expect(unread.manager.place).not.toHaveBeenCalled();
  });

  it('hangs up at the limit of the instance, and never later than the one of the server', async () => {
    const { voip, manager } = await setup({}, { ...open, maxCallSeconds: 20 });
    vi.useFakeTimers();
    try {
      await voip.place(JID, { maxDurationSeconds: 300 });
      await vi.advanceTimersByTimeAsync(19_999);
      expect(manager.placed[0].hangup).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(manager.placed[0].hangup).toHaveBeenCalledOnce();
      voip.setSettings({ limits: { maxCallSeconds: 3_600 } });
      expect((voip.status() as any).settings.limits.maxCallSeconds).toBe(300);
    } finally {
      vi.useRealTimers();
    }
  });

  it('gives the place back even if the engine cannot hang up', async () => {
    const { voip, manager } = await setup({}, { allowedDestinations: ['*'], maxCallSeconds: 10 });
    vi.useFakeTimers();
    try {
      await voip.place(JID);
      manager.placed[0].hangup.mockImplementation(() => new Promise(() => undefined));
      await vi.advanceTimersByTimeAsync(15_000);
      expect(voip.status('CALL1')).toMatchObject({ status: 'ended' });
      await voip.place(JID);
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves a call ringing when answering it would break a limit', async () => {
    const { voip, manager, emitted } = await setup({}, { maxAnswersPerDay: 0 });
    voip.setSettings({ autoAnswer: true, autoAnswerMode: 'all', autoAnswerDelayMs: 0 });
    const { incoming } = ring(manager);
    await vi.waitFor(() => expect(emitted.map(({ event }) => event)).toContain('voip.error'));
    expect(emitted.at(-1).data.error).toContain('maxAnswersPerDay');
    expect(incoming.accept).not.toHaveBeenCalled();
    expect(incoming.reject).not.toHaveBeenCalled();
    expect(await caught(() => voip.accept(CALL_ID))).toMatchObject({ status: 429 });
  });

  it('does not count a call nobody answered for the day; hanging up meanwhile only uses up an attempt of the caller', async () => {
    const sockets: FakeSocket[] = [];
    const { voip, manager } = await setup({
      bridgeUrl: 'ws://bridge:8095/call',
      openBridge: (url: string, headers: Record<string, string>) => {
        sockets.push(new FakeSocket(url, headers));
        return sockets.at(-1);
      },
    });
    voip.setSettings({ autoAnswer: true, autoAnswerMode: 'all', autoAnswerDelayMs: 0, bridge: true });
    ring(manager);
    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    expect(voip.status()).toMatchObject({ callsLastDay: { answered: 1 } });
    sockets[0].emit('error', { message: 'connection refused' });
    await vi.waitFor(() => expect(voip.status()).toMatchObject({ callsLastDay: { answered: 0 } }));
    expect((voip as any).attempts).toHaveLength(0);

    const other = new FakeCall('OTHER', JID, 'connecting');
    const incoming = { id: 'OTHER', from: JID, accept: vi.fn(async () => other), reject: vi.fn(), isGroup: false };
    manager.ringing.set('OTHER', incoming);
    manager.emit('incoming', incoming);
    await vi.waitFor(() => expect(sockets).toHaveLength(2));
    manager.emit('missed', 'OTHER', 'remote', {});
    await vi.waitFor(() => expect(sockets[1].close).toHaveBeenCalled());
    await vi.waitFor(() => expect(voip.status()).toMatchObject({ callsLastDay: { answered: 0 } }));
    expect((voip as any).attempts).toHaveLength(1);
  });

  it('gives the place back when the caller gives up during the answer and the engine cannot hang up', async () => {
    const { voip, manager } = await setup({}, { maxConcurrentCalls: 1 });
    const { incoming, answered } = ring(manager);
    answered.hangup.mockImplementation(() => new Promise(() => undefined));
    incoming.accept.mockImplementation(async () => {
      manager.emit('missed', CALL_ID, 'remote', {});
      return answered;
    });
    vi.useFakeTimers();
    try {
      const accepting = caught(() => voip.accept(CALL_ID));
      await vi.advanceTimersByTimeAsync(6_000);
      expect(await accepting).toMatchObject({ status: 404 });
    } finally {
      vi.useRealTimers();
    }
    expect((voip as any).quota.inProgress).toBe(0);
  });

  it('refuses to call while WhatsApp is disconnected, without using up the day or the connector', async () => {
    let state = 'open';
    const ev = new EventEmitter();
    const openBridge = vi.fn();
    const options = { whatsappOpen: () => state === 'open', bridgeUrl: 'ws://bridge:8095/call', openBridge };
    const { voip, manager, emitted } = await setup(options, open, { ev });
    await voip.place(JID);

    // The session closes while a second call is being dialled.
    let fail: (error: Error) => void;
    manager.place.mockImplementationOnce(() => new Promise((_resolve, reject) => (fail = reject)));
    const dialling = caught(() => voip.place(JID));
    await vi.waitFor(() => expect(fail).toBeDefined());
    state = 'close';
    ev.emit('connection.update', { connection: 'close' });
    fail(new Error('CallManager was destroyed'));
    await dialling;

    expect(voip.connected).toBe(false);
    expect(voip.status('CALL1')).toMatchObject({ status: 'ended', endReason: { by: 'connection' } });
    expect(emitted.map(({ event }) => event)).toContain('voip.ended');
    for (let i = 0; i < 60; i++) {
      expect(await caught(() => voip.place(JID, { bridge: true }))).toMatchObject({ status: 400 });
    }
    // On the new socket too, until WhatsApp opens the session.
    voip.attach({});
    await vi.waitFor(() => expect((voip as any).manager).toBeDefined());
    expect(await caught(() => voip.place(JID, { bridge: true }))).toMatchObject({ status: 400 });
    expect(openBridge).not.toHaveBeenCalled();
    expect(voip.status()).toMatchObject({ callsLastDay: { placed: 1 } });
    state = 'open';
    await voip.place(JID);
  });

  it('gives the day back when an automatic answer cannot be saved', async () => {
    const store = { read: async () => ({ config: {}, limits: open }), write: vi.fn(), saveCalls: vi.fn() };
    const saveAttempts = vi.fn(async () => Promise.reject(new Error('database down')));
    const { voip, manager } = await setup({ settingsStore: { ...store, saveAttempts } });
    await voip.restoreSettings();
    voip.setSettings({ autoAnswer: true, autoAnswerMode: 'all', autoAnswerDelayMs: 0 });
    const { incoming } = ring(manager);
    await vi.waitFor(() => expect(saveAttempts).toHaveBeenCalled());
    await vi.waitFor(() => expect(voip.status()).toMatchObject({ callsLastDay: { answered: 0 } }));
    expect((voip as any).attempts).toHaveLength(0);
    expect(incoming.accept).not.toHaveBeenCalled();
  });

  it('does not use up the attempts of the caller when the call cannot be saved', async () => {
    const saveAttempts = vi.fn();
    const saveCalls = vi.fn(async () => Promise.reject(new Error('database down')));
    const store = { read: async () => ({ config: {}, limits: open }), write: vi.fn(), saveAttempts, saveCalls };
    const { voip, manager } = await setup({ settingsStore: store });
    await voip.restoreSettings();
    voip.setSettings({ autoAnswer: true, autoAnswerMode: 'all', autoAnswerDelayMs: 0 });
    const { incoming } = ring(manager);
    await vi.waitFor(() => expect(saveAttempts).toHaveBeenCalledTimes(2));
    expect(saveAttempts).toHaveBeenLastCalledWith(expect.anything(), []);
    expect(incoming.accept).not.toHaveBeenCalled();

    // Not even if the caller hangs up while the database fails.
    saveCalls.mockImplementationOnce(async () => {
      manager.emit('missed', CALL_ID, 'remote', {});
      throw new Error('database down');
    });
    ring(manager);
    await vi.waitFor(() => expect(saveAttempts).toHaveBeenCalledTimes(4));
    expect(saveAttempts).toHaveBeenLastCalledWith(expect.anything(), []);

    // Nor if WhatsApp disconnects.
    (voip as any).entries.clear();
    saveCalls.mockImplementationOnce(async () => voip.detach());
    ring(manager);
    await vi.waitFor(() => expect(saveAttempts).toHaveBeenCalledTimes(6));
    expect(saveAttempts).toHaveBeenLastCalledWith(expect.anything(), []);
  });

  it('does not open the connector for a call that ended while its number was looked up', async () => {
    let found: (number: string) => void;
    let state = 'open';
    const openBridge = vi.fn();
    const { voip, manager } = await setup({
      bridgeUrl: 'ws://bridge:8095/call',
      openBridge,
      whatsappOpen: () => state === 'open',
      confirmedNumber: () => new Promise<string>((resolve) => (found = resolve)),
    }, open);
    ring(manager);
    const accepting = caught(() => voip.accept(CALL_ID, { bridge: true }));
    await vi.waitFor(() => expect(found).toBeDefined());
    manager.ringing.delete(CALL_ID);
    manager.emit('missed', CALL_ID, 'remote', {});
    found('34600000000');
    expect(await accepting).toMatchObject({ status: 404 });

    found = undefined;
    const placing = caught(() => voip.place('111@lid', { bridge: true }));
    await vi.waitFor(() => expect(found).toBeDefined());
    state = 'close';
    found('34600000000');
    expect(await placing).toMatchObject({ status: 400 });
    expect(openBridge).not.toHaveBeenCalled();
    expect(voip.status()).toMatchObject({ callsLastDay: { placed: 0, answered: 0 } });
  });

  it.each([
    ['by LID before its number is known, and by phone later', ['111@lid', JID]],
    ['by phone before its LID is known, and by LID later', [JID, '111@lid']],
  ])('counts one person once: %s', async (_name, [first, second]) => {
    let known = false;
    const { voip, manager } = await setup(
      {
        confirmedNumber: async (from: string) => (known || from === JID ? '34600000000' : undefined),
        confirmedLid: async () => (known ? '111@lid' : undefined),
      },
      { ...open, maxAnswersPerCaller: 2 },
    );
    const answer = async (from: string) => {
      const { incoming, answered } = ring(manager);
      Object.assign(incoming, { from });
      (voip as any).entries.clear();
      await voip.accept(CALL_ID);
      await answered.hangup();
    };
    await answer(first);
    known = true;
    await answer(second);
    for (const from of [first, second]) {
      expect(await caught(() => answer(from))).toMatchObject({ limit: 'maxAnswersPerCaller' });
    }
    const hourly = async (from: string) => (voip as any).reserveAnswer(from, await (voip as any).identify(from));
    known = false;
    expect(await hourly(first)).toBeDefined();
    known = true;
    expect([await hourly(second), await hourly(first)].every(Boolean)).toBe(true);
    expect(await hourly(second)).toBeUndefined();
  });

  it('closes a call that the engine could not reject and has forgotten', async () => {
    const { voip, manager } = await setup();
    const { incoming } = ring(manager);
    incoming.reject.mockImplementation(async () => {
      manager.ringing.delete(CALL_ID);
      throw new Error('engine failure');
    });
    expect(await caught(() => voip.reject(CALL_ID))).toMatchObject({ message: 'engine failure' });
    expect(voip.status(CALL_ID)).toMatchObject({ status: 'failed', error: 'not rejected: engine failure' });
  });

  it('closes a ringing call when WhatsApp disconnects or the engine fails to answer', async () => {
    const ev = new EventEmitter();
    const { voip, manager, emitted } = await setup({}, open, { ev });
    const { incoming } = ring(manager);
    incoming.accept.mockRejectedValue(new Error('engine failure'));
    expect(await caught(() => voip.accept(CALL_ID))).toMatchObject({ message: 'engine failure' });
    expect(voip.status(CALL_ID)).toMatchObject({ status: 'failed', error: 'not answered: engine failure' });

    manager.emit('incoming', { ...incoming, id: 'RINGING' });
    ev.emit('connection.update', { connection: 'close' });
    expect(voip.status('RINGING')).toMatchObject({ status: 'ended', endReason: { by: 'connection' } });
    expect(emitted.filter(({ event }) => event === 'voip.ended')).toHaveLength(2);
  });

  it('ignores the old socket closing after a reconnection', async () => {
    const ev = new EventEmitter();
    const { voip } = await setup({}, open, { ev });
    voip.attach({});
    await vi.waitFor(() => expect(voip.connected).toBe(true));
    ev.emit('connection.update', { connection: 'close' });
    expect(voip.connected).toBe(true);
  });

  it('never lets callers use up the calls to be placed, nor one person the calls to be answered', async () => {
    const other = '34611111111@s.whatsapp.net';
    const { voip, manager } = await setup(
      { confirmedNumber: async (from: string) => (from.startsWith('99') ? NUMBER : undefined) },
      { allowedDestinations: ['*'], maxCallsPerDay: 1, maxAnswersPerDay: 4, maxAnswersPerCaller: 3 },
    );
    const answer = async (id: string, from: string) => {
      const call = new FakeCall(id, from, 'connecting');
      manager.ringing.set(id, { id, from, accept: async () => call });
      await voip.accept(id);
      await call.hangup();
    };
    // The same person on two devices, and on the address that hides their number.
    await answer('A1', JID);
    await answer('A2', JID.replace('@', ':7@'));
    await answer('A3', '99@lid');
    const error = await caught(() => answer('A4', JID));
    expect(error).toMatchObject({ status: 429, limit: 'maxAnswersPerCaller' });
    expect(error.retryAfter).toBeGreaterThan(86_000);
    await answer('B1', other);
    expect(await caught(() => answer('B2', other))).toMatchObject({ status: 429, limit: 'maxAnswersPerDay' });

    await voip.place(JID);
    await manager.placed[0].hangup();
    expect(await caught(() => voip.place(JID))).toMatchObject({ status: 429, limit: 'maxCallsPerDay' });
    expect(voip.status()).toMatchObject({ callsLastDay: { placed: 1, answered: 4 } });
    expect(JSON.stringify((voip as any).quota.lastDay)).not.toContain(NUMBER);
  });

  it('gives a slot back only once', () => {
    const slots = new CallSlots();
    const quota = new CallQuota(1, slots);
    const reservation = quota.reserve(DEFAULT_LIMITS);
    reservation.release();
    reservation.release();
    quota.reserve(DEFAULT_LIMITS);
    expect(slots.take(1)).toBeUndefined();
  });
});

describe('transfer limits', () => {
  const person = { id: 'person', also: 'lid-of-person' };

  it('only takes whole numbers of the same type', () => {
    const list = [{ type: 'whatsapp', number: NUMBER }] as const;
    expect(isAllowedTransfer({ type: 'whatsapp', number: NUMBER }, [...list])).toBe(true);
    expect(isAllowedTransfer({ type: 'phone', number: NUMBER }, [...list])).toBe(false);
    expect(isAllowedTransfer({ type: 'whatsapp', number: `${NUMBER}1` }, [...list])).toBe(false);
    expect(isAllowedTransfer({ type: 'whatsapp', number: NUMBER }, DEFAULT_LIMITS.transferDestinations)).toBe(false);
    for (const number of ['*', '346*']) {
      expect(isAllowedTransfer({ type: 'whatsapp', number: NUMBER }, [{ type: 'whatsapp', number }])).toBe(false);
    }
    // WhatsApp writes this number without the ninth digit. A phone line does not.
    const brazil = { long: '5531988887777', short: '553188887777' };
    expect(isAllowedTransfer({ type: 'whatsapp', number: brazil.short }, [{ type: 'whatsapp', number: brazil.long }])).toBe(true);
    expect(isAllowedTransfer({ type: 'phone', number: brazil.short }, [{ type: 'phone', number: brazil.long }])).toBe(false);
  });

  it('counts them apart from the calls, per day and per person, and gives them back', () => {
    const quota = new CallQuota(10, new CallSlots());
    const limits = { ...DEFAULT_LIMITS, maxCallsPerDay: 1, maxAnswersPerDay: 1, maxTransfersPerDay: 3, maxTransfersPerCaller: 2 };
    quota.reserveTransfer(limits, person, true);
    quota.reserveTransfer(limits, { id: 'lid-of-person' }, true);
    const refused = () => quota.reserveTransfer(limits, person, true);
    expect(refused).toThrow(expect.objectContaining({ status: 429, limit: 'maxTransfersPerCaller' }));
    const last = quota.reserveTransfer(limits, { id: 'other' }, true);
    expect(() => quota.reserveTransfer(limits, { id: 'third' }, true)).toThrow(/^maxTransfersPerDay: /);
    last.refund();
    quota.reserveTransfer(limits, { id: 'third' }, true);

    // Neither the calls to be placed nor those to be answered are used up.
    quota.reserve(limits).release();
    quota.reserve(limits, person).release();
    expect(quota.counts).toEqual({ placed: 1, answered: 1, transferred: 3 });

    const restarted = new CallQuota(10, new CallSlots());
    restarted.restore(JSON.parse(JSON.stringify(quota.lastDay)));
    expect(restarted.counts).toEqual(quota.counts);
  });

  it('takes room in the server only for a call placed here, and none in the instance', () => {
    const slots = new CallSlots();
    const quota = new CallQuota(2, slots);
    quota.reserve(DEFAULT_LIMITS);
    quota.reserveTransfer(DEFAULT_LIMITS, person, false);
    const here = quota.reserveTransfer(DEFAULT_LIMITS, person, true);
    expect(() => quota.reserveTransfer(DEFAULT_LIMITS, { id: 'other' }, true)).toThrow(/^maxTotalCalls: /);
    here.release();
    expect(slots.take(2)).toBeDefined();
  });
});
