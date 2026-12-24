import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import cron from 'node-cron';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const wavoip = vi.hoisted(() => ({ opened: [] as any[] }));
vi.mock('socket.io-client', () => ({
  io: () => {
    const socket: any = { on: vi.fn(), emit: vi.fn(), removeAllListeners: vi.fn(), disconnect: vi.fn() };
    socket.timeout = () => socket;
    socket.volatile = socket;
    wavoip.opened.push(socket);
    return socket;
  },
}));

import { type Delivery, eventually, startDelivery } from '../support/delivery';

let app: Delivery;
beforeAll(async () => {
  app = await startDelivery();
}, 60_000);
afterAll(() => app?.stop());
afterEach(() => vi.restoreAllMocks());

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
// The first reconnection comes three seconds after the close.
const PAST_THE_FIRST_RETRY = 4000;
const LINKED = { me: { id: 'me' } };

const closed = (statusCode: number) => ({
  'connection.update': { connection: 'close', lastDisconnect: { error: { output: { statusCode } } } },
});

/** An instance as it is right after the server starts: connecting, and it has not opened yet. */
async function booted(name: string, creds: any = LINKED) {
  const phone = await app.start(name);
  app.refs.creds[phone.id] = creds;
  phone.service.instance.wuid = undefined;
  phone.service.instance.authState.state.creds = creds;
  await app.db.session.create({ data: { sessionId: phone.id, creds: JSON.stringify(creds) } });
  return phone;
}
const connections = (phone: any) => phone.processors.length;
const stored = (phone: any) => app.db.instance.findUnique({ where: { id: phone.id } });

describe('a first connection that fails', () => {
  it.each([408, 428, 503, 515])('is tried again when a phone is linked (%i)', async (code) => {
    const phone = await booted(`linked-${code}`);
    phone.raise(closed(code));
    await eventually(() => expect(connections(phone)).toBe(2), 6000);
  });

  it('waits for somebody to ask for a QR code when no phone is linked, or WhatsApp rejected it', async () => {
    const pendingCode = { me: { id: 'me' }, pairingCode: 'ABCD1234' };
    const cases = await Promise.all([
      booted('unlinked', { me: undefined }).then((phone) => ({ phone, code: 428 })),
      booted('code-pending', pendingCode).then((phone) => ({ phone, code: 428 })),
      ...[401, 403, 440].map((code) => booted(`refused-${code}`).then((phone) => ({ phone, code }))),
    ]);
    for (const { phone, code } of cases) phone.raise(closed(code));
    await wait(PAST_THE_FIRST_RETRY);
    expect(cases.map(({ phone }) => connections(phone))).toEqual([1, 1, 1, 1, 1]);
    // After a rejection the next connection asks for a new QR code.
    expect(await app.db.session.count({ where: { sessionId: cases[2].phone.id } })).toBe(0);
  });
});

/** Restarts the server for these phones, with the real loading of the instances. */
async function restart(phones: any[], files: any = {}) {
  const { WAMonitoringService } = await import('@api/services/monitor.service');
  const { BaileysStartupService } = await import('@api/integrations/channel/whatsapp/whatsapp.baileys.service');
  const { EventEmitter2 } = await import('eventemitter2');
  const clientName = `boot-${Date.now()}-${Math.random()}`;
  app.config.get<any>('DATABASE').CONNECTION.CLIENT_NAME = clientName;
  const services: Record<string, any> = {};
  for (const phone of phones) {
    clearTimeout(phone.service.reconnectTimer);
    await app.db.instance.update({ where: { id: phone.id }, data: { clientName } });
  }
  app.refs.channel = {
    init: (data: any, deps: any) =>
      (services[data.instanceId] = new BaileysStartupService(
        deps.configService,
        deps.eventEmitter,
        deps.prismaRepository,
        deps.cache,
        deps.chatwootCache,
        deps.baileysCache,
        deps.providerFiles,
      )),
  };
  const { service } = phones[0];
  const events = new EventEmitter2();
  const monitor = new WAMonitoringService(
    events,
    app.config,
    app.db,
    files,
    service.cache,
    service.chatwootCache,
    service.baileysCache,
  );
  return { monitor, events, services };
}

describe('a connection that fails before it opens', () => {
  it.each([
    ['a restart', (phone: any) => phone.service.restartConnection()],
    ['a connection by hand', (phone: any) => phone.service.connectToWhatsapp()],
    [
      'a connection by hand while it waited to reconnect',
      async (phone: any) => {
        phone.raise(closed(428));
        await eventually(() => expect(phone.service.reconnectTimer).toBeDefined());
        await phone.service.connectToWhatsapp();
      },
    ],
  ])('is tried again after %s', async (what, connect) => {
    const phone = await booted(`fails-${what.length}`);
    vi.spyOn(phone.service, 'loadProxy').mockRejectedValueOnce(new Error('Connection terminated'));
    await expect(connect(phone)).rejects.toBeDefined();
    expect(connections(phone)).toBe(1);
    await eventually(() => expect(connections(phone)).toBe(2), 6000);
  });

  it('is not tried again when another one opened meanwhile', async () => {
    const phone = await booted('fails-late');
    let fail: (error: Error) => void;
    vi.spyOn(phone.service, 'loadProxy').mockReturnValueOnce(new Promise((_, reject) => (fail = reject)));
    const first = phone.service.connectToWhatsapp().catch((error: any) => error);
    await phone.service.connectToWhatsapp();
    fail(new Error('Connection terminated'));
    expect(await first).toMatchObject({ status: 500 });
    expect(phone.service.reconnectTimer).toBeUndefined();
    expect(connections(phone)).toBe(2);
  });

  it('is not tried again without a linked phone', async () => {
    const phone = await booted('fails-unlinked', { me: undefined });
    vi.spyOn(phone.service, 'loadProxy').mockRejectedValueOnce(new Error('Connection terminated'));
    await expect(phone.service.connectToWhatsapp()).rejects.toBeDefined();
    expect(phone.service.reconnectTimer).toBeUndefined();
  });
});

