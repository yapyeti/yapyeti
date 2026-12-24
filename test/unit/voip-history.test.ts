import { EventEmitter } from 'events';
import { EventEmitter2 } from 'eventemitter2';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@api/server.module', () => ({}));

import { HistoryWrites, startHistoryRetention } from '@api/integrations/channel/whatsapp/voip/call-history';
import { RecordingStore } from '@api/integrations/channel/whatsapp/voip/recording-store';
import { WAMonitoringService } from '@api/services/monitor.service';
import { ConfigService } from '@config/env.config';
import { historyTable } from '../fixtures/call-history';
import { CALL_ID, caught, ring } from '../fixtures/voip-fakes';
import { A, B, jid, OWN, transferSetup, voice } from '../fixtures/voip-transfer';

let dir: string;
let table: ReturnType<typeof historyTable>;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'voip-history-'));
  table = historyTable();
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

/** A server with the same table and the same disk as the others of the test. */
const setup = (options: Record<string, unknown> = {}) =>
  transferSetup({
    history: { voipCall: table.voipCall },
    // The ones that a test leaves without an answer do not take the place of the next.
    historyWrites: new HistoryWrites(),
    recordingsDir: dir,
    ...options,
  });
type Server = Awaited<ReturnType<typeof setup>>;
const calls = async ({ voip }: Server) => (await voip.history({})).calls;
const saved = () => [...table.rows.values()];
/** Everything that was being saved is saved. */
async function settle({ voip }: Server) {
  await Promise.all((voip as any).unfinished);
  do await new Promise((resolve) => setImmediate(resolve));
  while ((voip as any).calls.saving.size);
}
/** WhatsApp tells how a call ended to a server that did not see it ring: the engine says nothing. */
async function rawEnds(server: Server) {
  const ws = new EventEmitter();
  (server.voip as any).attach({ ws });
  await (server.voip as any).ready;
  return async (from: string, reason?: string, callId = CALL_ID) => {
    const content = [{ tag: 'terminate', attrs: { 'call-id': callId, ...(reason && { reason }) } }];
    ws.emit('CB:call', { tag: 'call', attrs: { from, t: String(Math.floor(Date.now() / 1000)) }, content });
    await settle(server);
  };
}
const phones = /\d{6,}/;

