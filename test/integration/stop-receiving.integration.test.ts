import { afterAll, beforeAll, expect, it, vi } from 'vitest';

import { type Delivery, eventually, incoming, startDelivery, upsert } from '../support/delivery';

let app: Delivery;
beforeAll(async () => {
  app = await startDelivery();
}, 60_000);
afterAll(() => app?.stop());

const chat = '34600000001@s.whatsapp.net';
const row = (phone: any) => app.db.instance.findUnique({ where: { id: phone.id } });

async function monitorOf(phone: any) {
  const { WAMonitoringService } = await import('@api/services/monitor.service');
  const { EventEmitter2 } = await import('eventemitter2');
  const { cache, chatwootCache, baileysCache } = phone.service;
  const monitor = new WAMonitoringService(
    new EventEmitter2(),
    app.config,
    app.db,
    {} as any,
    cache,
    chatwootCache,
    baileysCache,
  );
  return monitor;
}

it('closes the connection without a logout, and what had arrived is stored and announced', async () => {
  const phone = await app.start('leaves');
  phone.socket.logout = vi.fn();
  // As Baileys does: ending the connection says that it closed.
  phone.socket.end = vi.fn((error: Error) =>
    phone.raise({ 'connection.update': { connection: 'close', lastDisconnect: { error } } }),
  );
  phone.raise({ 'connection.update': { connection: 'open' } });
  await eventually(async () => expect((await row(phone)).connectionStatus).toBe('open'));

  const monitor = await monitorOf(phone);
  monitor.waInstances.leaves = phone.service;
  phone.raise(upsert(incoming(chat, 'last one')));
  await monitor.stopReceiving();

  expect(await phone.messages()).toHaveLength(1);
  await eventually(() => expect(phone.hooks('messages.upsert')).toHaveLength(1));
  expect(phone.socket.end).toHaveBeenCalledOnce();
  expect(phone.socket.logout).not.toHaveBeenCalled();
  expect(phone.service.reconnectTimer).toBeUndefined();
  // Stored as open: this is what makes it connect when the server is back.
  expect(await row(phone)).toMatchObject({ connectionStatus: 'open', disconnectionReasonCode: null, sendStop: null });
  expect(phone.hooks('connection.update').filter(({ state }: any) => state === 'close')).toEqual([]);
});

it('the messages that Baileys was still grouping are stored too', async () => {
  const { makeEventBuffer } = await import('baileys');
  const phone = await app.start('groups');
  const silent: any = { debug() {}, warn() {}, trace() {} };
  const real = makeEventBuffer(silent);
  real.process(phone.processors.at(-1));
  phone.socket.ev.flush = () => real.flush();
  phone.socket.end = async () => real.destroy();
  real.buffer();
  real.emit('messages.upsert', upsert(incoming(chat, 'one'))['messages.upsert'] as any);
  real.emit('messages.upsert', upsert(incoming(chat, 'two'))['messages.upsert'] as any);
  expect(await phone.messages()).toHaveLength(0);

  await phone.service.leave();
  expect(await phone.messages()).toHaveLength(2);
});

it('waits until the credentials that changed are stored', async () => {
  const phone = await app.start('credentials');
  let stored: () => void;
  const saveCreds = vi.fn(() => new Promise<void>((resolve) => (stored = resolve)));
  phone.service.instance.authState.saveCreds = saveCreds;
  phone.raise({ 'creds.update': {} });
  await eventually(() => expect(saveCreds).toHaveBeenCalled());

  let isOver = false;
  const left = phone.service.leave().then(() => (isOver = true));
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(isOver).toBe(false);
  stored();
  await left;
});

it.each([
  ['are stored when it stops', false],
  ['are not when somebody logged out', true],
])('the credentials that could not be stored %s', async (_what, isOut) => {
  const phone = await app.start(`credentials-failed-${isOut}`);
  const written = vi.fn();
  phone.service.instance.authState.saveCreds = vi
    .fn(async () => written())
    .mockRejectedValueOnce(new Error('not written'));
  phone.raise({ 'creds.update': {} });
  await phone.service.credentialsSaved;
  if (isOut) await phone.service.logoutInstance();
  await phone.service.leave();
  expect(written).toHaveBeenCalledTimes(isOut ? 0 : 1);
});

it('the last try to store the credentials does not wait behind the messages either', async () => {
  const phone = await app.start('credentials-failed-queue');
  const written = vi.fn();
  phone.service.instance.authState.saveCreds = vi
    .fn(async () => written())
    .mockRejectedValueOnce(new Error('not written'));
  phone.raise({ 'creds.update': {} });
  await phone.service.credentialsSaved;
  let processed: () => void;
  phone.service.eventProcessingQueue = new Promise<void>((resolve) => (processed = resolve));
  const leaving = phone.service.leave();
  await vi.waitFor(() => expect(written).toHaveBeenCalledOnce()).finally(() => processed());
  await leaving;
});

it('the credentials do not wait behind the messages, and an older copy never lands on a newer one', async () => {
  const phone = await app.start('credentials-first');
  phone.service.eventProcessingQueue = new Promise<void>(() => undefined);
  let stored: () => void;
  const saveCreds = vi
    .fn(async () => undefined)
    .mockImplementationOnce(() => new Promise<undefined>((resolve) => (stored = () => resolve(undefined))));
  phone.service.instance.authState.saveCreds = saveCreds;
  phone.raise({ 'creds.update': {} });
  phone.raise({ 'creds.update': {} });
  await eventually(() => expect(saveCreds).toHaveBeenCalled());
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(saveCreds).toHaveBeenCalledOnce();
  stored();
  await phone.service.credentialsSaved;
  expect(saveCreds).toHaveBeenCalledTimes(2);
});

it('deleting an instance waits for what it was storing', async () => {
  const phone = await app.start('removed');
  let store: () => void;
  phone.service.eventProcessingQueue = new Promise<void>((resolve) => (store = resolve));
  phone.socket.ws.close = () => undefined;
  let isOver = false;
  const stopped = phone.service.stop().then(() => (isOver = true));
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(isOver).toBe(false);
  store();
  await stopped;
});

it('a connection that was being prepared, waiting or asked for later does not open', async () => {
  const phone = await app.start('opens-late');
  phone.raise({
    'connection.update': { connection: 'close', lastDisconnect: { error: { output: { statusCode: 428 } } } },
  });
  await eventually(() => expect(phone.service.reconnectTimer).toBeDefined());

  let ready: () => void;
  vi.spyOn(phone.service, 'loadProxy').mockReturnValueOnce(new Promise<void>((resolve) => (ready = resolve)));
  const connecting = phone.service.connectToWhatsapp().catch((error: any) => error);
  await phone.service.leave();
  ready();

  expect(await connecting).toMatchObject({ status: 400 });
  await expect(phone.service.connectToWhatsapp()).rejects.toMatchObject({ status: 400 });
  expect(phone.service.reconnectTimer).toBeUndefined();
  expect(phone.processors).toHaveLength(1);
});

it('an instance that was not loaded yet when the server stops is not loaded', async () => {
  const phone = await app.start('not-loaded');
  const monitor = await monitorOf(phone);
  const clientName = `stopping-${Date.now()}`;
  app.config.get<any>('DATABASE').CONNECTION.CLIENT_NAME = clientName;
  await app.db.instance.update({ where: { id: phone.id }, data: { clientName, connectionStatus: 'open' } });
  const init = vi.fn();
  app.refs.channel = { init };

  await monitor.stopReceiving();
  await monitor.loadInstance();
  expect(init).not.toHaveBeenCalled();
});
