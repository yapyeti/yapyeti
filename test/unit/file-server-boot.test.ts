import { EventEmitter2 } from 'eventemitter2';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const init = vi.hoisted(() => vi.fn());
vi.mock('@api/server.module', () => ({ channelController: { init } }));

import { reconnectNote } from '@api/integrations/channel/whatsapp/baileys-reconnect';
import { ProviderFiles } from '@api/provider/sessions';
import { WAMonitoringService } from '@api/services/monitor.service';
import { ConfigService } from '@config/env.config';
import { AuthStateProvider } from '@utils/use-multi-file-auth-state-provider-files';
import axios from 'axios';

type Row = {
  id: string;
  name: string;
  integration: string;
  clientName?: string;
  connectionStatus?: string;
  sendStop?: string;
  disconnectionObject?: string;
};
const baileys = (name: string): Row => ({
  id: `id-${name}`,
  name,
  integration: 'WHATSAPP-BAILEYS',
  clientName: 'mine',
});

let rows: Row[];
let connected: string[];
let hold: Record<string, Promise<void>>;
let logged: string[];

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  rows = [];
  connected = [];
  hold = {};
  logged = [];
  init.mockImplementation(({ instanceName, integration }: any) => {
    const connect = async () => {
      connected.push(instanceName);
      await hold[instanceName];
    };
    const own = integration === 'WHATSAPP-BAILEYS' ? { connectAtBoot: connect } : { connectToWhatsapp: connect };
    return { setInstance: () => undefined, ...own };
  });
});

function monitorOf(boot = { CONNECT_CONCURRENCY: 0, CONNECT_JITTER_MS: 0 }, { provider = true, redis = false } = {}) {
  const config = new ConfigService();
  const get = config.get.bind(config);
  const { SAVE_DATA } = get<any>('DATABASE');
  vi.spyOn(config, 'get').mockImplementation(((key: any) => {
    if (key === 'PROVIDER') return { ENABLED: provider, HOST: 'files', PORT: '5656', PREFIX: 'evolution' };
    if (key === 'BOOT') return boot;
    if (key === 'DATABASE')
      return { SAVE_DATA: { ...SAVE_DATA, INSTANCE: !redis }, CONNECTION: { CLIENT_NAME: 'mine' } };
    if (key === 'CACHE' && redis) return { REDIS: { ENABLED: true, SAVE_INSTANCES: true } };
    return get(key);
  }) as any);
  const mine = (row: Row) => (row.clientName ?? 'mine') === 'mine';
  const instance = {
    findUnique: vi.fn(async ({ where }: any) => rows.find(({ id }) => id === where.id) ?? null),
    findMany: vi.fn(async ({ where }: any) => rows.filter((row) => mine(row) || where.OR?.[1].id.in.includes(row.id))),
    findFirst: vi.fn(async ({ where }: any) => rows.find(({ name }) => name === where.name) ?? null),
    updateMany: vi.fn(async ({ where, data }: any) => {
      const found = rows.filter(
        (row) => row.id === where.id && where.connectionStatus.in.includes(row.connectionStatus),
      );
      for (const row of found) Object.assign(row, data);
      return { count: found.length };
    }),
    groupBy: async () => [] as any[],
  };
  const files = new ProviderFiles(config);
  const none = {} as any;
  const events = new EventEmitter2();
  const monitor: any = new WAMonitoringService(events, config, { instance } as any, files, none, none, none);
  for (const level of ['warn', 'error'])
    vi.spyOn(monitor.logger, level).mockImplementation((text: any) => void logged.push(text?.message ?? String(text)));
  return { monitor, instance, files, events };
}

const lists = (...ids: string[]) => vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: ids });
const names = (monitor: any) => Object.keys(monitor.waInstances).sort();
function held() {
  let release: () => void;
  const promise = new Promise<void>((resolve) => (release = resolve));
  return { promise, release: () => release() };
}

it('one that was logged out is there to link it again, and is not connected', async () => {
  rows = [baileys('one'), baileys('out')];
  lists('id-one');
  const { monitor } = monitorOf();
  await monitor.loadInstance();
  expect(names(monitor)).toEqual(['one', 'out']);
  expect(connected).toEqual(['one']);
});