it('hears what happens while the settings of the calls are read', async () => {
  const phone = await booted('slow-voip');
  let read: () => void;
  phone.service.voip.restoreSettings = () => new Promise<void>((resolve) => (read = resolve));
  const connecting = phone.service.connectToWhatsapp();
  await eventually(() => expect(connections(phone)).toBe(2));
  phone.raise({ 'connection.update': { connection: 'connecting' } });
  await eventually(() => expect(phone.service.connectionStatus.state).toBe('connecting'));
  phone.raise(closed(428));
  await eventually(() => expect(phone.service.reconnectTimer).toBeDefined());
  read();
  await connecting;
  await eventually(() => expect(connections(phone)).toBe(3), 6000);
});

it('keeps the import of Chatwoot that begins while the settings of the calls are read', async () => {
  const phone = await booted('slow-voip-import');
  const destroy = vi.fn();
  vi.spyOn(cron, 'schedule').mockReturnValue({ destroy } as any);
  phone.service.chatwootService.syncLostMessages = vi.fn(async () => undefined);
  let read: () => void;
  phone.service.voip.restoreSettings = () => new Promise<void>((resolve) => (read = resolve));
  const connecting = phone.service.connectToWhatsapp();
  await eventually(() => expect(connections(phone)).toBe(2));
  phone.service.localChatwoot.enabled = true;
  app.config.get<any>('CHATWOOT').ENABLED = true;
  try {
    await phone.service.syncChatwootLostMessages();
    read();
    await connecting;
    expect(cron.schedule).toHaveBeenCalledTimes(1);
    expect(destroy).not.toHaveBeenCalled();
  } finally {
    app.config.get<any>('CHATWOOT').ENABLED = false;
  }
});

describe('a server that restarts', () => {
  it('connects the numbers that were cut, and not the ones that need somebody', async () => {
    const [cut, stopped, unlinked, loggedOut] = await Promise.all([
      booted('cut'),
      booted('stopped'),
      booted('never-linked', { me: undefined }),
      booted('logged-out'),
    ]);
    cut.raise(closed(428));
    await eventually(async () => expect((await stored(cut)).connectionStatus).toBe('close'));
    await app.db.instance.update({ where: { id: stopped.id }, data: { connectionStatus: 'close', sendStop: '403' } });
    await app.db.instance.update({ where: { id: unlinked.id }, data: { connectionStatus: 'close' } });
    await loggedOut.service.logoutInstance();
    const phones = [cut, stopped, unlinked, loggedOut];
    const before = phones.map(connections);

    const { monitor } = await restart(phones);
    await monitor.loadInstance();
    await eventually(() => expect(connections(cut)).toBe(before[0] + 1));
    await wait(500);
    expect(phones.map(connections)).toEqual([before[0] + 1, ...before.slice(1)]);
  });

  it('leaves closed what a rate warning or the limit of reconnections closed', async () => {
    const limits = app.config.get<any>('BAILEYS').RECONNECT;
    const maxAttempts = limits.MAX_ATTEMPTS;
    const names = ['rate-closed', 'rate-open', 'rate-then-cut', 'reopened', 'limit', 'cut-then-rate'];
    const phones = await Promise.all(names.map((name) => booted(name)));
    const [rateClosed, rateOpen, rateThenCut, reopened, limit, cutThenRate] = phones;
    const pause = (phone: any) => phone.service.pauseSending('429');
    const open = { 'connection.update': { connection: 'open' } };
    const has = (phone: any, data: any) => eventually(async () => expect(await stored(phone)).toMatchObject(data));

    rateClosed.raise(closed(429));
    for (const phone of [rateOpen, rateThenCut, reopened, cutThenRate]) {
      phone.raise(open);
      await has(phone, { connectionStatus: 'open' });
      await pause(phone);
    }
    for (const phone of [rateThenCut, reopened, cutThenRate]) phone.raise(closed(428));
    const pending = { disconnectionObject: JSON.stringify({ reconnect: 'pending' }) };
    await has(cutThenRate, pending);
    cutThenRate.raise(closed(429));
    await eventually(async () => expect(await stored(cutThenRate)).not.toMatchObject(pending));
    await has(rateThenCut, { connectionStatus: 'close', sendStop: '429' });
    await has(reopened, { connectionStatus: 'close' });
    clearTimeout(reopened.service.reconnectTimer);
    await reopened.service.connectToWhatsapp();
    reopened.raise(open);
    await has(reopened, { connectionStatus: 'open' });
    reopened.raise(closed(429));
    limits.MAX_ATTEMPTS = 1;
    try {
      limit.service.reconnectAttempts = 1;
      limit.raise(closed(428));
      await has(limit, { connectionStatus: 'close' });
    } finally {
      limits.MAX_ATTEMPTS = maxAttempts;
    }
    await has(rateClosed, { connectionStatus: 'close', sendStop: '429' });
    await has(reopened, { connectionStatus: 'close', sendStop: '429' });

    const { monitor } = await restart(phones);
    const before = phones.map(connections);
    await monitor.loadInstance();
    await eventually(() => expect(connections(rateThenCut)).toBe(before[2] + 1));
    await wait(500);
    expect(phones.map((phone, n) => connections(phone) - before[n])).toEqual([0, 1, 1, 0, 0, 0]);
    // By hand they connect as always.
    for (const phone of [rateClosed, limit]) await phone.service.connectToWhatsapp();
    expect([rateClosed, limit].map(connections)).toEqual([before[0] + 1, before[4] + 1]);
  });

  it('tries again when the file server fails while it looks for a linked phone', async () => {
    const phone = await booted('boot-files');
    await app.db.instance.update({ where: { id: phone.id }, data: { connectionStatus: 'close' } });
    const creds = { me: { id: 'me' }, instanceId: phone.id };
    const create = vi.fn(async () => [{ status: 201 }] as any[]);
    create.mockResolvedValueOnce([{ status: 500 }, new Error('disk')]);
    const files = { create, allInstances: async () => [{ data: [phone.id] }], read: async () => [{ data: creds }] };
    const get = app.config.get.bind(app.config);
    vi.spyOn(app.config, 'get').mockImplementation(((key: any) =>
      key === 'PROVIDER' ? { ENABLED: true } : get(key)) as any);

    const { monitor } = await restart([phone], files);
    const before = connections(phone);
    await monitor.loadInstance();
    expect(connections(phone)).toBe(before);
    await eventually(() => expect(connections(phone)).toBe(before + 1), 6000);
  });

  it('tries again when the first attempt does not reach the database', async () => {
    const phone = await booted('boot-outage');
    await app.db.instance.update({ where: { id: phone.id }, data: { connectionStatus: 'open' } });
    const { monitor, services } = await restart([phone]);
    const { init } = app.refs.channel;
    app.refs.channel.init = (...args: any[]) => {
      const service = init(...args);
      vi.spyOn(service, 'loadProxy').mockRejectedValueOnce(new Error('Connection terminated'));
      return service;
    };
    await monitor.loadInstance();
    await eventually(() => expect(services[phone.id]?.loadProxy).toHaveBeenCalledTimes(1));
    expect(connections(phone)).toBe(1);
    await eventually(() => expect(connections(phone)).toBe(2), 6000);
  });
});