describe('the call history', () => {
  it('keeps who, when, how long and how it ended, also after a restart', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-01-15T10:00:00Z') });
    const server = await setup();
    vi.setSystemTime(Date.parse('2026-01-15T10:00:00Z'));
    await server.voip.place(jid(A));
    const [call] = server.manager.placed;
    vi.setSystemTime(Date.parse('2026-01-15T10:00:05Z'));
    call.move('active');
    vi.setSystemTime(Date.parse('2026-01-15T10:00:47.500Z'));
    call.move('ended', { by: 'peer', reason: 'terminate' });
    await settle(server);

    for (const one of [server, await setup()]) {
      expect(await calls(one)).toEqual([
        {
          id: expect.stringMatching(/^[0-9a-f-]{36}$/),
          callId: CALL_ID,
          direction: 'outgoing',
          peer: jid(A),
          peerNumber: A,
          ownNumber: OWN,
          status: 'ended',
          createdAt: new Date('2026-01-15T10:00:00Z'),
          activeAt: new Date('2026-01-15T10:00:05Z'),
          endedAt: new Date('2026-01-15T10:00:47.500Z'),
          durationMs: 42_500,
          endReason: { by: 'peer', reason: 'terminate' },
          error: null,
          recording: { available: false },
          transfer: null,
          transferOfId: null,
        },
      ]);
    }
  });

  it('shows a call in progress as it is, and as interrupted if the process died', async () => {
    const server = await setup();
    ring(server.manager);
    const { id } = await server.active({});
    await settle(server);
    expect((await calls(server)).map(({ status }) => status).sort()).toEqual(['active', 'ringing']);
    const later = await calls(await setup());
    expect(later.map(({ status, endedAt, durationMs }) => [status, endedAt, durationMs])).toEqual(
      Array(2).fill(['interrupted', null, null]),
    );
    expect(later.filter(({ activeAt }) => activeAt).map(({ callId }) => callId)).toEqual([id]);
  });

  it('holds no call when the database never answers', async () => {
    table.voipCall.upsert.mockImplementation(() => new Promise(() => undefined));
    const server = await setup();
    const { call } = await server.active();
    expect(server.emitted.filter(({ status }) => status === 'active')).toHaveLength(1);
    await server.voip.hangup(call.id);
    expect(server.view(call.id)).toMatchObject({ status: 'ended' });
    expect(server.emitted.at(-1)).toMatchObject({ event: 'voip.ended', callId: call.id });
    const { incoming } = ring(server.manager);
    await server.voip.accept(incoming.id);
    expect(incoming.accept).toHaveBeenCalled();
  });

  it('saves a call later if the database fails, and logs no phone', async () => {
    const down = Object.assign(new Error(`Invalid upsert()\nDatabase down for ${jid(A)} ${A}`), { code: 'P1001' });
    table.voipCall.upsert.mockRejectedValue(down);
    const server = await setup();
    const { call } = await server.active({});
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    call.move('ended', { by: 'peer' });
    await settle(server);
    expect(saved()).toEqual([]);
    const upsert = historyTable();
    table.voipCall.upsert.mockImplementation(upsert.voipCall.upsert.getMockImplementation());
    await vi.advanceTimersByTimeAsync(1_000);
    expect([...upsert.rows.values()]).toMatchObject([{ status: 'ended', endedBy: 'peer' }]);
    const logged = server.logger.warn.mock.calls.join();
    expect(logged).toContain('P1001');
    expect(logged).not.toMatch(phones);
  });

  it('saves how a call ended however long the database was down', async () => {
    const server = await setup();
    const { call } = await server.active({});
    await settle(server);
    const write = table.voipCall.upsert.getMockImplementation();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    table.voipCall.upsert.mockRejectedValue(new Error(`no table for ${A}`));
    call.move('ended', { by: 'peer', reason: 'terminate' });
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(server.logger.warn).toHaveBeenCalledTimes(1);
    expect(server.logger.warn.mock.calls.join()).not.toMatch(phones);
    table.voipCall.upsert.mockImplementation(write);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(await calls(await setup())).toMatchObject([{ status: 'ended', endReason: { by: 'peer', reason: 'terminate' } }]);
  });

  it('keeps up to 1000 calls for later, and says when the oldest is lost', async () => {
    const server = await setup();
    const write = table.voipCall.upsert.getMockImplementation();
    table.voipCall.upsert.mockRejectedValue(new Error('down'));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const notice = (n: number) =>
      server.manager.emit('missed', `AWAY${n}`, 'offline', { from: jid(A), timestamp: 1_768_471_200 + n });
    notice(0);
    await settle(server);
    for (let n = 1; n <= 1_000; n++) notice(n);
    expect((server.voip as any).calls.pending).toBe(1_000);
    expect(server.logger.error.mock.calls).toEqual([[expect.stringContaining('the oldest one')]]);
    expect(server.logger.error.mock.calls.join()).not.toMatch(phones);
    table.voipCall.upsert.mockImplementation(write);
    await (server.voip as any).calls.flush();
    expect(table.rows.size).toBe(1_000);
    expect(saved().map(({ callId }) => callId)).not.toContain('AWAY0');
  });

  it('goes on with the other calls when the database does not answer some, with a few writes at a time', async () => {
    const server = await setup();
    const write = table.voipCall.upsert.getMockImplementation();
    const held: (() => void)[] = [];
    table.voipCall.upsert.mockImplementation(async (query: any) => {
      if (/^HELD/.test(query.create.callId)) await new Promise<void>((resolve) => held.push(resolve));
      return write(query);
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const notice = (id: string) => server.manager.emit('missed', id, 'offline', { from: jid(A), timestamp: 1_768_471_200 });
    for (const id of ['HELD1', 'HELD2', 'OTHER1', 'OTHER2']) notice(id);
    await vi.advanceTimersByTimeAsync(11_000);
    expect(saved().map(({ callId }) => callId).sort()).toEqual(['OTHER1', 'OTHER2']);
    expect(server.logger.warn.mock.calls.join()).toContain('does not answer');
    held.forEach((release) => release());
    await vi.advanceTimersByTimeAsync(0);
    expect(table.rows.size).toBe(4);
    expect((server.voip as any).calls.pending).toBe(0);
    expect((server.voip as any).calls.writes).toMatchObject({ active: 0, late: 0 });
  });

  it('shares a few writes between all the instances, and each one saves its calls when the database is back', async () => {
    const historyWrites = new HistoryWrites();
    const servers = [await setup({ historyWrites }), await setup({ historyWrites })];
    const write = table.voipCall.upsert.getMockImplementation();
    const held: (() => void)[] = [];
    table.voipCall.upsert.mockImplementation(async (query: any) => {
      await new Promise<void>((resolve) => held.push(resolve));
      return write(query);
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    for (const [one, { manager }] of servers.entries()) {
      for (let n = 0; n < 20; n++) manager.emit('missed', `FROM${one}N${n}`, 'offline', { from: jid(A), timestamp: 1_768_471_200 });
    }
    await vi.advanceTimersByTimeAsync(9_000);
    expect(held).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(held).toHaveLength(6);
    table.voipCall.upsert.mockImplementation(write);
    held.forEach((release) => release());
    await vi.advanceTimersByTimeAsync(0);
    expect(table.rows.size).toBe(40);
  });

  it('leaves a place for the others when nothing of an instance is answered, also when the server stops', async () => {
    const historyWrites = new HistoryWrites();
    const [stuck, other] = [await setup({ historyWrites }), await setup({ historyWrites })];
    const { call } = await other.active({});
    await settle(other);
    const write = table.voipCall.upsert.getMockImplementation();
    table.voipCall.upsert.mockImplementation(async (query: any) => {
      if (/^STUCK/.test(query.create.callId)) await new Promise(() => undefined);
      return write(query);
    });
    for (let n = 0; n < 20; n++) stuck.manager.emit('missed', `STUCK${n}`, 'offline', { from: jid(A), timestamp: 1_768_471_200 });
    // Before they are given up for late.
    call.move('ended', { by: 'peer', reason: 'terminate' });
    await other.voip.close();
    expect(saved()).toMatchObject([{ callId: call.id, status: 'ended', endedBy: 'peer' }]);
    expect(other.logger.error).not.toHaveBeenCalled();
  });

  it('gives the instances their turn, however many calls another one has waiting', async () => {
    const historyWrites = new HistoryWrites();
    const [busy, other] = [await setup({ historyWrites }), await setup({ historyWrites })];
    for (let n = 0; n < 50; n++) busy.manager.emit('missed', `BUSY${n}`, 'offline', { from: jid(A), timestamp: 1_768_471_200 });
    other.manager.emit('missed', 'OTHER', 'offline', { from: jid(A), timestamp: 1_768_471_200 });
    await Promise.all([settle(busy), settle(other)]);
    const order = table.voipCall.upsert.mock.calls.map(([{ create }]: any) => create.callId);
    expect(order).toHaveLength(51);
    expect(order.indexOf('OTHER')).toBeLessThan(10);
  });

  it('saves how a call ended once the connection that did not answer is given up', async () => {
    const server = await setup();
    const { call } = await server.active({});
    await settle(server);
    let giveUp: (error: Error) => void;
    table.voipCall.upsert.mockImplementationOnce(() => new Promise((_, reject) => (giveUp = reject)));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    call.move('ended', { by: 'peer', reason: 'terminate' });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(saved()).toMatchObject([{ endedAt: null }]);
    giveUp(new Error('read ETIMEDOUT'));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(saved()).toMatchObject([{ status: 'ended', endedBy: 'peer' }]);
    expect((server.voip as any).calls.writes).toMatchObject({ active: 0, late: 0 });
  });

  it('keeps every missed call while the database is down, and not the ends that say the same', async () => {
    const server = await setup();
    const end = await rawEnds(server);
    const write = table.voipCall.upsert.getMockImplementation();
    const read = table.voipCall.findMany.getMockImplementation();
    table.voipCall.upsert.mockRejectedValue(new Error('down'));
    table.voipCall.findMany.mockRejectedValue(new Error('down'));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    for (let n = 0; n < 700; n++) {
      void end(jid(A), 'timeout', `AWAY${n}`);
      server.manager.emit('missed', `AWAY${n}`, 'offline', { from: jid(A), timestamp: Math.floor(Date.now() / 1000) });
    }
    expect((server.voip as any).calls.pending).toBe(700);
    expect(server.logger.error).not.toHaveBeenCalled();
    table.voipCall.upsert.mockImplementation(write);
    table.voipCall.findMany.mockImplementation(read);
    const flushed = (server.voip as any).calls.flush();
    await vi.advanceTimersByTimeAsync(1_000);
    await flushed;
    expect(table.rows.size).toBe(700);
  });

  it('does not insist on a call whose instance was deleted', async () => {
    const server = await setup();
    table.voipCall.upsert.mockRejectedValue(Object.assign(new Error('Foreign key'), { code: 'P2003' }));
    await server.active({});
    await settle(server);
    expect((server.voip as any).calls.pending).toBe(0);
  });

  it('saves what waited for another try when the server stops', async () => {
    const server = await setup();
    const { call } = await server.active({});
    await settle(server);
    table.voipCall.upsert.mockRejectedValueOnce(new Error('down'));
    call.move('ended', { by: 'peer', reason: 'terminate' });
    await settle(server);
    expect(saved()).toMatchObject([{ endedAt: null }]);
    await server.voip.close();
    expect(saved()).toMatchObject([{ status: 'ended', endedBy: 'peer' }]);
    expect(server.logger.error).not.toHaveBeenCalled();
  });

  it('says how many calls are lost if the database is still down when the server stops', async () => {
    const server = await setup();
    await server.active({});
    await settle(server);
    table.voipCall.upsert.mockRejectedValue(new Error('down'));
    const start = Date.now();
    await server.voip.close();
    expect(Date.now() - start).toBeLessThan(7_000);
    expect(server.logger.error.mock.calls).toEqual([[expect.stringContaining('how 1 calls ended could not be saved')]]);
  }, 10_000);

  it('counts the tries from the last state, whatever the ones before were waiting for', async () => {
    const server = await setup();
    const { call } = await server.active({});
    await settle(server);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const write = table.voipCall.upsert.getMockImplementation();
    table.voipCall.upsert.mockRejectedValue(new Error('down'));
    (server.voip as any).keep((server.voip as any).entries.get(call.id));
    await vi.advanceTimersByTimeAsync(500);
    call.move('ended', { by: 'peer' });
    await vi.advanceTimersByTimeAsync(100_000);
    expect(server.logger.error).not.toHaveBeenCalled();
    table.voipCall.upsert.mockImplementation(write);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(saved()).toMatchObject([{ status: 'ended' }]);
  });

  it('shows a call that ends while the history is read, not as interrupted', async () => {
    const server = await setup();
    const { call } = await server.active({});
    await settle(server);
    const read = table.voipCall.findMany.getMockImplementation();
    table.voipCall.findMany.mockImplementationOnce(async (query: any) => {
      const rows = await read(query);
      call.move('ended', { by: 'peer' });
      await settle(server);
      return rows;
    });
    expect(await calls(server)).toMatchObject([{ status: 'active' }]);
    expect(await calls(server)).toMatchObject([{ status: 'ended' }]);
  });

  it('shows how a call ended that is saved while the history is read', async () => {
    const server = await setup();
    const { call } = await server.active({});
    await settle(server);
    const write = table.voipCall.upsert.getMockImplementation();
    let confirm: () => void;
    table.voipCall.upsert.mockImplementationOnce(async (query: any) => {
      await new Promise<void>((resolve) => (confirm = resolve));
      return write(query);
    });
    call.move('ended', { by: 'peer', reason: 'terminate' });
    const read = table.voipCall.findMany.getMockImplementation();
    table.voipCall.findMany.mockImplementationOnce(async (query: any) => {
      const rows = await read(query);
      confirm();
      await settle(server);
      return rows;
    });
    const ended = { status: 'ended', endedAt: expect.any(Date), endReason: { by: 'peer', reason: 'terminate' } };
    expect(await calls(server)).toMatchObject([ended]);
    expect((server.voip as any).calls.pending).toBe(0);
    expect(await calls(server)).toMatchObject([ended]);
  });

  it('says that it cannot be read without the message of the database', async () => {
    const server = await setup();
    const down = Object.assign(new Error(`Can't reach 10.0.0.1 for ${A}`), { code: 'P1001' });
    table.voipCall.findMany.mockRejectedValueOnce(down);
    table.voipCall.findFirst.mockRejectedValueOnce(down);
    for (const read of [() => server.voip.history({}), () => server.voip.recording(undefined, 'some-id')]) {
      const error: any = await caught(read);
      expect([error.status, JSON.stringify(error)]).toEqual([500, expect.not.stringMatching(/10\.0|\d{6,}/)]);
    }
    expect(server.logger.error.mock.calls.join()).not.toMatch(phones);
  });

  it('never puts an old state over a newer one, however slow the first write is', async () => {
    const write = table.voipCall.upsert.getMockImplementation();
    let release: () => void;
    const slow = new Promise<void>((resolve) => (release = resolve));
    table.voipCall.upsert.mockImplementationOnce(async (query: any) => slow.then(() => write(query)));
    const server = await setup();
    const { call } = await server.active({});
    call.move('ended', { by: 'peer' });
    expect(table.voipCall.upsert).toHaveBeenCalledTimes(1);
    release();
    await settle(server);
    expect(saved()).toMatchObject([{ status: 'ended' }]);
  });

  it('shows how a call ended before that is in the database', async () => {
    const server = await setup();
    const { call } = await server.active({});
    await settle(server);
    table.voipCall.upsert.mockImplementation(() => new Promise(() => undefined));
    call.move('ended', { by: 'peer' });
    expect(saved()).toMatchObject([{ endedAt: null }]);
    expect(await calls(server)).toMatchObject([{ status: 'ended', endReason: { by: 'peer' } }]);
  });

  it('waits for the last state of the calls when the server stops', async () => {
    const server = await setup();
    await server.active({});
    await settle(server);
    const write = table.voipCall.upsert.getMockImplementation();
    table.voipCall.upsert.mockImplementation(async (query: any) => {
      await new Promise((resolve) => setTimeout(resolve, 100));
      return write(query);
    });
    await server.voip.close();
    expect(saved()).toMatchObject([{ status: 'ended', endedAt: expect.any(Date), endedBy: 'local' }]);
  });

  it('keeps every call of whoever repeats the id of another, and lets them be answered', async () => {
    const server = await setup();
    ring(server.manager);
    server.manager.emit('missed', CALL_ID, 'timeout', { from: jid(A) });
    // Its notice can come late.
    server.manager.emit('missed', CALL_ID, 'timeout', { from: jid(A) });
    const { incoming, answered } = ring(server.manager);
    await server.voip.accept(CALL_ID);
    expect(incoming.accept).toHaveBeenCalled();
    answered.move('ended', { by: 'peer' });
    await settle(server);
    expect(saved().map(({ callId, status }) => [callId, status])).toEqual([
      [CALL_ID, 'missed'],
      [CALL_ID, 'ended'],
    ]);
  });

  it.each([
    ['missed', 'offline', { status: 'missed', endReason: { by: 'missed', reason: 'offline' } }],
    ['endedElsewhere', 'rejected', { status: 'answeredElsewhere', endReason: { by: 'elsewhere', reason: 'rejected' } }],
  ])('keeps a call that never rang here (%s), once', async (event, reason, expected) => {
    const server = await setup();
    const notice = { from: jid(A), timestamp: 1_768_471_200 };
    server.manager.emit(event, 'AWAY1', reason, notice);
    server.manager.emit(event, 'AWAY1', reason, notice);
    // No name for a file, and longer than the column.
    server.manager.emit(event, '../'.repeat(50), `\0${'x'.repeat(500)}`, { ...notice, from: `${'9'.repeat(200)}@lid` });
    await settle(server);
    const found = await calls(server);
    const at = new Date('2026-01-15T10:00:00Z');
    expect(found).toHaveLength(2);
    expect(found.find(({ callId }) => callId === 'AWAY1')).toMatchObject({
      ...expected,
      direction: 'incoming',
      peerNumber: A,
      createdAt: at,
      endedAt: at,
      durationMs: 0,
    });
    const odd = saved().find(({ callId }) => callId === null);
    expect([odd.endReason, odd.peer.length]).toEqual(['x'.repeat(100), 100]);
  });

  it('closes the call that was ringing when the process died, instead of adding another', async () => {
    const before = await setup();
    const { incoming } = ring(before.manager);
    await settle(before);
    const after = await setup();
    after.manager.emit('missed', CALL_ID, 'offline', { from: jid(B), timestamp: 1_900_000_000 });
    for (let i = 0; i < 2; i++) {
      after.manager.emit('missed', CALL_ID, 'offline', { from: incoming.from, timestamp: 1_900_000_000 });
      await settle(after);
    }
    const found = await calls(after);
    expect(found.map(({ status, peer }) => [status, peer])).toEqual([
      ['missed', jid(B)],
      ['missed', incoming.from],
    ]);
    // The clock of whoever tells of it does not put a call in the future.
    for (const { createdAt } of found) expect(createdAt.getTime()).toBeLessThanOrEqual(Date.now());
  });

  it.each([
    ['the server stops', (server: Server) => server.voip.close()],
    ['WhatsApp disconnects', (server: Server) => server.voip.detach({ by: 'connection', reason: 'WhatsApp disconnected' })],
  ])('says how a call ended that was ringing when %s', async (_, cut) => {
    const before = await setup();
    const { incoming } = ring(before.manager);
    await cut(before);
    await settle(before);
    expect(saved()).toMatchObject([{ endedAt: expect.any(Date), activeAt: null }]);
    const after = await setup();
    const notice = { from: incoming.from, timestamp: Math.floor(Date.now() / 1000) };
    for (let i = 0; i < 2; i++) {
      after.manager.emit('endedElsewhere', CALL_ID, 'accepted', notice);
      await settle(after);
    }
    expect(await calls(after)).toMatchObject([{ status: 'answeredElsewhere', endReason: { by: 'elsewhere' } }]);
  });

  it('does not change a call that was answered or that whoever called ended', async () => {
    const server = await setup();
    const { answered } = ring(server.manager);
    await server.voip.accept(CALL_ID);
    answered.move('active');
    answered.move('ended', { by: 'peer', reason: 'terminate' });
    await settle(server);
    const before = saved();
    const from = answered.peer;
    server.manager.emit('missed', CALL_ID, 'offline', { from, timestamp: Math.floor(Date.now() / 1000) });
    await settle(server);
    expect(saved()).toEqual(before);
  });

  it('keeps as another the call that comes later with the id of one that ended', async () => {
    const now = Date.parse('2026-01-15T10:00:00Z');
    vi.useFakeTimers({ toFake: ['Date'], now });
    const server = await setup();
    const { incoming } = ring(server.manager);
    server.manager.emit('missed', CALL_ID, 'timeout', { from: incoming.from });
    await settle(server);
    vi.setSystemTime(now + 3_600_000);
    server.manager.emit('missed', CALL_ID, 'offline', { from: incoming.from, timestamp: (now + 600_000) / 1000 });
    await settle(server);
    expect((await calls(server)).map(({ endReason }) => endReason.reason)).toEqual(['offline', 'timeout']);
  });

  it('keeps what WhatsApp tells of a call while the database is down', async () => {
    const server = await setup();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    table.voipCall.findMany.mockRejectedValueOnce(new Error('down'));
    server.manager.emit('missed', 'AWAY1', 'offline', { from: jid(A), timestamp: 1_768_471_200 });
    await settle(server);
    expect(saved()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(saved()).toMatchObject([{ callId: 'AWAY1', status: 'missed' }]);
  });

  it('does not add a call to the one that was ringing and is not saved yet', async () => {
    const server = await setup();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    table.voipCall.upsert.mockRejectedValueOnce(new Error('down')).mockRejectedValueOnce(new Error('down'));
    const { incoming } = ring(server.manager);
    await settle(server);
    await server.voip.detach();
    await settle(server);
    (server.voip as any).attach({});
    await (server.voip as any).ready;
    const notice = { from: incoming.from, timestamp: Math.floor(Date.now() / 1000) };
    server.manager.emit('missed', CALL_ID, 'offline', notice);
    await settle(server);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(saved()).toMatchObject([{ callId: CALL_ID, status: 'missed' }]);
  });

  it.each(['missed', 'endedElsewhere'])('ends a call that rings whoever its end comes from (%s)', async (event) => {
    const server = await setup();
    const incoming = { id: CALL_ID, from: '111:5@lid', caller: '222@lid', isGroup: true };
    server.manager.emit('incoming', incoming);
    server.manager.emit(event, CALL_ID, 'accepted', { from: '222@lid', timestamp: Math.floor(Date.now() / 1000) });
    await settle(server);
    expect(server.view(CALL_ID).endedAt).toBeDefined();
    expect(server.emitted.filter((sent) => sent.event === 'voip.ended')).toHaveLength(1);
    expect(saved()).toMatchObject([{ callId: CALL_ID, endedAt: expect.any(Date) }]);
  });

  it.each(['missed', 'endedElsewhere'])('does not end a call that is being talked on (%s)', async (event) => {
    const server = await setup();
    const { incoming, answered } = ring(server.manager);
    await server.voip.accept(CALL_ID);
    answered.move('active');
    server.manager.emit(event, CALL_ID, 'remote', { from: incoming.from, timestamp: Math.floor(Date.now() / 1000) });
    await settle(server);
    expect(server.view(CALL_ID).status).toBe('active');
    expect(saved()).toMatchObject([{ status: 'active', endedAt: null }]);
  });

  it.each([
    ['after it rings', false],
    ['before the engine tells of it', true],
  ])('keeps as rejected a call that the settings decline, %s', async (_, isEarly) => {
    const server = await setup();
    if (isEarly) server.voip.onRejected(CALL_ID);
    const { incoming } = ring(server.manager);
    if (!isEarly) server.voip.onRejected(CALL_ID);
    expect(server.view(CALL_ID)).toMatchObject({ status: 'rejected', endReason: { by: 'local' } });
    expect(server.emitted.filter((sent) => sent.event === 'voip.ended')).toHaveLength(1);
    // The engine still has it, and tells of its end.
    server.manager.emit('missed', CALL_ID, 'remote', { from: incoming.from, timestamp: Math.floor(Date.now() / 1000) });
    await settle(server);
    expect(saved()).toMatchObject([{ status: 'rejected', endedBy: 'local' }]);
    expect(server.emitted.map(({ event: sent }) => sent)).not.toContain('voip.missed');
    // Another call with its id, that did not ring here.
    server.manager.emit('missed', CALL_ID, 'offline', { from: incoming.from, timestamp: Math.floor(Date.now() / 1000) });
    expect(server.emitted.at(-1).event).toBe('voip.missed');
    ring(server.manager);
    expect(server.view(CALL_ID).status).toBe('ringing');
  });

  it.each(['missed', 'endedElsewhere'])('keeps one call of a group that is declined, whoever its end comes from (%s)', async (event) => {
    const server = await setup();
    server.manager.emit('incoming', { id: CALL_ID, from: '111:5@lid', caller: '222@lid', isGroup: true });
    server.voip.onRejected(CALL_ID);
    server.manager.emit(event, CALL_ID, 'rejected', { from: '222@lid', timestamp: Math.floor(Date.now() / 1000) });
    await settle(server);
    expect(saved()).toMatchObject([{ status: 'rejected', peer: '111:5@lid' }]);
    expect(server.emitted.at(-1)).toMatchObject({ event: 'voip.ended', status: 'rejected' });
  });

  it('tells that somebody took on another phone a call that is declined, and keeps it as rejected', async () => {
    const server = await setup();
    const { incoming } = ring(server.manager);
    server.voip.onRejected(CALL_ID);
    const notice = { from: incoming.from, timestamp: Math.floor(Date.now() / 1000) };
    server.manager.emit('endedElsewhere', CALL_ID, 'accepted', notice);
    await settle(server);
    expect(server.emitted.at(-1)).toMatchObject({ event: 'voip.endedElsewhere', outcome: 'accepted' });
    expect(saved()).toMatchObject([{ status: 'rejected' }]);
  });

  it.each([
    ['later', 600],
    ['without a time', undefined],
  ])('tells of the next call with the id of a declined one whose end never came (%s)', async (_, seconds) => {
    const now = Date.parse('2026-01-15T10:00:00Z');
    vi.useFakeTimers({ toFake: ['Date'], now });
    const server = await setup();
    const { incoming } = ring(server.manager);
    server.voip.onRejected(CALL_ID);
    await settle(server);
    await rawEnds(server);
    vi.setSystemTime(now + 3_600_000);
    const timestamp = seconds && now / 1000 + seconds;
    server.manager.emit('missed', CALL_ID, 'offline', { from: incoming.from, timestamp });
    await settle(server);
    expect(server.emitted.at(-1)).toMatchObject({ event: 'voip.missed', callId: CALL_ID });
    expect(saved().map(({ status }) => status)).toEqual(['rejected', 'missed']);
  });

  it('does not end a call that is being talked on when its rejection comes late', async () => {
    const server = await setup();
    const { answered } = ring(server.manager);
    await server.voip.accept(CALL_ID);
    answered.move('active');
    server.voip.onRejected(CALL_ID);
    await settle(server);
    expect(server.view(CALL_ID).status).toBe('active');
    expect(server.emitted.map(({ event }) => event)).not.toContain('voip.ended');
    expect(saved()).toMatchObject([{ status: 'active', endedAt: null }]);
  });

  it('does not decline the next call with the id of one that ended before its rejection was taken', async () => {
    const server = await setup();
    const { incoming } = ring(server.manager);
    server.manager.emit('missed', CALL_ID, 'remote', { from: incoming.from });
    server.voip.onRejected(CALL_ID);
    ring(server.manager);
    expect(server.view(CALL_ID).status).toBe('ringing');
  });

  it('listens only to the socket of now', async () => {
    const before = await setup();
    const { incoming } = ring(before.manager);
    await settle(before);
    const after = await setup();
    const [oldEnd, end] = [await rawEnds(after), await rawEnds(after)];
    await oldEnd(incoming.from, 'timeout');
    expect(saved()).toMatchObject([{ status: 'ringing', endedAt: null }]);
    await end(incoming.from, 'timeout');
    expect(saved()).toMatchObject([{ status: 'missed' }]);
  });

  it.each([
    ['timeout', { status: 'missed', endReason: { by: 'missed', reason: 'timeout' } }],
    [undefined, { status: 'missed', endReason: { by: 'missed', reason: 'remote' } }],
    ['accepted_elsewhere', { status: 'answeredElsewhere', endReason: { by: 'elsewhere', reason: 'accepted' } }],
    ['rejected_elsewhere', { status: 'answeredElsewhere', endReason: { by: 'elsewhere', reason: 'rejected' } }],
  ])('corrects a call that rang before the engine was there (%s)', async (reason, expected) => {
    const before = await setup();
    const { incoming } = ring(before.manager);
    await settle(before);
    const after = await setup({ ownNumber: () => undefined });
    const end = await rawEnds(after);
    // Another one, that nobody knows, is not added: the engine tells of those that it can.
    await end(incoming.from, reason, 'UNKNOWN');
    await end(jid(B), reason);
    expect(await calls(after)).toMatchObject([{ status: 'interrupted' }]);
    await end(incoming.from, reason);
    expect(await calls(after)).toMatchObject([{ ...expected, ownNumber: OWN }]);
  });

  it('leaves to the engine the end of a call that it saw ring', async () => {
    const server = await setup();
    const end = await rawEnds(server);
    const { incoming } = ring(server.manager);
    await end(incoming.from, 'timeout');
    expect(saved()).toMatchObject([{ status: 'ringing' }]);
    expect(table.voipCall.findMany).not.toHaveBeenCalled();
  });

  it('looks for the call of a notice only among the recent ones', async () => {
    const server = await setup();
    server.manager.emit('missed', 'AWAY1', 'offline', { from: jid(A), timestamp: 1_768_471_200 });
    await settle(server);
    const [[{ where }]] = table.voipCall.findMany.mock.calls;
    const at = 1_768_471_200_000;
    expect(where.createdAt).toEqual({ gte: new Date(at - 3 * 3_600_000), lte: new Date(at + 120_000) });
  });

  it('only gives the number behind a private address if WhatsApp confirmed it', async () => {
    const confirmedNumber = vi.fn(async (from: string) => (from === '111@lid' ? A : undefined));
    const server = await setup({ confirmedNumber });
    for (const from of ['111@lid', '222@lid']) {
      server.manager.emit('missed', `FROM${from[0]}`, 'offline', { from, timestamp: 1_768_471_200 });
    }
    await settle(server);
    expect(saved().map(({ peer, peerNumber }) => [peer, peerNumber])).toEqual([
      ['111@lid', A],
      ['222@lid', null],
    ]);
  });

  it('keeps the two calls of a transfer to another WhatsApp, and which one comes from the other', async () => {
    const server = await setup();
    const { call, id } = await server.active();
    await server.voip.transfer({ callId: id }, { type: 'whatsapp', number: B });
    await vi.waitFor(() => expect(server.manager.placed).toHaveLength(2));
    await vi.waitFor(() => expect(server.view(id).transfer.legCallId).toBeDefined());
    const leg = server.manager.placed[1];
    leg.move('active');
    call.move('ended', { by: 'peer' });
    await vi.waitFor(() => expect(leg.status).toBe('ended'));
    await settle(server);
    const found = await calls(await setup());
    const [first, second] = [id, leg.id].map((one) => found.find(({ callId }) => callId === one));
    expect(first).toMatchObject({ transfer: { target: { number: B }, status: 'completed', legCallId: leg.id }, transferOfId: null });
    expect(second).toMatchObject({ peerNumber: B, status: 'ended', transferOfId: first.id });
  });

  it('keeps to which phone a call was transferred, also if the process dies then', async () => {
    const server = await setup();
    const { id, socket } = await server.active();
    const { transferId } = await server.voip.transfer({ callId: id }, { type: 'phone', number: B });
    socket.say({ type: 'dial_status', id: transferId, status: 'answered' });
    await settle(server);
    expect(await calls(await setup())).toMatchObject([
      { status: 'interrupted', transfer: { by: 'api', target: { type: 'phone', number: B }, status: 'completed' } },
    ]);
  });
});

describe('the recordings of the history', () => {
  async function recorded(server: Server, ms: number) {
    const { call } = await server.active({ record: true });
    call.receiverStream.write(voice(ms));
    await vi.waitFor(() => expect((server.voip as any).entries.get(call.id).recordingFile).toBeDefined());
    return call;
  }

  it('are the ones of each call, although two have the same callId', async () => {
    for (const ms of [100, 200]) {
      // Each server starts with the same id.
      const server = await setup();
      const call = await recorded(server, ms);
      const [{ id, recording }] = await calls(server);
      expect(recording).toEqual({ available: false });
      expect(await caught(() => server.voip.recording(undefined, id))).toMatchObject({ status: 400 });
      call.move('ended', { by: 'peer' });
      // Its file is still open.
      expect(await caught(() => server.voip.recording(undefined, id))).toMatchObject({ status: 400 });
      await settle(server);
    }
    const later = await setup();
    const found = await calls(later);
    expect(found.map(({ callId }) => callId)).toEqual([CALL_ID, CALL_ID]);
    const heard = await Promise.all(found.map(({ id }) => later.voip.recording(undefined, id)));
    expect(heard.map(({ durationMs }) => durationMs).sort()).toEqual([100, 200]);
    expect(found.map(({ recording }: any) => recording.durationMs)).toEqual(heard.map(({ durationMs }) => durationMs));
  });

  it('are never the ones of a later call with the same callId', async () => {
    const first = await setup();
    (await recorded(first, 100)).move('ended', { by: 'peer' });
    await settle(first);
    const [{ id }] = await calls(first);
    await new RecordingStore(dir).removeInstance('instance-1');
    const later = await setup();
    (await recorded(later, 200)).move('ended', { by: 'peer' });
    await settle(later);
    const found = (await calls(later)).map((call) => [call.id === id, call.recording.available]);
    expect(found.sort()).toEqual([[false, true], [true, false]]);
    expect(await caught(() => later.voip.recording(undefined, id))).toMatchObject({ status: 404 });
  });

  it('are not offered once they are deleted from the disk', async () => {
    const server = await setup();
    (await recorded(server, 100)).move('ended', { by: 'peer' });
    await settle(server);
    const [{ id, recording }] = await calls(server);
    expect(recording).toEqual({ available: true, bytes: 3_200, durationMs: 100 });
    await new RecordingStore(dir).removeInstance('instance-1');
    expect(await calls(server)).toMatchObject([{ recording: { available: false } }]);
    expect(await caught(() => server.voip.recording(undefined, id))).toMatchObject({ status: 404 });
  });
});

describe('the history of an instance that is deleted', () => {
  it('does not take the one of a new instance with its name', async () => {
    let row = { id: 'old', name: 'support' };
    const none = { deleteMany: vi.fn() };
    const instance = {
      findFirst: async () => row,
      delete: vi.fn(async ({ where }: any) => {
        if (Object.entries(where).some(([key, value]) => (row as any)[key] !== value)) throw new Error('not found');
        row = undefined;
      }),
    };
    // Another server deletes it and gives its name to a new one, while this one cleans up.
    const label = { deleteMany: vi.fn(async () => void (row = { id: 'new', name: 'support' })) };
    const db: any = new Proxy({}, { get: (_, name) => (name === 'instance' ? instance : name === 'label' ? label : none) });
    const config = new ConfigService();
    const get = config.get.bind(config);
    vi.spyOn(config, 'get').mockImplementation((key: any) =>
      key === 'VOIP' ? { ...(get(key) as any), RECORDINGS_DIR: dir } : key === 'CHATWOOT' ? { ENABLED: false } : (get(key) as any),
    );
    const cache: any = { delete: vi.fn(async () => 1) };
    const monitor = new WAMonitoringService(new EventEmitter2(), config, db, cache, cache, cache, cache);
    expect((await caught(() => monitor.cleaningStoreData('support'))).message).toBe('not found');
    expect(row).toMatchObject({ id: 'new' });
    label.deleteMany.mockResolvedValue(undefined);
    await monitor.cleaningStoreData('support');
    expect(row).toBeUndefined();
  });
});

describe('how long the history is kept', () => {
  const deleteMany = vi.fn(async (_query: any) => ({ count: 2 }));
  const logger = { info: vi.fn(), warn: vi.fn() };
  const start = (days: number) =>
    startHistoryRetention({ db: { voipCall: { deleteMany } } as any, days, instanceIds: async () => ['a', 'b'], logger });
  const whereOf = (instanceId: string, iso: string) => ({ instanceId, createdAt: { lt: new Date(iso) } });
  beforeEach(() => void vi.clearAllMocks());

  it('has no limit unless it is set up', async () => {
    await start(0);
    expect(deleteMany).not.toHaveBeenCalled();
  });

  it('deletes the old calls of the instances of this server, now and every day', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval'], now: Date.parse('2026-01-31T00:00:00Z') });
    await start(30);
    const asked = deleteMany.mock.calls.map(([{ where }]) => where);
    expect(asked).toEqual(['a', 'b'].map((id) => whereOf(id, '2026-01-01T00:00:00Z')));
    expect(logger.info.mock.calls.join()).toContain('4 deleted, older than 30 days');
    deleteMany.mockRejectedValueOnce(new Error(`down for ${A}`));
    await vi.advanceTimersByTimeAsync(2 * 24 * 3_600_000);
    // The one that fails does not leave the next ones for another day.
    expect(deleteMany.mock.calls.map(([{ where }]) => where.instanceId).join('')).toBe('ababab');
    expect(logger.warn.mock.calls).toEqual([[expect.stringContaining('of instance a could not')]]);
    expect(logger.warn.mock.calls.join()).not.toMatch(phones);
  });

  it('goes on every day after a first one that takes days, and never two at once', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval'] });
    let answer: (value: { count: number }) => void;
    deleteMany.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    const started = start(30);
    await vi.advanceTimersByTimeAsync(3.5 * 24 * 3_600_000);
    expect(deleteMany).toHaveBeenCalledTimes(1);
    answer({ count: 0 });
    await started;
    expect(deleteMany).toHaveBeenCalledTimes(2);
    // The next one is at its hour, not a day after that one.
    await vi.advanceTimersByTimeAsync(12 * 3_600_000);
    expect(deleteMany).toHaveBeenCalledTimes(4);
  });

  it('deletes them a few at a time, with a pause', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    deleteMany.mockResolvedValueOnce({ count: 1_000 });
    const started = start(30);
    await vi.advanceTimersByTimeAsync(50);
    expect(deleteMany).toHaveBeenCalledTimes(1);
    expect(deleteMany.mock.calls[0][0].limit).toBe(1_000);
    await vi.advanceTimersByTimeAsync(50);
    await started;
    expect(deleteMany.mock.calls.map(([{ where }]) => where.instanceId)).toEqual(['a', 'a', 'b']);
    expect(logger.info.mock.calls.join()).toContain('1004 deleted');
  });

  it('takes the days of its own variable, once the instances of this server are loaded', async () => {
    vi.stubEnv('VOIP_HISTORY_RETENTION_DAYS', '30');
    vi.stubEnv('VOIP_RECORDING_RETENTION_DAYS', '7');
    vi.stubEnv('VOIP_RECORDINGS_DIR', dir);
    vi.stubEnv('DATABASE_CONNECTION_CLIENT_NAME', 'mine');
    try {
      const findMany = vi.fn(async (_query: any) => [{ id: 'a' }]);
      const db: any = { instance: { findMany }, voipCall: { deleteMany } };
      const none: any = {};
      const monitor = new WAMonitoringService(new EventEmitter2(), new ConfigService(), db, none, none, none, none);
      const kept = monitor.keepRecordings();
      await new Promise((resolve) => setTimeout(resolve, 50));
      // The ones that it takes from another client name are not its own yet.
      expect(findMany).not.toHaveBeenCalled();
      monitor.isLoading = false;
      const before = Date.now() - 30 * 24 * 3_600_000;
      await kept;
      await vi.waitFor(() => expect(deleteMany).toHaveBeenCalledTimes(1));
      expect(findMany.mock.calls[0][0].where).toEqual({ clientName: 'mine' });
      const [[{ where }]] = deleteMany.mock.calls;
      expect(where.instanceId).toBe('a');
      expect(Math.abs(where.createdAt.lt.getTime() - before)).toBeLessThan(5_000);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