it('one with a session is loaded also when it belongs to another client name', async () => {
  rows = [
    { ...baileys('other'), clientName: 'theirs' },
    { ...baileys('hidden'), clientName: 'theirs' },
  ];
  lists('id-other');
  const { monitor } = monitorOf();
  await monitor.loadInstance();
  expect(names(monitor)).toEqual(['other']);
});

it('one of another client name that is loaded is from then on of this server, and the others stay as they are', async () => {
  rows = [
    { ...baileys('other'), clientName: 'theirs' },
    { ...baileys('hidden'), clientName: 'theirs' },
    baileys('one'),
  ];
  lists('id-other', 'id-one');
  const { monitor, instance } = monitorOf();
  const update = instance.updateMany.getMockImplementation();
  instance.updateMany.mockImplementation(async (query: any) => {
    if (!query.data.clientName) return update(query);
    const found = rows.filter(({ id }) => query.where.id.in.includes(id));
    for (const row of found) row.clientName = query.data.clientName;
    return { count: found.length };
  });
  await monitor.loadInstance();
  expect(rows.map(({ clientName }) => clientName)).toEqual(['mine', 'theirs', 'mine']);
  expect(logged).toEqual([expect.stringMatching(/"other" \(of "theirs"\).*"mine"/)]);
});

it('one of another client name is loaded also when the database does not take the change', async () => {
  rows = [{ ...baileys('other'), clientName: 'theirs' }];
  lists('id-other');
  const { monitor, instance } = monitorOf();
  instance.updateMany.mockRejectedValueOnce(new Error('read only'));
  await monitor.loadInstance();
  expect(names(monitor)).toEqual(['other']);
});

it('one created while the others start keeps its connection', async () => {
  rows = [baileys('one')];
  const list = held();
  vi.spyOn(axios, 'get').mockImplementation(async () => (await list.promise, { status: 200, data: ['id-one'] }));
  const { monitor } = monitorOf();
  const loading = monitor.loadInstance();
  await vi.waitFor(() => expect(axios.get).toHaveBeenCalled());
  rows.push(baileys('new'));
  const created = {};
  monitor.waInstances.new = created;
  list.release();
  await loading;
  expect(names(monitor)).toEqual(['new', 'one']);
  expect(monitor.waInstances.new).toBe(created);
});

it('one deleted while it waits for its turn does not come back', async () => {
  rows = [baileys('one'), baileys('two')];
  lists('id-one', 'id-two');
  const one = held();
  hold = { one: one.promise };
  const { monitor } = monitorOf({ CONNECT_CONCURRENCY: 1, CONNECT_JITTER_MS: 0 });
  const loading = monitor.loadInstance();
  await vi.waitFor(() => expect(connected).toEqual(['one']));
  rows.pop();
  one.release();
  await loading;
  expect(names(monitor)).toEqual(['one']);
});

it.each(['EVOLUTION', 'EVOHUB'])('one of %s connects, and does not wait for the file server', async (integration) => {
  rows = [baileys('one'), { id: 'id-other', name: 'other', integration }];
  const list = held();
  vi.spyOn(axios, 'get').mockImplementation(async () => (await list.promise, { status: 200, data: ['id-one'] }));
  const { monitor } = monitorOf({ CONNECT_CONCURRENCY: 1, CONNECT_JITTER_MS: 3_600_000 });
  const loading = monitor.loadInstance();
  await vi.waitFor(() => expect(connected).toEqual(['other']));
  expect(names(monitor)).toEqual(['other']);
  rows = [];
  list.release();
  await loading;
});

it('the ones without a session do not wait for the connections of the others', async () => {
  rows = [baileys('one'), baileys('out')];
  lists('id-one');
  const one = held();
  hold = { one: one.promise };
  const { monitor } = monitorOf({ CONNECT_CONCURRENCY: 1, CONNECT_JITTER_MS: 0 });
  const loading = monitor.loadInstance();
  await vi.waitFor(() => expect(connected).toEqual(['one']));
  expect(names(monitor)).toEqual(['one', 'out']);
  one.release();
  await loading;
});