describe('the credentials that are not stored yet when it connects again', () => {
  const down = () => Object.assign(new Error('not reachable'), { code: 'P1001' });

  it('are waited for before reading them again', async () => {
    const phone = await booted('creds-pending');
    let stored: () => void;
    const { authState } = phone.service.instance;
    authState.saveCreds = vi.fn(() => new Promise<void>((resolve) => (stored = resolve)));
    phone.raise({ 'creds.update': {} });
    await eventually(() => expect(authState.saveCreds).toHaveBeenCalled());
    const read = vi.spyOn(phone.service, 'defineAuthState');
    const connecting = phone.service.connectToWhatsapp();
    await wait(300);
    expect(read).not.toHaveBeenCalled();
    stored();
    await connecting;
    expect(read).toHaveBeenCalledOnce();
  });

  it('are used as they are when they take too long, and they are still stored', async () => {
    const phone = await booted('creds-late');
    let isBack = false;
    const { authState } = phone.service.instance;
    // By this id the simulated WhatsApp knows whose connection it is.
    authState.state.creds = { ...LINKED, instanceId: phone.id };
    const written = vi.fn();
    authState.saveCreds = vi.fn(async () => {
      if (!isBack) throw down();
      written();
    });
    phone.raise({ 'creds.update': {} });
    await phone.service.connectToWhatsapp();
    expect(connections(phone)).toBe(2);
    expect(phone.service.instance.authState).toBe(authState);
    isBack = true;
    await eventually(() => expect(written).toHaveBeenCalledOnce(), 8000);
  }, 20_000);

  it.each(['P2037', undefined])('are used as they are when they could not be stored: %s', async (code) => {
    const phone = await booted(`creds-failed-${code}`);
    const { authState } = phone.service.instance;
    authState.state.creds = { ...LINKED, instanceId: phone.id };
    authState.saveCreds = vi
      .fn(async () => undefined)
      .mockRejectedValueOnce(Object.assign(new Error('not written'), { code }));
    phone.raise({ 'creds.update': {} });
    await phone.service.credentialsSaved;
    await phone.service.connectToWhatsapp();
    expect(phone.service.instance.authState).toBe(authState);
    // And they are stored without waiting for another change.
    await eventually(() => expect(authState.saveCreds).toHaveBeenCalledTimes(2));
    await phone.service.credentialsSaved;
    await phone.service.connectToWhatsapp();
    expect(phone.service.instance.authState).not.toBe(authState);
  });

  it('a change that comes while the previous one is stored is not taken for stored', async () => {
    const phone = await booted('creds-twice');
    const { authState } = phone.service.instance;
    authState.state.creds = { ...LINKED, instanceId: phone.id };
    let stored: () => void;
    authState.saveCreds = vi
      .fn(async () => Promise.reject(new Error('not written')))
      .mockImplementationOnce((() => new Promise<void>((resolve) => (stored = resolve))) as any);
    phone.raise({ 'creds.update': {} });
    await eventually(() => expect(authState.saveCreds).toHaveBeenCalled());
    phone.raise({ 'creds.update': {} });
    stored();
    await phone.service.credentialsSaved;
    await phone.service.connectToWhatsapp();
    expect(phone.service.instance.authState).toBe(authState);
  });

  /** A new connection that waits for the version of WhatsApp Web, with the previous one still there. */
  async function preparing(phone: any) {
    const web = await import('@utils/fetchLatestWaWebVersion');
    let ready: () => void;
    const asked = vi
      .spyOn(web, 'fetchLatestWaWebVersion')
      .mockImplementationOnce(
        () => new Promise((resolve) => (ready = () => resolve({ version: [2, 3000, 1], isLatest: true } as any))),
      );
    const calls = asked.mock.calls.length;
    const connecting = phone.service.connectToWhatsapp();
    await eventually(() => expect(asked.mock.calls.length).toBe(calls + 1));
    return { connecting, ready: () => ready() };
  }

  it('are not used when WhatsApp ends the session while a new connection is prepared', async () => {
    const phone = await booted('creds-leaving');
    phone.raise({ 'connection.update': { connection: 'open' } });
    await eventually(() => expect(phone.service.instance.wuid).toBeTruthy());
    const { connecting, ready } = await preparing(phone);
    phone.raise(closed(406));
    await eventually(async () => expect((await stored(phone)).disconnectionReasonCode).toBe(406));
    app.refs.creds[phone.id] = { me: undefined };
    ready();
    await connecting;
    expect(phone.service.instance.authState.state.creds.me).toBeUndefined();
  });

  it.each(['stored', 'not stored'])(
    'are not lost when the phone is linked while a new connection is prepared: %s',
    async (what) => {
      const phone = await booted(`creds-linking-${what.length}`, { me: undefined });
      const { authState } = phone.service.instance;
      authState.state.creds = { instanceId: phone.id };
      authState.saveCreds = vi.fn(async () => {
        if (what !== 'stored') throw new Error('not written');
        app.refs.creds[phone.id] = { ...authState.state.creds };
      });
      const { connecting, ready } = await preparing(phone);
      // As Baileys does: the change is in the credentials of the connection before it says it.
      Object.assign(authState.state.creds, { me: { id: 'just-linked' }, account: {} });
      phone.raise({ 'creds.update': {} });
      await eventually(() => expect(authState.saveCreds).toHaveBeenCalled());
      ready();
      await connecting;
      expect(connections(phone)).toBe(2);
      expect(phone.service.instance.authState.state.creds.me).toEqual({ id: 'just-linked' });
    },
  );

  it.each([
    ['goes on with its calls', false],
    ['is left without calls when the server stops', true],
  ])('cannot be read again, and the previous connection %s', async (_what, stops) => {
    const phone = await booted(`creds-voice-${stops}`);
    const { service, socket } = phone;
    const read = service.defineAuthState.bind(service);
    const { connecting, ready } = await preparing(phone);
    const failed = connecting.catch((error: any) => error);
    vi.spyOn(service, 'defineAuthState').mockImplementation(async () => {
      if (stops) service.stops++;
      throw new Error('not read');
    });
    const attached = vi.spyOn(service.voip, 'attach');
    phone.raise({ 'creds.update': {} });
    await service.credentialsSaved;
    ready();
    expect((await failed).status).toBe(500);
    clearTimeout(service.reconnectTimer);
    service.defineAuthState = read;
    expect(service.client).toBe(socket);
    if (stops) expect(attached).not.toHaveBeenCalled();
    else expect(attached).toHaveBeenCalledExactlyOnceWith(socket);
  });

  it('do not connect while the file server, which has the keys, does not answer', async () => {
    const phone = await booted('creds-no-files');
    const { authState } = phone.service.instance;
    authState.state.creds = { ...LINKED, instanceId: phone.id };
    authState.saveCreds = vi.fn(async () => Promise.reject(new Error('not written')));
    const get = app.config.get.bind(app.config);
    vi.spyOn(app.config, 'get').mockImplementation(((key: any) =>
      key === 'PROVIDER' ? { ENABLED: true } : get(key)) as any);
    const open = vi.fn(async () => ({ state: { creds: {}, keys: {} } })).mockRejectedValueOnce(new Error('down'));
    phone.service.authStateProvider = { authStateProvider: open };
    phone.raise({ 'creds.update': {} });
    await phone.service.credentialsSaved;
    await expect(phone.service.connectToWhatsapp()).rejects.toMatchObject({ status: 500 });
    expect(connections(phone)).toBe(1);
    await eventually(() => expect(connections(phone)).toBe(2), 6000);
    expect(phone.service.instance.authState).toBe(authState);
  }, 15_000);

  it.each([
    ['somebody logged out', (phone: any) => phone.service.logoutInstance()],
    [
      'WhatsApp logged out',
      async (phone: any) => {
        phone.raise(closed(406));
        await eventually(() => expect(phone.service.connectionStatus.statusReason).toBe(406));
        await eventually(async () => expect((await stored(phone)).disconnectionReasonCode).toBe(406));
      },
    ],
  ])('are never stored after %s', async (what, logOut) => {
    const phone = await booted(`creds-out-${what.split(' ')[0]}`);
    phone.raise({ 'connection.update': { connection: 'open' } });
    await eventually(() => expect(phone.service.instance.wuid).toBeTruthy());
    let isBack = false;
    const { authState } = phone.service.instance;
    const written = vi.fn();
    authState.saveCreds = vi.fn(async () => {
      if (!isBack) throw down();
      written();
    });
    phone.raise({ 'creds.update': {} });
    await eventually(() => expect(authState.saveCreds).toHaveBeenCalled());
    await logOut(phone);
    isBack = true;
    await phone.service.connectToWhatsapp();
    await phone.service.credentialsSaved;
    expect(written).not.toHaveBeenCalled();
    expect(phone.service.instance.authState).not.toBe(authState);
  }, 20_000);
});

