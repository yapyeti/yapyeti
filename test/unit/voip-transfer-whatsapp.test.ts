import { mkdtempSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@api/server.module', () => ({}));

import { BridgeRecording } from '@api/integrations/channel/whatsapp/voip/bridge-recording';
import { CallSlots } from '@api/integrations/channel/whatsapp/voip/call-limits';
import { CALL_ID, caught, FakeCall, FakeSocket, recordingOf, ring } from '../fixtures/voip-fakes';
import { B, C, jid, transferSetup, voice } from '../fixtures/voip-transfer';

const target = { type: 'whatsapp' as const, number: B };
const ask = (socket: FakeSocket, id = 't1') => socket.say({ type: 'transfer', id, target });
const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

/** A on its connector, and B ringing. */
async function ringingB(...args: Parameters<typeof transferSetup>) {
  const all = await transferSetup(...args);
  const { call: a, socket, id } = await all.active();
  ask(socket);
  await settle();
  return { ...all, a, b: all.manager.placed[1], socket, id };
}
type Setup = Awaited<ReturnType<typeof ringingB>>;

describe('a transfer to another WhatsApp', () => {
  it('leaves the two people alone, hearing each other, when the other one answers', async () => {
    const { a, b, socket, id, statuses, said, notices, view, heardBy } = await ringingB();
    expect(b.peer).toBe(jid(B));
    b.move('ringing');
    // Meanwhile the agent and the person go on.
    socket.receive(voice(200, 0x22));
    await vi.advanceTimersByTimeAsync(300);
    expect(heardBy(a)).toEqual(voice(200, 0x22));
    b.move('connecting');
    await vi.advanceTimersByTimeAsync(9_000);
    expect(socket.close).not.toHaveBeenCalled();

    b.move('active');
    const last = [
      { v: 1, type: 'transfer_status', id: 't1', status: 'completed' },
      { v: 1, type: 'ended', by: 'local', reason: 'transferred' },
    ];
    expect(socket.messages.slice(-2)).toEqual(last);
    expect(statuses(socket).map(([, status]) => status)).toEqual(['accepted', 'in_progress', 'completed']);
    expect(said(socket, 'dial')).toEqual([]);
    expect(socket.close).toHaveBeenCalledWith(1000, 'transferred');
    expect(notices().map(({ status }) => status)).toEqual(['accepted', 'in_progress', 'completed']);
    expect(view(id).transfer).toEqual({ transferId: 't1', by: 'connector', target, status: 'completed', legCallId: b.id });
    expect(view(b.id)).toMatchObject({ direction: 'outgoing', transferOf: id });

    const [sent, heardA] = [socket.sent.length, heardBy(a).length];
    a.receiverStream.write(voice(60, 0x33));
    b.receiverStream.write(voice(120, 0x44));
    await vi.advanceTimersByTimeAsync(20);
    expect(heardBy(b)).toEqual(voice(60, 0x33));
    expect(heardBy(a).subarray(heardA)).toEqual(voice(120, 0x44));
    expect(socket.sent).toHaveLength(sent);
    // Nothing that is left of the connector touches the call.
    socket.receive(voice(100, 0x22));
    socket.say({ type: 'hangup' });
    socket.closeFromServer(1000, 'bye');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(heardBy(a)).toHaveLength(heardA + 120 * 32);
    expect([a.status, b.status]).toEqual(['active', 'active']);
  });

  it.each([
    ['the person', (all: Setup) => all.a.move('ended', { by: 'peer', reason: 'terminate' })],
    ['whoever took it', (all: Setup) => all.b.move('ended', { by: 'peer', reason: 'terminate' })],
    ['the API, on the first call', (all: Setup) => all.voip.hangup(all.id)],
    ['the API, on the second', (all: Setup) => all.voip.hangup(all.b.id)],
  ])('ends for both when %s hangs up, and gives every place back', async (_who, hangUp) => {
    const slots = new CallSlots();
    const all = await ringingB({ callSlots: slots, maxTotalCalls: 2 });
    all.b.move('active');
    await hangUp(all);
    await settle();
    expect([all.a.status, all.b.status]).toEqual(['ended', 'ended']);
    expect(all.a.hangup.mock.calls.length + all.b.hangup.mock.calls.length).toBeLessThanOrEqual(2);
    expect(all.emitted.filter(({ event }) => event === 'voip.ended')).toHaveLength(2);
    expect(vi.getTimerCount()).toBe(0);
    expect(slots.take(1)).toBeDefined();
  });

  it.each([
    ['declines', 'declined', (b: FakeCall) => b.decline()],
    ['is busy', 'busy', (b: FakeCall) => b.move('ended', { by: 'peer', reason: 'busy' })],
    ['does not pick up', 'no_answer', () => vi.advanceTimersByTimeAsync(30_000)],
    ['picks up but is never heard', 'unavailable', async (b: FakeCall) => {
      await vi.advanceTimersByTimeAsync(20_000);
      b.move('connecting');
      await vi.advanceTimersByTimeAsync(10_000);
    }],
    ['loses the connection', 'unavailable', (b: FakeCall) => b.move('ended', { by: 'media' })],
  ])('goes on with the connector when the other one %s', async (_what, reason, fail) => {
    const { voip, manager, a, b, socket, id, statuses, view, heardBy } = await ringingB();
    b.move('ringing');
    await fail(b);
    expect(b.status).toBe('ended');
    expect(statuses(socket).at(-1)).toEqual(['t1', 'failed', reason]);
    expect(view(id)).toMatchObject({ status: 'active', transfer: { status: 'failed', reason } });
    socket.receive(voice(200, 0x22));
    await vi.advanceTimersByTimeAsync(300);
    expect(heardBy(a)).toEqual(voice(200, 0x22));

    // It answers after all: too late, and nobody is left on that call.
    b.hangup.mockClear();
    b.move('active');
    expect(b.hangup).toHaveBeenCalledOnce();
    expect(a.status).toBe('active');

    await voip.transfer({ callId: id }, target);
    manager.placed[2].move('active');
    expect(view(id).transfer.status).toBe('completed');
  });

  it.each([
    ['the person hangs up', (a: FakeCall) => a.move('ended', { by: 'peer', reason: 'terminate' })],
    ['the connector hangs up', (_a: FakeCall, socket: FakeSocket) => socket.say({ type: 'hangup' })],
    ['the time runs out', () => vi.advanceTimersByTimeAsync(30_000)],
  ])('hangs up on the other one if %s while it was still being placed', async (_what, end) => {
    const slots = new CallSlots();
    const all = await transferSetup({ callSlots: slots, maxTotalCalls: 2 });
    const { call: a, socket } = await all.active();
    const place = all.manager.place.getMockImplementation();
    let placed: () => void;
    all.manager.place.mockImplementation(async (to) => {
      await new Promise<void>((resolve) => (placed = resolve));
      return place(to);
    });
    ask(socket);
    await settle();
    expect(all.manager.placed).toHaveLength(1);
    socket.receive(voice(1_000));
    await end(a, socket);
    expect(all.notices().at(-1)).toMatchObject({ status: 'failed' });
    placed();
    await settle();
    const b = all.manager.placed[1];
    expect(b.hangup).toHaveBeenCalled();
    expect(all.view(b.id).status).toBe('ended');
    if (a.status !== 'ended') await a.hangup();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(slots.take(1)).toBeDefined();
    expect(all.notices().map(({ status }) => status)).toEqual(['accepted', 'in_progress', 'failed']);
  });

  it('is not completed if the other one answers while the goodbye of the connector is still heard', async () => {
    const { a, b, socket, said, statuses } = await ringingB();
    socket.receive(voice(1_000));
    socket.say({ type: 'hangup' });
    expect(a.status).toBe('active');
    expect(b.hangup).toHaveBeenCalledOnce();
    b.move('active');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(statuses(socket).map(([, status]) => status)).not.toContain('completed');
    expect(said(socket, 'transfer_status').at(-1)).toMatchObject({ reason: 'abandoned' });
    expect([a.status, b.status]).toEqual(['ended', 'ended']);
  });

  it('hangs up on the other one, who is ringing, if the person hangs up', async () => {
    const { a, b, notices } = await ringingB();
    b.move('ringing');
    a.move('ended', { by: 'peer', reason: 'terminate' });
    expect(b.hangup).toHaveBeenCalledOnce();
    expect(notices().at(-1)).toMatchObject({ status: 'failed', reason: 'abandoned' });
  });

  it.each(['connecting', 'active', 'ended'] as const)(
    'does not mix two people when the first is %s while the second is being called',
    async (late) => {
      const { voip, manager, a, b, id, socket, view } = await ringingB();
      // WhatsApp takes a while to hang up.
      b.hangup.mockImplementation(() => new Promise(() => undefined));
      await vi.advanceTimersByTimeAsync(30_000);
      expect(view(id).transfer).toMatchObject({ status: 'failed', reason: 'no_answer' });
      await voip.transfer({ callId: id }, { type: 'whatsapp', number: C });
      const c = manager.placed[2];
      expect(c.peer).toBe(jid(C));
      c.move('ringing');
      b.move(late, late === 'ended' ? { by: 'peer', reason: 'declined' } : undefined);
      // Neither joined, nor given up on, nor in more of a hurry.
      await vi.advanceTimersByTimeAsync(15_000);
      expect(view(id).transfer).toMatchObject({ status: 'in_progress', legCallId: c.id });
      expect(socket.close).not.toHaveBeenCalled();
      c.move('active');
      expect(view(id).transfer).toMatchObject({ status: 'completed', legCallId: c.id });
      if (late !== 'ended') b.move('ended', { by: 'local' });
      expect([a.status, c.status]).toEqual(['active', 'active']);
      a.move('ended', { by: 'peer', reason: 'terminate' });
      expect(c.status).toBe('ended');
    },
  );

  it.each([
    ['placed', 'before the second answers'],
    ['placed', 'after the second answers'],
    ['refused', 'before the second answers'],
  ])('does not mix two people when the first is only %s %s', async (outcome, when) => {
    const { voip, manager, active, view } = await transferSetup();
    const { call: a, id } = await active();
    const place = manager.place.getMockImplementation();
    let release: () => void;
    manager.place.mockImplementationOnce(async (to) => {
      await new Promise<void>((resolve) => (release = resolve));
      if (outcome === 'refused') throw new Error('offer refused');
      return place(to);
    });
    await voip.transfer({ callId: id }, target);
    await vi.advanceTimersByTimeAsync(30_000);
    await voip.transfer({ callId: id }, { type: 'whatsapp', number: C });
    const c = manager.placed[1];
    if (when.startsWith('after')) c.move('active');
    release();
    await settle();
    if (outcome === 'placed') expect(manager.placed[2]).toMatchObject({ peer: jid(B), status: 'ended' });
    if (when.startsWith('before')) c.move('active');
    expect(view(id).transfer).toMatchObject({ status: 'completed', legCallId: c.id });
    expect([a.status, c.status]).toEqual(['active', 'active']);
    c.move('ended', { by: 'peer', reason: 'terminate' });
    expect(a.status).toBe('ended');
  });

  it('takes one of two requests that come together, and calls one person', async () => {
    const { voip, manager, active } = await transferSetup();
    const { id } = await active();
    const results = await Promise.allSettled([voip.transfer({ callId: id }, target), voip.transfer({ callId: id }, target)]);
    expect(results.map(({ status }) => status)).toEqual(['fulfilled', 'rejected']);
    expect(results[1]).toMatchObject({ reason: { status: 409, reason: 'busy' } });
    expect(manager.placed).toHaveLength(2);
  });

  it('fails, and the call goes on, when WhatsApp does not place it', async () => {
    const all = await transferSetup();
    const { call, socket } = await all.active();
    all.manager.place.mockRejectedValueOnce(new Error(`offer to ${jid(B)} refused`));
    ask(socket);
    await settle();
    expect(all.statuses(socket).at(-1)).toEqual(['t1', 'failed', 'unavailable']);
    expect(call.status).toBe('active');
    const log = JSON.stringify(all.logger.warn.mock.calls);
    expect(log).toContain(`…${B.slice(-4)}@`);
    expect(log).not.toContain(B);
  });

  it('does not use up a transfer of the person when the session is lost while it is being placed', async () => {
    const saveCalls = vi.fn();
    const settingsStore = { read: async () => undefined, write: vi.fn(), saveAttempts: vi.fn(), saveCalls };
    const { voip, manager, active } = await transferSetup({ settingsStore });
    const { id } = await active();
    let lose: (error: Error) => void;
    manager.place.mockImplementationOnce(() => new Promise((_, reject) => (lose = reject)));
    await voip.transfer({ callId: id }, target);
    const saved = () => saveCalls.mock.lastCall[1].filter((call: any) => call.transfer);
    expect(saved()).toHaveLength(1);
    const detached = voip.detach();
    lose(new Error('CallManager was destroyed'));
    await settle();
    await detached;
    expect(saved()).toEqual([]);
    expect((voip as any).quota.counts).toMatchObject({ placed: 1, transferred: 0 });
  });

  it('lasts what was left of the first call', async () => {
    const { a, b, emitted } = await ringingB({ maxCallSeconds: 60 });
    await vi.advanceTimersByTimeAsync(20_000);
    b.move('active');
    await vi.advanceTimersByTimeAsync(39_000);
    expect([a.status, b.status]).toEqual(['active', 'active']);
    await vi.advanceTimersByTimeAsync(1_000);
    expect([a.status, b.status]).toEqual(['ended', 'ended']);
    expect(emitted.filter(({ event }) => event === 'voip.ended')).toHaveLength(2);
  });

  it('needs room in the server, but not in the instance, which has one call at a time', async () => {
    const full = await transferSetup({ maxTotalCalls: 1 });
    const { id, socket } = await full.active();
    expect(await caught(() => full.voip.transfer({ callId: id }, target))).toMatchObject({ status: 429, limit: 'maxTotalCalls' });
    ask(socket);
    await settle();
    expect(full.statuses(socket).at(-1)).toEqual(['t1', 'failed', 'unavailable']);
    expect(full.manager.placed).toHaveLength(1);
  });

  it('cannot be transferred again, nor played over, by either of the two calls', async () => {
    const { voip, b, id } = await ringingB();
    const refused = async (callId: string) => {
      expect(await caught(() => voip.transfer({ callId }, target))).toMatchObject({ status: 409 });
      expect(await caught(() => voip.play(callId, 'AAAA'))).toMatchObject({ status: 409 });
    };
    await refused(b.id);
    b.move('active');
    await refused(id);
    await refused(b.id);
  });

  it('works on a call that came in, without a connector', async () => {
    const { voip, manager, notices, heardBy } = await transferSetup();
    const { answered } = ring(manager);
    await voip.accept(CALL_ID);
    answered.move('active');
    await voip.transfer({ callId: CALL_ID }, target);
    const [b] = manager.placed;
    expect(b.id).not.toBe(CALL_ID);
    b.move('active');
    expect(notices().at(-1)).toMatchObject({ callId: CALL_ID, by: 'api', status: 'completed', legCallId: b.id });
    answered.receiverStream.write(voice(60, 0x33));
    b.receiverStream.write(voice(60, 0x44));
    await vi.advanceTimersByTimeAsync(20);
    expect([heardBy(b), heardBy(answered)]).toEqual([voice(60, 0x33), voice(60, 0x44)]);
  });

  it('ends both calls, and leaves nothing behind, when the instance disconnects', async () => {
    const { voip, manager, a, b, id, view, emitted } = await ringingB();
    b.move('active');
    manager.destroy.mockImplementation(async () => {
      for (const call of [a, b]) if (call.status !== 'ended') call.move('ended', { by: 'connection' });
      return undefined;
    });
    await voip.detach();
    expect([view(id).status, view(b.id).status]).toEqual(['ended', 'ended']);
    expect(emitted.filter(({ event }) => event === 'voip.ended')).toHaveLength(2);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('the recording of a transferred call', () => {
  it.each([0, 500])('goes on in the same file with both people, and the second call has none (stopped %i ms)', async (stopMs) => {
    vi.useRealTimers();
    // The process stops when one voice is in the recording and the other is about to be: the clock goes on without it.
    let stoppedMs = 0;
    const now = performance.now.bind(performance);
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now() + stoppedMs);
    const push = BridgeRecording.prototype.push;
    const sides = new Set<string>();
    const recording = vi.spyOn(BridgeRecording.prototype, 'push').mockImplementation(function (side, pcm) {
      if (sides.add(side).size === 2) stoppedMs = stopMs;
      return push.call(this, side, pcm);
    });
    const recordingsDir = mkdtempSync(join(tmpdir(), 'voip-transfer-'));
    try {
      const { voip, manager, active, view } = await transferSetup({ recordingsDir });
      const { call: a, id } = await active({ bridge: true, record: true });
      await voip.transfer({ callId: id }, target);
      const b = manager.placed[1];
      b.move('active');
      a.receiverStream.write(voice(120, 0x01));
      b.receiverStream.write(voice(120, 0x02));
      // Ten times what may wait: they hear the end of it, and the file has the same.
      await new Promise((resolve) => setTimeout(resolve, 200));
      b.receiverStream.write(voice(2_400, 0x04));
      await new Promise((resolve) => setTimeout(resolve, 200));
      await a.hangup();
      await vi.waitFor(() => expect(view(id).recording).toMatchObject({ available: true }));
      const wav = readFileSync(recordingOf(join(recordingsDir, 'instance-1'), id));
      // Both at the same time: 0x0101 and 0x0202.
      expect(wav.subarray(44).filter((byte) => byte === 0x03)).toHaveLength(120 * 32);
      const late = wav.subarray(44).filter((byte) => byte === 0x04);
      expect(late.length).toBeGreaterThan(0);
      expect(late.length).toBeLessThanOrEqual(250 * 32);
      expect(view(b.id).recording).toBeUndefined();
      expect(sides.size).toBe(2);
    } finally {
      recording.mockRestore();
      clock.mockRestore();
      rmSync(recordingsDir, { recursive: true, force: true });
    }
  });
});