it('when the file server does not say which sessions it has, the ones of the database connect', async () => {
  rows = [baileys('one'), baileys('two')];
  vi.spyOn(axios, 'get').mockRejectedValue(new Error('timeout of 30000ms exceeded'));
  const { monitor } = monitorOf();
  await monitor.loadInstance();
  expect(connected.sort()).toEqual(['one', 'two']);
  expect(logged.join()).toContain('timeout of 30000ms');
});

it('a session without an instance is named in the log', async () => {
  rows = [baileys('one')];
  lists('id-gone', 'id-one', '');
  const { monitor } = monitorOf();
  await monitor.loadInstance();
  expect(names(monitor)).toEqual(['one']);
  expect(logged).toEqual([expect.stringContaining('id-gone')]);
});

it('one whose row cannot be read again at its turn is loaded all the same', async () => {
  rows = [baileys('one')];
  lists('id-one');
  const { monitor, instance } = monitorOf();
  instance.findUnique.mockRejectedValueOnce(new Error('database restarting'));
  await monitor.loadInstance();
  expect(names(monitor)).toEqual(['one']);
});

it('the start does not wait for ever for the file server', async () => {
  const asked = [
    vi.spyOn(axios, 'options').mockResolvedValue({ data: 'pong' }),
    vi.spyOn(axios, 'post').mockResolvedValue({ status: 204 }),
    lists(),
  ];
  const { files } = monitorOf();
  await files.onModuleInit();
  await files.allInstances();
  const limits = asked.map((call) => (call.mock.calls[0].at(-1) as any).timeout);
  for (const limit of limits) expect(limit).toBeGreaterThan(0);
  expect(Math.max(...limits)).toBeLessThanOrEqual(60_000);
});

it('a session that the file server never gives does not hold the ones behind it', async () => {
  const post = vi.spyOn(axios, 'post').mockResolvedValue({ status: 201 });
  const get = vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: {} });
  const { state, saveCreds } = await new AuthStateProvider(monitorOf().files).authStateProvider('one');
  await state.keys.get('session', ['1']);
  await saveCreds();
  const [creds, key] = get.mock.calls.map((call) => (call.at(-1) as any).timeout);
  // The credentials are saved one after another: one that never ends would hold all the later ones.
  const [opened, saved] = post.mock.calls.map((call) => (call.at(-1) as any).timeout);
  for (const limit of [opened, creds, saved]) {
    expect(limit).toBeGreaterThan(0);
    expect(limit).toBeLessThanOrEqual(60_000);
  }
  // Without an answer it would be taken for a key that does not exist.
  expect(key).toBeUndefined();
});

describe('one stored as open whose session is not in the file server', () => {
  it('is named in the log, and the list no longer shows it connected', async () => {
    rows = [
      { ...baileys('one'), connectionStatus: 'open' },
      { ...baileys('lost'), connectionStatus: 'open' },
      { ...baileys('out'), connectionStatus: 'close' },
    ];
    lists('id-one');
    const { monitor } = monitorOf();
    await monitor.loadInstance();
    expect(rows.map(({ connectionStatus }) => connectionStatus)).toEqual(['open', 'close', 'close']);
    expect(logged).toEqual([expect.stringContaining('"lost"')]);
    expect(names(monitor)).toEqual(['lost', 'one', 'out']);
  });

  it('connects at the next start if its session is back, also after a rate warning', async () => {
    rows = [{ ...baileys('lost'), connectionStatus: 'open', sendStop: '429' }];
    lists();
    await monitorOf().monitor.loadInstance();
    expect(reconnectNote(rows[0].disconnectionObject)).toBe('pending');
  });

  it('is left alone when the API created it meanwhile, or when the file server does not say', async () => {
    rows = [
      { ...baileys('new'), connectionStatus: 'connecting' },
      { ...baileys('one'), connectionStatus: 'open' },
    ];
    lists('id-one');
    const { monitor } = monitorOf();
    monitor.waInstances.new = {};
    await monitor.loadInstance();
    vi.spyOn(axios, 'get').mockRejectedValue(new Error('timeout'));
    await monitorOf().monitor.loadInstance();
    expect(rows.map(({ connectionStatus }) => connectionStatus)).toEqual(['connecting', 'open']);
  });

  it('is not loaded when it is deleted while the others are closed', async () => {
    rows = [
      { ...baileys('lost'), connectionStatus: 'open' },
      { ...baileys('deleted'), connectionStatus: 'open' },
    ];
    lists();
    const { monitor, instance } = monitorOf();
    instance.updateMany.mockImplementationOnce(async () => ({ count: rows.splice(1).length }));
    await monitor.loadInstance();
    expect(names(monitor)).toEqual(['lost']);
  });

  it('is loaded also when the database does not take the change', async () => {
    rows = [{ ...baileys('lost'), connectionStatus: 'open' }];
    lists();
    const { monitor, instance } = monitorOf();
    instance.updateMany.mockRejectedValueOnce(new Error('database restarting'));
    await monitor.loadInstance();
    expect(names(monitor)).toEqual(['lost']);
  });
});