it('says that it connected: from then on it is not deleted for lack of a phone', async () => {
  const phone = await booted('opened');
  const emitted = vi.spyOn(phone.service.eventEmitter, 'emit');
  phone.raise({ 'connection.update': { connection: 'open' } });
  await eventually(() => expect(emitted).toHaveBeenCalledWith('open.instance', phone.service.instance.name));
});

describe('an instance that is logged out or deleted', () => {
  it('does not come back when it was waiting to reconnect', async () => {
    const { InstanceController } = await import('@api/controllers/instance.controller');
    const [loggedOut, deleted] = await Promise.all([booted('out-waiting'), booted('deleted-waiting')]);
    const { monitor, events } = await restart([deleted]);
    for (const phone of [loggedOut, deleted]) {
      monitor.waInstances[phone.service.instance.name] = phone.service;
      phone.raise(closed(428));
    }
    await eventually(async () => expect((await stored(loggedOut)).connectionStatus).toBe('close'));
    const controller: any = Object.assign(Object.create(InstanceController.prototype), {
      waMonitor: monitor,
      logger: loggedOut.service.logger,
    });
    const answer = await controller.logout({ instanceName: loggedOut.service.instance.name });
    expect(answer).toMatchObject({ status: 'SUCCESS', error: false });
    await events.emitAsync('remove.instance', deleted.service.instance.name);

    await wait(PAST_THE_FIRST_RETRY);
    expect([connections(loggedOut), connections(deleted)]).toEqual([1, 1]);
    expect(await app.db.session.count({ where: { sessionId: loggedOut.id } })).toBe(0);
    expect(await stored(deleted)).toBeNull();
  });

  it('does not come back from a restart that was closing the previous connection', async () => {
    const phone = await booted('restarting');
    let ended: () => void;
    phone.socket.end = vi.fn(() => new Promise<void>((resolve) => (ended = resolve)));
    const restarting = phone.service.restartConnection().catch((error: any) => error);
    phone.socket.end = vi.fn();
    await phone.service.logoutInstance();
    ended();
    expect(await restarting).toMatchObject({ status: 400 });
    expect(connections(phone)).toBe(1);
    expect(phone.service.connectionStatus.state).toBe('close');
  });

  it('does not come back when it is deleted during a restart', async () => {
    const phone = await booted('restart-deleted');
    const { monitor, events } = await restart([phone]);
    monitor.waInstances[phone.service.instance.name] = phone.service;
    let ended: () => void;
    phone.socket.end = vi.fn(() => new Promise<void>((resolve) => (ended = resolve)));
    const restarting = phone.service.restartConnection().catch((error: any) => error);
    phone.socket.end = vi.fn();
    await events.emitAsync('remove.instance', phone.service.instance.name);
    ended();
    expect(await restarting).toMatchObject({ status: 400 });
    expect(connections(phone)).toBe(1);
    expect(await stored(phone)).toBeNull();
  });

  it('does not open a connection that was being prepared when WhatsApp refuses the account', async () => {
    const phone = await booted('refused-preparing');
    const auth = await phone.service.defineAuthState();
    let ready: () => void;
    const reading = vi
      .spyOn(phone.service, 'defineAuthState')
      .mockReturnValueOnce(new Promise((resolve) => (ready = () => resolve(auth))));
    const connecting = phone.service.connectToWhatsapp().catch((error: any) => error);
    await eventually(() => expect(reading).toHaveBeenCalled());
    phone.raise(closed(403));
    await eventually(async () => expect((await stored(phone)).sendStop).toBe('403'));
    ready();
    expect(await connecting).toMatchObject({ status: 400 });
    expect(connections(phone)).toBe(1);
  });

  it('cannot be linked while its webhook does not answer, and whoever is told still hears it', async () => {
    const phone = await booted('deleting-told');
    const { monitor, events } = await restart([phone]);
    const name = phone.service.instance.name;
    monitor.waInstances[name] = phone.service;
    const send = phone.service.sendDataWebhook.bind(phone.service);
    let answer: () => void;
    const told: Promise<unknown>[] = [];
    vi.spyOn(phone.service, 'sendDataWebhook').mockImplementation((async (...sent: any[]) => {
      told.push(send(...sent));
      await new Promise<void>((resolve) => (answer = resolve));
    }) as any);
    events.emit('remove.instance', name);
    await expect(phone.service.connectToWhatsapp()).rejects.toMatchObject({ status: 400 });
    await eventually(async () => expect(await stored(phone)).toBeNull());
    expect(monitor.waInstances[name]).toBeUndefined();
    await Promise.all(told);
    await eventually(() => expect(phone.hooks('remove.instance')).toHaveLength(1));
    answer();
  });

  it('does not connect while it is being deleted', async () => {
    const phone = await booted('deleting');
    const { monitor, events } = await restart([phone]);
    monitor.waInstances[phone.service.instance.name] = phone.service;
    const clean = monitor.cleaningStoreData.bind(monitor);
    let asked: any;
    vi.spyOn(monitor, 'cleaningStoreData').mockImplementation(async (name) => {
      asked = await phone.service.connectToWhatsapp().catch((error: any) => error);
      await clean(name);
    });
    await events.emitAsync('remove.instance', phone.service.instance.name);
    expect(asked).toMatchObject({ status: 400 });
    expect(connections(phone)).toBe(1);
  });

  it('does not come back when Chatwoot disconnects it while it waits to reconnect', async () => {
    const phone = await booted('chatwoot-out');
    phone.raise(closed(428));
    await eventually(async () => expect((await stored(phone)).connectionStatus).toBe('close'));
    phone.socket.logout = async () => Promise.reject(new Error('Connection Closed'));
    const chatwoot: any = phone.service.chatwootService;
    vi.spyOn(chatwoot, 'clientCw').mockResolvedValue({});
    chatwoot.provider = {};
    app.config.get<any>('CHATWOOT').BOT_CONTACT = true;
    vi.spyOn(chatwoot, 'createBotMessage').mockResolvedValue(undefined);
    vi.spyOn(chatwoot, 'waMonitor', 'get').mockReturnValue({
      waInstances: { [phone.service.instance.name]: phone.service },
    });
    app.config.get<any>('CHATWOOT').ENABLED = true;
    phone.service.localChatwoot.enabled = true;
    const told = vi.spyOn(chatwoot, 'eventWhatsapp').mockResolvedValue(undefined);
    const emitted = vi.spyOn(phone.service.eventEmitter, 'emit');
    await chatwoot.receiveWebhook(
      { instanceName: phone.service.instance.name, instanceId: phone.id },
      {
        event: 'message_created',
        message_type: 'outgoing',
        content: '/disconnect',
        inbox: { name: 'inbox' },
        conversation: { id: 1, meta: { sender: { identifier: '123456' } }, messages: [] },
      },
    );
    app.config.get<any>('CHATWOOT').ENABLED = false;
    const name = phone.service.instance.name;
    await phone.heard(() => expect(phone.hooks('status.instance')).toHaveLength(1));
    expect(phone.hooks('status.instance')[0]).toMatchObject({ status: 'closed', disconnectionReasonCode: 401 });
    await eventually(() =>
      expect(phone.hooks('connection.update').at(-1)).toMatchObject({ state: 'close', statusReason: 401 }),
    );
    expect(emitted).toHaveBeenCalledWith('logout.instance', name, 'inner');
    expect(told).toHaveBeenCalledWith('status.instance', expect.anything(), { instance: name, status: 'closed' });
    await wait(PAST_THE_FIRST_RETRY);
    expect(connections(phone)).toBe(1);
    expect(await app.db.session.count({ where: { sessionId: phone.id } })).toBe(0);
  });

  it('is not announced again when it was already closed', async () => {
    const phone = await booted('out-twice');
    phone.raise(closed(403));
    const refused = { connectionStatus: 'close', disconnectionReasonCode: 403 };
    await eventually(async () => expect(await stored(phone)).toMatchObject(refused));
    await phone.heard(() => expect(phone.hooks('status.instance')).toHaveLength(1));
    const emitted = vi.spyOn(phone.service.eventEmitter, 'emit');
    await phone.service.disconnectInstance();
    await phone.heard(() => expect(phone.hooks('status.instance')).toHaveLength(1));
    expect(await stored(phone)).toMatchObject(refused);
    expect(emitted).not.toHaveBeenCalledWith('logout.instance', expect.anything(), expect.anything());
  });

  it.each([
    [401, 1],
    [402, 0],
    [406, 1],
  ])('closed with %s, the file server is asked %s times to delete the session', async (code, times) => {
    const phone = await booted(`file-server-${code}`);
    phone.raise({ 'connection.update': { connection: 'open' } });
    await eventually(() => expect(phone.service.instance.wuid).toBeTruthy());
    const removeSession = vi.fn(async () => [{ status: 200 }]);
    phone.service.providerFiles = { removeSession };
    const emitted = vi.spyOn(phone.service.eventEmitter, 'emit');
    const get = app.config.get.bind(app.config);
    const config = vi
      .spyOn(app.config, 'get')
      .mockImplementation(((key: any) => (key === 'PROVIDER' ? { ENABLED: true } : get(key))) as any);
    phone.raise(closed(code));
    await eventually(() => expect(emitted).toHaveBeenCalledWith('logout.instance', expect.anything(), 'inner'));
    config.mockRestore();
    // What whoever cleans up looks at.
    expect(phone.service.connectionStatus.statusReason).toBe(code);
    expect(removeSession.mock.calls).toEqual(Array(times).fill([phone.id]));
  });

  /** As if it had never been deleted: the simulated restart reads the session from the database. */
  const sessionIsThere = ({ id: sessionId }: any) =>
    app.db.session.upsert({ where: { sessionId }, create: { sessionId, creds: JSON.stringify(LINKED) }, update: {} });

  /** With the file server, which only answers to the removal: asking it anything else would fail. */
  async function withFileServer(name: string, answer: unknown[]) {
    const phone = await booted(name);
    const removeSession = vi.fn(async () => answer);
    phone.service.providerFiles = { removeSession };
    phone.service.authStateProvider = undefined;
    const get = app.config.get.bind(app.config);
    const config = vi
      .spyOn(app.config, 'get')
      .mockImplementation(((key: any) => (key === 'PROVIDER' ? { ENABLED: true } : get(key))) as any);
    return { phone, removeSession, done: () => config.mockRestore() };
  }

  it('a logout is not a success while the file server keeps the session', async () => {
    const { phone, removeSession, done } = await withFileServer('kept', [{ status: 500 }, new Error('disk')]);
    await expect(phone.service.logoutInstance()).rejects.toThrow('did not delete the session');
    expect(await stored(phone)).toMatchObject({ connectionStatus: 'close' });
    removeSession.mockResolvedValue([{ status: 200 }]);
    await phone.service.logoutInstance();
    // Another server can say that there was none.
    removeSession.mockResolvedValue([{ status: 404 }, new Error('Not found')]);
    await phone.service.logoutInstance();
    done();
    expect(removeSession.mock.calls).toEqual(Array(3).fill([phone.id]));
  });

  it('is announced also when the file server keeps the session', async () => {
    const { phone, done } = await withFileServer('kept-told', [{ status: 500 }, new Error('disk')]);
    phone.raise({ 'connection.update': { connection: 'open' } });
    await eventually(() => expect(phone.service.instance.wuid).toBeTruthy());
    await phone.service.disconnectInstance();
    done();
    await eventually(() => expect(phone.hooks('status.instance')).toHaveLength(1));
  });

  it.each([
    [
      'the file server',
      async (phone: any) =>
        phone.service.providerFiles.removeSession.mockResolvedValue([{ status: 500 }, new Error('disk')]),
    ],
    [
      'the database',
      async (phone: any) =>
        vi.spyOn(phone.service, 'clearStoredCredentials').mockRejectedValueOnce(new Error('restarting')),
    ],
  ])('does not come back at the next start when Chatwoot disconnected it and %s failed', async (what, fail) => {
    const { phone, done } = await withFileServer(`kept-chatwoot-${what.length}`, [{ status: 200 }]);
    phone.raise(closed(428));
    await eventually(() => expect(phone.service.reconnectTimer).toBeDefined());
    await fail(phone);
    await phone.service.disconnectInstance();
    done();
    await eventually(() => expect(phone.hooks('status.instance')).toHaveLength(1));

    await sessionIsThere(phone);
    const { monitor, services } = await restart([phone]);
    const before = connections(phone);
    await monitor.loadInstance();
    await eventually(() => expect(services[phone.id]).toBeDefined());
    await wait(500);
    expect(connections(phone)).toBe(before);
    // By hand it connects as always.
    await services[phone.id].connectToWhatsapp();
    expect(connections(phone)).toBe(before + 1);
  });

  it('a logout that left the session does not come back at the next start either', async () => {
    const { phone, done } = await withFileServer('kept-logout', [{ status: 500 }, new Error('disk')]);
    await expect(phone.service.logoutInstance()).rejects.toThrow('did not delete the session');
    done();
    await sessionIsThere(phone);
    const { monitor } = await restart([phone]);
    const before = connections(phone);
    await monitor.loadInstance();
    await wait(500);
    expect(connections(phone)).toBe(before);
  });

  it.each([
    ['the session', true],
    ['the keys of a session of the database', false],
  ])('a logout is not a success while Redis keeps %s', async (_what, saves) => {
    const phone = await booted(`kept-redis-${saves}`);
    const redis = app.config.get<any>('CACHE').REDIS;
    const before = { ...redis };
    Object.assign(redis, { ENABLED: true, SAVE_INSTANCES: saves, URI: 'redis://localhost:6379' });
    // What the cache answers when Redis refuses it.
    const refused = vi.spyOn(phone.service.cache, 'delete').mockResolvedValue(undefined);
    try {
      await expect(phone.service.logoutInstance()).rejects.toThrow('did not delete the session');
      expect(await stored(phone)).toMatchObject({ connectionStatus: 'close' });
      // None there is as good as deleted.
      refused.mockResolvedValue(0);
      await phone.service.logoutInstance();
    } finally {
      Object.assign(redis, before);
    }
  });

  it('a logout does not wait without end for a Redis that is not there', async () => {
    const phone = await booted('hung-redis');
    const redis = app.config.get<any>('CACHE').REDIS;
    const before = { ...redis };
    Object.assign(redis, { ENABLED: true, SAVE_INSTANCES: true, URI: 'redis://localhost:6379' });
    vi.spyOn(phone.service.cache, 'delete').mockReturnValue(new Promise(() => undefined) as any);
    try {
      const answer = phone.service.logoutInstance().catch((error: Error) => error.message);
      expect(await Promise.race([answer, wait(8000)])).toContain('did not delete the session');
    } finally {
      Object.assign(redis, before);
    }
  }, 15_000);

  it('a logout takes the keys in the folder of the instance with it', async () => {
    const { INSTANCE_DIR } = await import('@config/path.config');
    const phone = await booted('out-folder');
    const folder = join(INSTANCE_DIR, phone.id);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'session-1.json'), '{}');
    await phone.service.logoutInstance();
    const isLeft = existsSync(folder);
    rmSync(folder, { recursive: true, force: true });
    expect(isLeft).toBe(false);
  });

  it('a logout that the database refused does not come back at the next start', async () => {
    const phone = await booted('out-database');
    vi.spyOn(phone.service, 'clearStoredCredentials').mockRejectedValueOnce(new Error('restarting'));
    await expect(phone.service.logoutInstance()).rejects.toThrow('restarting');
    await eventually(async () => expect((await stored(phone)).connectionStatus).toBe('close'));
    const { monitor } = await restart([phone]);
    const before = connections(phone);
    await monitor.loadInstance();
    await wait(500);
    expect(connections(phone)).toBe(before);
  });

  it('is announced when it was being prepared', async () => {
    const phone = await booted('out-preparing');
    let ready: () => void;
    vi.spyOn(phone.service, 'loadProxy').mockReturnValueOnce(new Promise<void>((resolve) => (ready = resolve)));
    const connecting = phone.service.connectToWhatsapp().catch((error: any) => error);
    await phone.service.disconnectInstance();
    ready();
    expect(await connecting).toMatchObject({ status: 400 });
    await phone.heard(() => expect(phone.hooks('status.instance')).toHaveLength(1));
  });

  it('does not open a connection that was being prepared', async () => {
    const phone = await booted('preparing');
    let ready: () => void;
    vi.spyOn(phone.service, 'loadProxy').mockReturnValueOnce(new Promise<void>((resolve) => (ready = resolve)));
    const connecting = phone.service.connectToWhatsapp().catch((error: any) => error);
    await phone.service.logoutInstance();
    ready();
    expect(await connecting).toMatchObject({ status: 400 });
    expect(connections(phone)).toBe(1);

    await phone.service.connectToWhatsapp();
    expect(connections(phone)).toBe(2);
  });
});

