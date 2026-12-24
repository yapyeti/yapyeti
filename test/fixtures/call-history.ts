import { expect, vi } from 'vitest';

import { CallHistory, startHistoryRetention } from '@api/integrations/channel/whatsapp/voip/call-history';

/** The table, in memory: what the service saves, without what a database does with it. */
export function historyTable() {
  const rows = new Map<string, any>();
  const own = (instanceId: string) => [...rows.values()].filter((row) => row.instanceId === instanceId);
  const voipCall = {
    upsert: vi.fn(async ({ where: { id }, create, update }: any) => {
      const known = Object.fromEntries(Object.entries(rows.has(id) ? update : create).filter(([, value]) => value !== undefined));
      rows.set(id, { transfer: null, peerNumber: null, ...rows.get(id), ...known });
    }),
    findMany: vi.fn(async ({ where: { instanceId, callId, createdAt }, take }: any) =>
      own(instanceId)
        .filter((row) => !callId || (row.callId === callId && row.direction === 'incoming' && row.createdAt <= createdAt.lte && !(row.createdAt < createdAt.gte)))
        .sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1))
        .slice(0, take),
    ),
    findFirst: vi.fn(async ({ where: { instanceId, id } }: any) => own(instanceId).find((row) => row.id === id) ?? null),
  };
  return { rows, voipCall };
}

/** The pages, the filters and the instances, on a real database with the instances `a` and `b`. */
export async function checkPages(db: any) {
  const logger = { warn: vi.fn(), error: vi.fn() };
  const recordings: any = { find: async () => undefined };
  const historyOf = (id: string) => new CallHistory({ db, instanceId: () => id, recordings, live: () => [], isRecording: () => false, logger });
  const [a, b] = [historyOf('a'), historyOf('b')];
  const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const start = Date.parse('2026-01-01T00:00:00.000Z');
  // Three calls in each millisecond: a page can end between two of the same one.
  const at = (n: number) => new Date(start + Math.floor(n / 3));
  const record = (n: number) => ({
    id: id(n),
    callId: 'SAME',
    direction: n % 2 ? 'incoming' : 'outgoing',
    peer: '34600000000@s.whatsapp.net',
    peerNumber: null,
    ownNumber: null,
    status: 'ended',
    createdAt: at(n),
    activeAt: at(n),
    endedAt: new Date(at(n).getTime() + 1234),
    endedBy: 'peer',
    endReason: 'terminate',
    error: null,
    recordingFile: null,
    transfer: n === 24 ? { transferId: 't', by: 'api', target: { type: 'phone', number: '34600000001' }, status: 'completed' } : null,
    transferOfId: null,
  });
  for (let n = 0; n < 25; n++) a.save(record(n) as any);
  b.save(record(100) as any);
  await Promise.all([a.flush(), b.flush()]);
  expect(logger.warn).not.toHaveBeenCalled();

  const all = async (query: object) => {
    const found: any[] = [];
    let cursor: string | undefined;
    do {
      const page = await a.page({ ...query, cursor });
      found.push(...page.calls);
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    return found;
  };
  const newestFirst = Array.from({ length: 25 }, (_, n) => id(24 - n));
  for (const limit of [1, 4, 25, 100]) expect((await all({ limit })).map((call) => call.id)).toEqual(newestFirst);
  expect((await a.page({ limit: 25 })).nextCursor).toBeNull();

  expect((await a.page({})).calls[0]).toMatchObject({
    callId: 'SAME',
    peerNumber: '34600000000',
    createdAt: at(24),
    durationMs: 1234,
    endReason: { by: 'peer', reason: 'terminate' },
    transfer: { target: { type: 'phone', number: '34600000001' }, status: 'completed' },
  });
  expect((await all({ direction: 'incoming', limit: 5 })).map((call) => call.id)).toEqual(newestFirst.filter((_, i) => i % 2));
  const between = { since: '2026-01-01T00:00:00.001Z', until: '2026-01-01T01:00:00.002+01:00', limit: 2 };
  expect((await all(between)).map((call) => call.id)).toEqual([8, 7, 6, 5, 4, 3].map(id));

  // The place of a call of another instance says nothing of it, and gives nothing of it.
  const { calls } = await b.page({ cursor: `${start + 3_600_000}_${id(100)}` });
  expect(calls.map((call) => call.id)).toEqual([id(100)]);
  expect(await b.recordingOf(id(1)).catch((error) => error)).toMatchObject({ status: 404 });
}

/** The old calls go, more than a batch of them, and only the ones of the instances it is told. */
export async function checkRetention(db: any) {
  await db.voipCall.deleteMany({});
  const call = (instanceId: string, n: number, createdAt: Date) =>
    ({ id: `${instanceId}-${n}`, instanceId, direction: 'incoming', status: 'ended', createdAt });
  const old = new Date(Date.now() - 31 * 86_400_000);
  const data = Array.from({ length: 1_005 }, (_, n) => call('a', n, old));
  await db.voipCall.createMany({ data: [...data, call('a', 9_999, new Date()), call('b', 1, old)] });
  const logger = { info: vi.fn(), warn: vi.fn() };
  await startHistoryRetention({ db, days: 30, instanceIds: async () => ['a'], logger });
  expect(logger.warn).not.toHaveBeenCalled();
  expect(logger.info.mock.calls.join()).toContain('1005 deleted');
  const left = await db.voipCall.findMany({ select: { id: true }, orderBy: { id: 'asc' } });
  expect(left).toEqual([{ id: 'a-9999' }, { id: 'b-1' }]);
}