describe('without a file server', () => {
  it.each([false, true])(
    'one deleted while it waits for its turn does not come back (sessions in Redis: %s)',
    async (redis) => {
      rows = [baileys('one'), baileys('two')];
      const one = held();
      hold = { one: one.promise };
      const { monitor } = monitorOf({ CONNECT_CONCURRENCY: 1, CONNECT_JITTER_MS: 0 }, { provider: false, redis });
      const loading = monitor.loadInstance();
      await vi.waitFor(() => expect(connected).toEqual(['one']));
      rows.pop();
      one.release();
      await loading;
      expect(names(monitor)).toEqual(['one']);
    },
  );

  it.each([false, true])('all of them are loaded and connect (sessions in Redis: %s)', async (redis) => {
    rows = [baileys('one'), baileys('two'), { ...baileys('hidden'), clientName: 'theirs' }];
    const { monitor } = monitorOf(undefined, { provider: false, redis });
    await monitor.loadInstance();
    expect(names(monitor)).toEqual(['one', 'two']);
    expect(connected).toEqual(['one', 'two']);
    expect(monitor.isLoading).toBe(false);
  });

  describe('and the database does not answer yet', () => {
    beforeEach(() => void vi.useFakeTimers());
    afterEach(() => void vi.useRealTimers());
    const failed = (code: string) => Object.assign(new Error(`failed ${code}`), { code });

    it.each(['P1001', 'P2037', 'EAI_AGAIN', 'EHOSTUNREACH', undefined])(
      'the instances are loaded when it is back, whatever the error was: %s',
      async (code) => {
        rows = [baileys('one')];
        const { monitor, instance } = monitorOf(undefined, { provider: false });
        instance.findMany.mockRejectedValueOnce(failed(code)).mockRejectedValueOnce(failed(code));
        const loading = monitor.loadInstance();
        await vi.advanceTimersByTimeAsync(0);
        expect(monitor.isLoading).toBe(true);
        await vi.advanceTimersByTimeAsync(60_000);
        await loading;
        expect(connected).toEqual(['one']);
        expect(monitor.isLoading).toBe(false);
        expect(logged.filter((text) => text.includes(`failed ${code}`))).toHaveLength(2);
      },
    );

    it('it stops trying when the server stops', async () => {
      const { monitor, instance } = monitorOf(undefined, { provider: false });
      instance.findMany.mockRejectedValue(failed('P1001'));
      const loading = monitor.loadInstance();
      await vi.advanceTimersByTimeAsync(0);
      const asked = instance.findMany.mock.calls.length;
      await monitor.stopReceiving();
      await vi.advanceTimersByTimeAsync(600_000);
      await loading;
      expect(instance.findMany).toHaveBeenCalledTimes(asked);
      expect(monitor.isLoading).toBe(true);
    });
  });

  it('one whose turn comes while it is being deleted is not loaded', async () => {
    rows = [baileys('one'), baileys('two')];
    const one = held();
    hold = { one: one.promise };
    const { monitor, events } = monitorOf({ CONNECT_CONCURRENCY: 1, CONNECT_JITTER_MS: 0 }, { provider: false });
    const deleting = held();
    vi.spyOn(monitor, 'cleaningUp').mockResolvedValue(undefined);
    vi.spyOn(monitor, 'cleaningStoreData').mockReturnValue(deleting.promise);
    const loading = monitor.loadInstance();
    await vi.waitFor(() => expect(connected).toEqual(['one']));
    const deleted = events.emitAsync('remove.instance', 'two');
    one.release();
    await loading;
    deleting.release();
    await deleted;
    expect(connected).toEqual(['one']);
  });
});