it('keeps one Wavoip connection and one Chatwoot task per instance, and none after a logout', async () => {
  const phone = await booted('helpers');
  await app.db.setting.create({ data: { instanceId: phone.id, wavoipToken: 'token' } });
  const tasks: any[] = [];
  vi.spyOn(cron, 'schedule').mockImplementation((() => {
    tasks.push({ destroy: vi.fn(), stop: vi.fn(), start: vi.fn() });
    return tasks.at(-1);
  }) as any);
  wavoip.opened.length = 0;
  app.config.get<any>('CHATWOOT').ENABLED = true;
  try {
    vi.spyOn(phone.service, 'loadChatwoot').mockResolvedValue(undefined);
    phone.service.localChatwoot.enabled = true;
    phone.service.chatwootService.eventWhatsapp = vi.fn(async () => undefined);
    phone.service.chatwootService.syncLostMessages = vi.fn(async () => undefined);
    for (const times of [1, 2]) {
      await phone.service.connectToWhatsapp();
      phone.raise({ 'connection.update': { connection: 'open' } });
      await eventually(() => expect(tasks).toHaveLength(times));
    }
    const live = (list: any[], end: string) => list.filter((item) => !item[end].mock.calls.length).length;
    expect(wavoip.opened).toHaveLength(2);
    expect([live(wavoip.opened, 'disconnect'), live(tasks, 'destroy')]).toEqual([1, 1]);

    await phone.service.logoutInstance();
    expect([live(wavoip.opened, 'disconnect'), live(tasks, 'destroy')]).toEqual([0, 0]);
  } finally {
    app.config.get<any>('CHATWOOT').ENABLED = false;
  }
});

it('imports the lost messages of Chatwoot again after an import that never answered', async () => {
  const phone = await booted('lost-messages');
  const turns: (() => Promise<unknown>)[] = [];
  vi.spyOn(cron, 'schedule').mockImplementation(((_when: string, turn: any) => {
    turns.push(turn);
    return { destroy: vi.fn() };
  }) as any);
  const sync = vi.fn((): Promise<void> => new Promise(() => undefined));
  phone.service.chatwootService.syncLostMessages = sync;
  phone.service.localChatwoot.enabled = true;
  app.config.get<any>('CHATWOOT').ENABLED = true;
  try {
    await phone.service.syncChatwootLostMessages();
    const later = (minutes: number) => vi.spyOn(Date, 'now').mockReturnValue(began + minutes * 60_000);
    const began = Date.now();
    later(30);
    void turns[0]();
    expect(sync).toHaveBeenCalledTimes(1);
    later(60);
    sync.mockResolvedValue(undefined);
    await turns[0]();
    expect(sync).toHaveBeenCalledTimes(2);
    later(61);
    await turns[0]();
    expect(sync).toHaveBeenCalledTimes(3);
  } finally {
    app.config.get<any>('CHATWOOT').ENABLED = false;
  }
});

describe('the QR code', () => {
  it('of the previous connection is not given while the new one is drawn', async () => {
    const phone = await booted('old-qr', { me: undefined });
    phone.raise({ 'connection.update': { qr: 'QR-1' } });
    await eventually(() => expect(phone.service.qrCode.code).toBe('QR-1'));
    await phone.service.connectToWhatsapp();
    expect(phone.service.qrCode).toMatchObject({ code: undefined, base64: undefined, count: 1 });
    phone.raise({ 'connection.update': { qr: 'QR-2' } });
    await eventually(() => expect(phone.service.qrCode.code).toBe('QR-2'));
  });

  it('leaves the instance closed when nobody scans any', async () => {
    const phone = await booted('qr-limit', { me: undefined });
    const limit = app.config.get<any>('QRCODE').LIMIT;
    phone.raise({ 'connection.update': { qr: 'QR-1' } });
    await eventually(async () => expect((await stored(phone)).connectionStatus).toBe('connecting'));
    phone.service.instance.qrcode.count = limit;
    phone.raise({ 'connection.update': { qr: 'QR-LAST' } });
    await eventually(async () => expect((await stored(phone)).connectionStatus).toBe('close'));
  });

  it('that finishes drawing after its connection closed is not announced', async () => {
    const phone = await booted('qr-closed', { me: undefined });
    const { default: qrcode } = await import('qrcode');
    let drawn: any;
    vi.spyOn(qrcode, 'toDataURL').mockImplementation(((_qr: any, _options: any, done: any) => (drawn = done)) as any);
    phone.raise({ 'connection.update': { qr: 'QR-1' } });
    await eventually(() => expect(drawn).toBeDefined());
    phone.raise(closed(401));
    await phone.heard(() => expect(phone.hooks('status.instance')).toHaveLength(1));
    drawn(null, 'image');
    await phone.heard(() => expect(phone.hooks('qrcode.updated')).toEqual([]));
  });

  it('that finishes drawing during a logout is not announced', async () => {
    const phone = await booted('late-qr', { me: undefined });
    const { default: qrcode } = await import('qrcode');
    let drawn: any;
    vi.spyOn(qrcode, 'toDataURL').mockImplementation(((_qr: any, _options: any, done: any) => (drawn = done)) as any);
    phone.raise({ 'connection.update': { qr: 'QR-1' } });
    await eventually(() => expect(drawn).toBeDefined());
    phone.socket.logout = async () => drawn(null, 'image');
    await phone.service.logoutInstance();
    await phone.heard(() => expect(phone.hooks('qrcode.updated')).toEqual([]));
  });
});
