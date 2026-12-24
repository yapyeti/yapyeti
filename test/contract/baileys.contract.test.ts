// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { defaults, withFullPace } from '@api/services/send-limits';
import { SendRefusedError } from '@api/services/send-pace';
import axios from 'axios';
import { EventEmitter } from 'events';
import http from 'http';
import qrcode from 'qrcode';
import { inspect } from 'util';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// The numbers already seen are kept in the database, which this suite does without.
vi.hoisted(() => (process.env.DATABASE_SAVE_IS_ON_WHATSAPP = 'false'));

// Fake WhatsApp socket shared with the mocked `makeWASocket` below.
const socketRef = vi.hoisted(() => ({ current: null as any, config: null as any }));
const emitMock = vi.hoisted(() => vi.fn(async () => undefined));
const downloadMock = vi.hoisted(() => vi.fn(async () => Buffer.from('media-bytes')));

vi.mock('baileys', async (importOriginal) => {
  const actual: any = await importOriginal();
  return {
    ...actual,
    default: (config: any) => {
      socketRef.config = config;
      return socketRef.current;
    },
    downloadMediaMessage: downloadMock,
  };
});

vi.mock('@api/server.module', () => ({
  waMonitor: {},
  chatbotController: { emit: vi.fn(async () => undefined) },
  eventManager: { emit: emitMock },
}));

vi.mock('@utils/fetchLatestWaWebVersion', () => ({
  fetchLatestWaWebVersion: vi.fn(async () => ({ version: [2, 3000, 1], isLatest: true })),
}));

vi.mock('@utils/use-multi-file-auth-state-prisma', () => ({
  default: vi.fn(async () => ({
    state: { creds: {}, keys: { get: async () => ({}), set: async () => undefined } },
    saveCreds: vi.fn(async () => undefined),
    removeCreds: vi.fn(async () => undefined),
  })),
}));

function fakeSocket() {
  const ws: any = new EventEmitter();
  ws.close = vi.fn();
  const processors: Array<(events: any) => any> = [];
  const socket: any = {
    ws,
    user: { id: '5511000000000:1@s.whatsapp.net', lid: '1@lid' },
    ev: {
      process: (cb: (events: any) => any) => processors.push(cb),
      emit: vi.fn(),
    },
    sendMessage: vi.fn(async (jid: string, content: any) => ({
      key: { id: 'SENT1', remoteJid: jid, fromMe: true },
      message: content.text ? { conversation: content.text } : {},
      messageTimestamp: 1700000000,
      status: 1,
    })),
    onWhatsApp: vi.fn(async (...jids: string[]) => jids.map((jid) => ({ exists: true, jid }))),
    presenceSubscribe: vi.fn(async () => undefined),
    sendPresenceUpdate: vi.fn(async () => undefined),
    readMessages: vi.fn(async () => undefined),
    requestPairingCode: vi.fn(async () => 'PAIR1234'),
    logout: vi.fn(async () => undefined),
    end: vi.fn(),
    signalRepository: { lidMapping: { getPNForLID: vi.fn() } },
    rejectCall: vi.fn(async () => undefined),
    groupMetadata: vi.fn(async (id: string) => ({ id, subject: 'Grupo', participants: [] })),
    // Feeds a batch of Baileys events to the handler the service registered via ev.process.
    emitEvents: async (events: Record<string, unknown>) => {
      for (const cb of processors) await cb(events);
    },
  };
  return socket;
}

describe('BaileysStartupService contract', () => {
  let BaileysStartupService: any;
  let ConfigService: any;
  let service: any;
  let socket: any;
  // The service wraps the function of the socket, so the transport is kept apart.
  let typing: any;
  const socketTyping = () => typing.mock.calls;
  const prismaRef: { current: any } = { current: null };
  const queryRawRef: { current: any } = { current: null };

  beforeAll(async () => {
    process.env.DATABASE_SAVE_DATA_INSTANCE = 'true';
    process.env.DATABASE_SAVE_DATA_NEW_MESSAGE = 'true';
    ({ BaileysStartupService } = await import('@api/integrations/channel/whatsapp/whatsapp.baileys.service'));
    ({ ConfigService } = await import('@config/env.config'));
  }, 60_000); // Cold imports of Prisma and the Baileys module graph can exceed 10 s on a two-CPU runner.

  beforeEach(async () => {
    emitMock.mockClear();
    socket = fakeSocket();
    socketRef.current = socket;

    // Any model the service touches answers with an empty result; only the writes the
    // assertions care about are spied on explicitly.
    const delegate = (overrides: Record<string, unknown> = {}) =>
      new Proxy(overrides, {
        get: (target, prop: string) =>
          prop in target
            ? target[prop]
            : vi.fn(async (args?: any) => {
                if (prop === 'create') return { id: 'row-1', ...args?.data };
                if (prop === 'findMany') return [];
                if (prop === 'count') return 0;
                return null;
              }),
      });
    queryRawRef.current = vi.fn(async () => []);
    const models = new Map<string, any>();
    const prisma: any = new Proxy(
      {},
      {
        get: (_t, model: string) => {
          if (model === '$queryRaw') return queryRawRef.current;
          if (model === '$executeRaw') return vi.fn(async () => []);
          if (!models.has(model)) {
            models.set(
              model,
              delegate(
                model === 'instance'
                  ? { update: vi.fn(async () => ({})), findUnique: vi.fn(async () => null) }
                  : model === 'message'
                    ? {
                        create: vi.fn(async ({ data }: any) => ({ id: 'row-1', ...data })),
                        findMany: vi.fn(async () => []),
                        update: vi.fn(async ({ data }: any) => data),
                      }
                    : {},
              ),
            );
          }
          return models.get(model);
        },
      },
    );
    const cache = { get: vi.fn(async () => undefined), set: vi.fn(async () => undefined) };

    prismaRef.current = prisma;
    service = new BaileysStartupService(
      new ConfigService(),
      new EventEmitter2Stub(),
      prisma,
      cache as any,
      cache as any,
      cache as any,
      {} as any,
    );
    service.setInstance({ instanceName: 'contract-inst', instanceId: 'inst-id-1', integration: 'WHATSAPP-BAILEYS' });
    typing = socket.sendPresenceUpdate;
    await service.connectToWhatsapp();
  });

  it('checks the instance and its stored sender mapping before automatic answering', async () => {
    vi.stubEnv('VOIP_AUTO_ANSWER_NUMBER', '34600000000');
    vi.stubEnv('VOIP_AUTO_ANSWER_INSTANCE', 'contract-inst');
    try {
      const allow = service.voip.options.allowAutoAnswer;
      const lookup = socket.signalRepository.lidMapping.getPNForLID;
      lookup
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce('34600000001@s.whatsapp.net')
        .mockResolvedValueOnce('34600000000@s.whatsapp.net');
      expect(await allow('111@lid')).toBe(false);
      expect(await allow('111@lid')).toBe(false);
      expect(await allow('111@lid')).toBe(true);
      vi.stubEnv('VOIP_AUTO_ANSWER_INSTANCE', 'other');
      expect(await allow('111@lid')).toBe(false);
      expect(lookup).toHaveBeenCalledTimes(3);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('boots a client through the mocked socket factory', () => {
    expect(service.client).toBe(socket);
  });

  it('emits a QR code, stores it on the instance and marks it connecting', async () => {
    await socket.emitEvents({ 'connection.update': { qr: 'QR-1' } });

    await vi.waitFor(() =>
      expect(emitMock).toHaveBeenCalledWith(
        expect.objectContaining({
          instanceName: 'contract-inst',
          event: 'qrcode.updated',
          data: expect.objectContaining({
            qrcode: expect.objectContaining({
              code: 'QR-1',
              base64: expect.stringMatching(/^data:image\/png;base64,/),
            }),
          }),
        }),
      ),
    );
    expect(service.instance.qrcode.count).toBe(1);
    expect(prismaRef.current.instance.update).toHaveBeenCalledWith({
      where: { id: 'inst-id-1' },
      data: { connectionStatus: 'connecting' },
    });
  });

  it('numbers each QR code in the qrcode.updated event', async () => {
    const counts = () =>
      emitMock.mock.calls
        .map(([arg]: any) => arg)
        .filter((arg) => arg.event === 'qrcode.updated')
        .map((arg) => arg.data.qrcode.count);

    await socket.emitEvents({ 'connection.update': { qr: 'QR-1' } });
    // Each one is drawn in the background, and one that is late is not announced.
    await vi.waitFor(() => expect(counts()).toEqual([1]));
    await socket.emitEvents({ 'connection.update': { qr: 'QR-2' } });
    await vi.waitFor(() => expect(counts()).toEqual([1, 2]));
  });

  it('stores the instance as connecting while the socket connects without a QR code', async () => {
    prismaRef.current.instance.update.mockClear();

    await socket.emitEvents({ 'connection.update': { connection: 'connecting' } });

    await vi.waitFor(() =>
      expect(prismaRef.current.instance.update).toHaveBeenCalledWith({
        where: { id: 'inst-id-1' },
        data: { connectionStatus: 'connecting' },
      }),
    );
  });

  it('stores the open state again after the status was changed outside this socket', async () => {
    await socket.emitEvents({ 'connection.update': { connection: 'open' } });
    await vi.waitFor(() =>
      expect(prismaRef.current.instance.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ connectionStatus: 'open' }) }),
      ),
    );

    // Another path (logout cleanup, instance cleanup) wrote the status straight to the database.
    prismaRef.current.instance.findUnique.mockResolvedValue({ connectionStatus: 'close' });
    prismaRef.current.instance.update.mockClear();

    await socket.emitEvents({ 'connection.update': { connection: 'open' } });
    await vi.waitFor(() =>
      expect(prismaRef.current.instance.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ connectionStatus: 'open' }) }),
      ),
    );
  });

  it('closes the previous socket when it connects again', async () => {
    const previous = socket;
    socket = fakeSocket();
    socketRef.current = socket;

    await service.connectToWhatsapp();

    expect(previous.end).toHaveBeenCalled();
    expect(previous.ws.close).toHaveBeenCalled();
    expect(service.client).toBe(socket);
  });

  it('ignores connection updates from a socket that was already replaced', async () => {
    const replaced = socket;
    socket = fakeSocket();
    socketRef.current = socket;
    await service.connectToWhatsapp();
    prismaRef.current.instance.update.mockClear();

    await replaced.emitEvents({ 'connection.update': { connection: 'open' } });
    await service.eventProcessingQueue;
    await new Promise((resolve) => setImmediate(resolve));

    expect(service.connectionStatus.state).not.toBe('open');
    expect(prismaRef.current.instance.update).not.toHaveBeenCalled();
  });

  it('reports the open state with the logged-in JID once the socket is connected', async () => {
    await socket.emitEvents({ 'connection.update': { connection: 'open' } });

    await vi.waitFor(() => expect(service.connectionStatus.state).toBe('open'));
    expect(service.instance.wuid).toBe('5511000000000@s.whatsapp.net');
    // The state changes first; the event goes out once the state is stored.
    await vi.waitFor(() =>
      expect(emitMock).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'connection.update',
          data: expect.objectContaining({ instance: 'contract-inst', state: 'open' }),
        }),
      ),
    );
  });

  it.each([401, 403, 440, 429])('persists and announces a stop for %i', async (statusCode) => {
    await socket.emitEvents({
      'connection.update': { connection: 'close', lastDisconnect: { error: { output: { statusCode } } } },
    });
    await vi.waitFor(() =>
      expect(emitMock).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'connection.update',
          data: expect.objectContaining({ state: 'close', stopped: true, reason: String(statusCode) }),
        }),
      ),
    );
    expect(prismaRef.current.instance.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { connectionStatus: 'close', sendStop: String(statusCode) } }),
    );
  });

  // Only 401, 403 and 440 close the session: a rate warning pauses the sends and keeps the voice calls up.
  const expectPause = async (reason: string | undefined) => {
    const { updateMany } = prismaRef.current.instance;
    expect(socket.end).not.toHaveBeenCalled();
    if (!reason) return expect(updateMany).not.toHaveBeenCalled();
    expect(updateMany).toHaveBeenCalledWith({ where: { id: 'inst-id-1', sendStop: null }, data: { sendStop: reason } });
    await vi.waitFor(() =>
      expect(emitMock).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'connection.update',
          data: expect.objectContaining({ stopped: true, reason }),
        }),
      ),
    );
  };

  it.each([401, 403, 429])('handles outgoing ACK %i without closing the session', async (code) => {
    prismaRef.current.instance.updateMany = vi.fn(async () => ({ count: 1 }));
    await socket.emitEvents({
      'messages.update': [
        {
          key: { id: 'a', remoteJid: '1001@lid', fromMe: true },
          update: { status: 0, messageStubParameters: [String(code)] },
        },
      ],
    });
    await service.eventProcessingQueue;
    await expectPause(code === 429 ? '429' : undefined);
  });

  it('pauses the sends and keeps the session when WhatsApp refuses to read a group', async () => {
    prismaRef.current.instance.updateMany = vi.fn(async () => ({ count: 1 }));
    socket.groupMetadata = vi.fn(async () => {
      throw Object.assign(new Error('rate-overlimit'), { data: 429 });
    });
    const get = service.configService.get.bind(service.configService);
    vi.spyOn(service.configService, 'get').mockImplementation((key: any) =>
      key === 'CACHE' ? { LOCAL: { ENABLED: true } } : get(key),
    );
    await service.updateGroupMetadataCache('1203@g.us');
    await expectPause('429');
  });

  describe('typing notices without the human pace', () => {
    const jid = '1001@s.whatsapp.net';
    const typed = () => socketTyping().map(([type]: [string]) => type);
    const whole = ['available', 'composing', 'paused', 'unavailable'];

    it('goes offline after /chat/sendPresence', async () => {
      await service.sendPresence({ number: jid, presence: 'composing', delay: 1 });
      expect(typed()).toEqual(whole);
    });

    it.each([false, true])('goes offline after a message with delay (the send fails: %s)', async (fails) => {
      if (fails)
        socket.sendMessage = service.client.sendMessage = vi.fn(async () => Promise.reject(new Error('closed')));
      const send = service.textMessage({ number: jid, text: 'hola', delay: 1, linkPreview: false });
      await (fails ? expect(send).rejects.toThrow() : send);
      expect(typed()).toEqual(whole);
    });

    it('goes offline when the provider of a bot fails or never answers', async () => {
      const failing = service.whileTyping(jid, async () => Promise.reject(new Error('provider down')));
      await expect(failing).rejects.toThrow('provider down');
      expect(typed()).toEqual(whole);
      vi.useFakeTimers();
      try {
        void service.whileTyping(jid, () => new Promise(() => undefined));
        await vi.advanceTimersByTimeAsync(121_000);
        expect(typed().slice(-2)).toEqual(['paused', 'unavailable']);
      } finally {
        vi.useRealTimers();
      }
    });

    it('is offline before the message waits for the quota', async () => {
      let before: string[];
      socket.sendMessage = service.client.sendMessage = vi.fn(async (to: string) => {
        before = typed();
        return { key: { id: 'S', remoteJid: to, fromMe: true }, message: { conversation: 'x' }, messageTimestamp: 1 };
      });
      await service.textMessage({ number: jid, text: 'hola', delay: 1, linkPreview: false });
      expect(before).toEqual(whole);
    });

    it('sends through the new connection when the old one closes during the delay', async () => {
      const newer = { ...service.client, sendMessage: vi.fn(service.client.sendMessage) };
      typing.mockImplementation(async (type: string) => {
        if (type === 'composing') service.client = newer;
        if (type === 'paused') throw new Error('Connection Closed');
      });
      await service.textMessage({ number: jid, text: 'hola', delay: 1, linkPreview: false });
      expect(newer.sendMessage).toHaveBeenCalledTimes(1);
    });

    it('keeps `available` for one chat only for its delay, and subscribes', async () => {
      await service.sendPresence({ number: jid, presence: 'available', delay: 1 });
      expect(socket.presenceSubscribe).toHaveBeenCalledWith(jid);
      await service.sendPresence({ number: jid, presence: 'composing', delay: 1 });
      expect(typed()).toEqual(['available', 'unavailable', ...whole]);
    });

    it('does not turn off alwaysOnline with `unavailable` for one chat', async () => {
      service.localSettings.alwaysOnline = true;
      await service.sendPresence({ number: jid, presence: 'unavailable', delay: 1 });
      await service.sendPresence({ number: jid, presence: 'composing', delay: 1 });
      expect(typed()).toEqual(['available', 'composing', 'paused']);
    });

    it('goes offline when a send with limits fails', async () => {
      const { instance } = prismaRef.current;
      instance.findUniqueOrThrow = vi.fn(async () => ({ sendLimits: { ...defaults, typingMs: 1 } }));
      instance.updateMany = vi.fn(async () => ({ count: 1 }));
      typing.mockImplementation(async (type: string) => {
        if (type === 'composing') throw new Error('closed');
      });
      await expect(service.client.sendMessage(jid, { text: 'hola' })).rejects.toThrow('closed');
      expect(typed()).toEqual(['available', 'composing', 'unavailable']);
    });

    it('keeps the instance online when alwaysOnline is on', async () => {
      service.localSettings.alwaysOnline = true;
      await service.sendPresence({ number: jid, presence: 'recording', delay: 1 });
      expect(typed()).toEqual(['available', 'recording', 'paused']);
    });
  });

  describe('human pace', () => {
    beforeEach(() => {
      prismaRef.current.instance.findUnique = vi.fn(async () => ({ sendLimits: { pace: {} } }));
    });

    it('ignores the typing asked for by anyone else and keeps the online status', async () => {
      const typed = service.client.sendPresenceUpdate;
      await typed('composing', '1001@s.whatsapp.net');
      await service.sendPresence({ number: '1001', presence: 'composing', delay: 60_000 });
      await typed('available');
      expect(socketTyping()).toEqual([['available']]);
    });

    it.each([
      ['off', false, undefined, ['available', 'unavailable']],
      ['on', true, undefined, ['available']],
      ['off, but online was asked for', false, 'available', ['available', 'available']],
      ['on, but offline was asked for', true, 'unavailable', ['unavailable', 'available', 'unavailable']],
    ])(
      'goes back to its own online status after typing: alwaysOnline %s',
      async (_name, alwaysOnline, asked, expected) => {
        const pace = { ...withFullPace({ ...defaults, pace: {} }).pace, shortMinMs: 100, shortMaxMs: 101 };
        const { instance } = prismaRef.current;
        instance.findUniqueOrThrow = vi.fn(async () => ({ sendLimits: { ...defaults, pace } }));
        instance.updateMany = vi.fn(async () => ({ count: 1 }));
        service.localSettings.alwaysOnline = alwaysOnline;
        if (asked) await service.setPresence({ presence: asked });
        await service.client.sendMessage('1001@s.whatsapp.net', { image: { url: 'x' } });
        expect(
          socketTyping()
            .filter(([, jid]) => !jid)
            .map(([type]) => type),
        ).toEqual(expected);
      },
    );

    it('sends the items of an album without counting them again', async () => {
      const { instance } = prismaRef.current;
      instance.findUniqueOrThrow = vi.fn(async () => ({ sendLimits: { perMinute: 1, perDay: 1, pace: {} } }));
      instance.updateMany = vi.fn(async () => ({ count: 1 }));
      for (const id of ['1', '2'])
        await service.client.sendMessage('1001@s.whatsapp.net', { image: { url: id }, albumParentKey: { id: 'A' } });
      expect(instance.updateMany).not.toHaveBeenCalled();
      expect(socketTyping()).toEqual([]);
    });

    it('reports a partly refused invite as sent, so the caller does not repeat it', async () => {
      service.inviteCode = vi.fn(async () => ({ inviteUrl: 'https://chat.example.test/x' }));
      const sending = vi.spyOn(service, 'sendMessageWithTyping');
      sending.mockResolvedValueOnce({}).mockRejectedValueOnce({ status: 400, message: ['Envio suspenso'] });
      const sent = await service.sendInvite({ groupJid: '1203@g.us', numbers: ['34600000001', '34600000002'] });
      expect(sent).toMatchObject({ send: true, refused: [{ reason: 'Envio suspenso' }] });
      sending.mockRejectedValue(new SendRefusedError('Limite', 1000));
      const none = service.sendInvite({ groupJid: '1203@g.us', numbers: ['34600000001', '34600000002'] });
      await expect(none).rejects.toMatchObject({ status: 429 });
    });

    it('replaces the delay of the caller instead of adding both', async () => {
      const sending = service.textMessage({ number: '5511999999999', text: 'oi', delay: 60_000 });
      const late = new Promise((resolve) => setTimeout(resolve, 2000, 'late'));
      expect(await Promise.race([sending, late])).not.toBe('late');
    });

    it('does not mark as read on arrival, even with readMessages on', async () => {
      const upsert = (id: string) =>
        socket.emitEvents({
          'messages.upsert': {
            type: 'notify',
            messages: [
              {
                key: { id, remoteJid: '5511999999999@s.whatsapp.net', fromMe: false },
                messageTimestamp: 1700000001,
                message: { conversation: 'oi' },
              },
            ],
          },
        });
      service.localSettings.readMessages = true;
      await upsert('IN-PACED');
      await service.eventProcessingQueue;
      expect(socket.readMessages).not.toHaveBeenCalled();
      prismaRef.current.instance.findUnique = vi.fn(async () => ({ sendLimits: null }));
      await upsert('IN-PLAIN');
      await service.eventProcessingQueue;
      expect(socket.readMessages).toHaveBeenCalledTimes(1);
    });
  });

  it('only clears disconnect stops on explicit connect', async () => {
    const updateMany = vi.fn();
    prismaRef.current.instance.updateMany = updateMany;
    await service.releaseDisconnectStop();
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: 'inst-id-1', sendStop: { in: ['401', '403', '440'] } },
      data: { sendStop: null },
    });
  });

  it.each([403, 440, 429])('preserves the paired session on a temporary %i close', async (statusCode) => {
    service.instance.wuid = '1001@s.whatsapp.net';
    const emit = vi.spyOn(service.eventEmitter, 'emit');
    await socket.emitEvents({
      'connection.update': { connection: 'close', lastDisconnect: { error: { output: { statusCode } } } },
    });
    await service.eventProcessingQueue;
    expect(service.connectionStatus.state).toBe('close');
    expect(emit).not.toHaveBeenCalledWith('logout.instance', 'contract-inst', 'inner');
  });

  it('does not reconnect after a loggedOut close (401) and reports the instance as closed', async () => {
    await socket.emitEvents({ 'connection.update': { qr: 'QR-1' } });
    await vi.waitFor(() => expect(service.instance.qrcode.count).toBe(1));

    const reconnect = vi.spyOn(service, 'connectToWhatsapp');
    await socket.emitEvents({
      'connection.update': { connection: 'close', lastDisconnect: { error: { output: { statusCode: 401 } } } },
    });

    await vi.waitFor(() =>
      expect(emitMock).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'status.instance',
          data: expect.objectContaining({ instance: 'contract-inst', status: 'closed', disconnectionReasonCode: 401 }),
        }),
      ),
    );
    expect(prismaRef.current.instance.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ connectionStatus: 'close', disconnectionReasonCode: 401 }),
      }),
    );
    expect(reconnect).not.toHaveBeenCalled();
  });

  it('still emits the QR code when WhatsApp refuses the pairing code', async () => {
    service.phoneNumber = '5511999999999';
    socket.requestPairingCode = vi.fn(async () => {
      throw Object.assign(new Error('rate-overlimit'), { data: { code: 429 } });
    });

    await socket.emitEvents({ 'connection.update': { qr: 'QR-1' } });

    await vi.waitFor(
      () =>
        expect(emitMock).toHaveBeenCalledWith(
          expect.objectContaining({
            event: 'qrcode.updated',
            data: expect.objectContaining({ qrcode: expect.objectContaining({ code: 'QR-1', pairingCode: null }) }),
          }),
        ),
      { timeout: 3000 },
    );
    expect(socket.requestPairingCode).toHaveBeenCalledWith('5511999999999');
  });

  describe('pairing code', () => {
    const qrEvent = (code: string) =>
      vi.waitFor(
        () => {
          const call = emitMock.mock.calls.find(
            ([e]: any[]) => e?.event === 'qrcode.updated' && e?.data?.qrcode?.code === code,
          ) as any[] | undefined;
          expect(call).toBeDefined();
          return call[0].data.qrcode;
        },
        { timeout: 3000 },
      );

    beforeEach(() => {
      service.phoneNumber = '5511999999999';
    });

    it('keeps the same pairing code while the QR codes rotate on the same socket', async () => {
      socket.requestPairingCode = vi.fn().mockResolvedValueOnce('PAIR1111').mockResolvedValue('PAIR2222');

      await socket.emitEvents({ 'connection.update': { qr: 'QR-1' } });
      expect((await qrEvent('QR-1')).pairingCode).toBe('PAIR1111');
      await socket.emitEvents({ 'connection.update': { qr: 'QR-2' } });

      expect((await qrEvent('QR-2')).pairingCode).toBe('PAIR1111');
      expect(service.qrCode.pairingCode).toBe('PAIR1111');
      expect(socket.requestPairingCode).toHaveBeenCalledTimes(1);
    });

    it('does not ask again after WhatsApp refuses the code, and says why', async () => {
      socket.requestPairingCode = vi.fn(async () => {
        throw Object.assign(new Error('rate-overlimit'), { data: 429 });
      });

      await socket.emitEvents({ 'connection.update': { qr: 'QR-1' } });
      await qrEvent('QR-1');
      await socket.emitEvents({ 'connection.update': { qr: 'QR-2' } });

      expect(await qrEvent('QR-2')).toEqual(
        expect.objectContaining({ pairingCode: null, pairingCodeError: 'rate-overlimit' }),
      );
      expect(service.qrCode.pairingCodeError).toBe('rate-overlimit');
      expect(socket.requestPairingCode).toHaveBeenCalledTimes(1);
    });

    it('does not carry a refused code into a new socket', async () => {
      socket.requestPairingCode = vi.fn(async () => {
        throw new Error('rate-overlimit');
      });
      await socket.emitEvents({ 'connection.update': { qr: 'QR-1' } });
      await qrEvent('QR-1');
      socket = fakeSocket();
      socketRef.current = socket;

      await service.connectToWhatsapp(service.phoneNumber);

      expect(service.qrCode).toEqual(expect.objectContaining({ pairingCode: null, pairingCodeError: undefined }));
    });

    it('asks for a new code on a new socket', async () => {
      await socket.emitEvents({ 'connection.update': { qr: 'QR-1' } });
      await qrEvent('QR-1');
      socket = fakeSocket();
      socket.requestPairingCode = vi.fn(async () => 'PAIR3333');
      socketRef.current = socket;
      await service.connectToWhatsapp('5511999999999');

      await socket.emitEvents({ 'connection.update': { qr: 'QR-9' } });

      expect((await qrEvent('QR-9')).pairingCode).toBe('PAIR3333');
    });
  });

  describe('reconnection', () => {
    const close = async (statusCode: number) => {
      await socket.emitEvents({
        'connection.update': { connection: 'close', lastDisconnect: { error: { output: { statusCode } } } },
      });
      await service.eventProcessingQueue;
      // connectionUpdate runs unawaited inside the queue; setImmediate is not faked.
      await new Promise((resolve) => setImmediate(resolve));
    };

    beforeEach(async () => {
      await socket.emitEvents({ 'connection.update': { qr: 'QR-1' } });
      await vi.waitFor(() => expect(service.instance.qrcode.count).toBe(1));
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    const pair = () => {
      service.instance.authState.state.creds.me = { id: socket.user.id };
    };

    it('reconnects a paired session after a dropped connection (408), backing off on the next attempt', async () => {
      pair();
      const reconnect = vi.spyOn(service, 'connectToWhatsapp').mockResolvedValue(socket);

      await close(408);
      vi.advanceTimersByTime(2_999);
      expect(reconnect).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(reconnect).toHaveBeenCalledTimes(1);

      await close(408);
      vi.advanceTimersByTime(5_999);
      expect(reconnect).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(1);
      expect(reconnect).toHaveBeenCalledTimes(2);
    });

    it('restarts on a new socket without a second reconnect from the closed one', async () => {
      pair();
      const reconnect = vi.spyOn(service, 'connectToWhatsapp').mockResolvedValue(socket);

      await service.restartConnection();
      expect(reconnect).toHaveBeenCalledTimes(1);

      // The closed socket reports its own close with the error it was ended with.
      const [restartError] = socket.end.mock.calls.at(-1);
      await socket.emitEvents({
        'connection.update': { connection: 'close', lastDisconnect: { error: restartError } },
      });
      await service.eventProcessingQueue;
      await new Promise((resolve) => setImmediate(resolve));
      vi.advanceTimersByTime(60_000);

      expect(reconnect).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['a phone that was unlinked', true, 401, 424],
      ['a phone that lost the connection', true, 408, 200],
      ['nobody, without network', false, 408, 424],
    ])('connect answers for %s', async (_, isPaired, reason, status) => {
      const { InstanceController } = await import('@api/controllers/instance.controller');
      if (isPaired) pair();
      const controller = Object.assign(Object.create(InstanceController.prototype), {
        logger: { error: vi.fn() },
        waMonitor: { waInstances: { one: service } },
      });
      service.stateConnection = { state: 'close' };
      let wait: () => void;
      const isWaiting = new Promise<void>((resolve) => (wait = resolve));
      vi.spyOn(service, 'connectToWhatsapp').mockImplementation(async () => {
        await close(reason);
        setImmediate(wait);
      });

      const answer = controller.connectToWhatsapp({ instanceName: 'one' }).then(
        () => 200,
        (error: any) => error.status,
      );
      await isWaiting;
      vi.advanceTimersByTime(2_000);
      expect(await answer).toBe(status);
    });

    it('stores the instance as closed while it waits to reconnect', async () => {
      pair();
      vi.spyOn(service, 'connectToWhatsapp').mockResolvedValue(socket);
      prismaRef.current.instance.update.mockClear();

      await close(408);
      await vi.waitFor(() =>
        expect(prismaRef.current.instance.update).toHaveBeenCalledWith(
          expect.objectContaining({ data: expect.objectContaining({ connectionStatus: 'close' }) }),
        ),
      );
    });

    it('stops reconnecting after the configured number of attempts and says so', async () => {
      pair();
      const { ReconnectCircuit } = await import('@api/integrations/channel/whatsapp/baileys-reconnect');
      service.reconnectCircuit = new ReconnectCircuit({
        MAX_ATTEMPTS: 2,
        CIRCUIT_MAX_DROPS: 0,
        CIRCUIT_WINDOW_MS: 1_800_000,
        STABLE_MS: 120_000,
      });
      const reconnect = vi.spyOn(service, 'connectToWhatsapp').mockResolvedValue(socket);

      await close(428);
      vi.advanceTimersByTime(3_000);
      await close(428);
      vi.advanceTimersByTime(6_000);
      expect(reconnect).toHaveBeenCalledTimes(2);

      await close(428);
      vi.advanceTimersByTime(60_000);
      expect(reconnect).toHaveBeenCalledTimes(2);
      expect(emitMock).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'connection.update',
          data: expect.objectContaining({ state: 'close', reconnectStopped: 'attemptLimit' }),
        }),
      );
    });

    it('stays closed on 408 before pairing, when the QR codes ran out', async () => {
      const reconnect = vi.spyOn(service, 'connectToWhatsapp').mockResolvedValue(socket);

      await close(408);
      vi.advanceTimersByTime(60_000);

      expect(reconnect).not.toHaveBeenCalled();
      expect(emitMock).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'status.instance',
          data: expect.objectContaining({ status: 'closed', disconnectionReasonCode: 408 }),
        }),
      );
    });

    it('drops a pending reconnect when the session is ended while waiting', async () => {
      pair();
      const reconnect = vi.spyOn(service, 'connectToWhatsapp').mockResolvedValue(socket);

      await close(408);
      service.endSession = true;
      vi.advanceTimersByTime(60_000);

      expect(reconnect).not.toHaveBeenCalled();
    });

    it('drops a pending reconnect when the instance connects again before it fires', async () => {
      pair();
      await close(408);
      await service.connectToWhatsapp();

      const reconnect = vi.spyOn(service, 'connectToWhatsapp').mockResolvedValue(socket);
      vi.advanceTimersByTime(60_000);

      expect(reconnect).not.toHaveBeenCalled();
    });

    it('does not reconnect when another client replaced the session (440)', async () => {
      const reconnect = vi.spyOn(service, 'connectToWhatsapp').mockResolvedValue(socket);

      await close(440);
      vi.advanceTimersByTime(60_000);

      expect(reconnect).not.toHaveBeenCalled();
      expect(emitMock).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'status.instance',
          data: expect.objectContaining({ status: 'closed', disconnectionReasonCode: 440 }),
        }),
      );
    });

    it('reconnects on the logout that follows a 515 restart', async () => {
      const reconnect = vi.spyOn(service, 'connectToWhatsapp').mockResolvedValue(socket);

      socket.ws.emit('CB:stream:error', { tag: 'stream:error', attrs: { code: '515' } });
      await close(401);
      vi.advanceTimersByTime(3_000);

      expect(reconnect).toHaveBeenCalledTimes(1);
    });

    it('does not reconnect when the logout comes from a 516 stream error after a 515 restart', async () => {
      const reconnect = vi.spyOn(service, 'connectToWhatsapp').mockResolvedValue(socket);

      socket.ws.emit('CB:stream:error', { tag: 'stream:error', attrs: { code: '515' } });
      socket.ws.emit('CB:stream:error', { tag: 'stream:error', attrs: { code: '516' } });
      await close(401);
      vi.advanceTimersByTime(60_000);

      expect(reconnect).not.toHaveBeenCalled();
    });
  });

  describe('message lookup for Baileys', () => {
    const secret = Buffer.alloc(32, 7);
    const pollRow = {
      key: { id: 'POLL-1', remoteJid: ['5511988887777', 's.whatsapp.net'].join('@'), fromMe: false },
      message: {
        pollCreationMessage: { name: 'Almoço?', options: [{ optionName: 'sim' }] },
        messageContextInfo: { messageSecret: secret.toString('base64') },
      },
    };

    it('returns undefined when the message is not stored, so Baileys does not resend an empty one', async () => {
      vi.spyOn(service, 'getMessage').mockResolvedValue(undefined);

      expect(await service.getMessageForBaileys({ id: 'GONE', remoteJid: pollRow.key.remoteJid, fromMe: true })).toBe(
        undefined,
      );
    });

    it("returns someone else's poll with its secret as bytes", async () => {
      vi.spyOn(service, 'getMessage').mockResolvedValue(pollRow);

      const message = await service.getMessageForBaileys({ ...pollRow.key });

      expect(message.pollCreationMessage).toEqual(pollRow.message.pollCreationMessage);
      expect(Buffer.isBuffer(message.messageContextInfo.messageSecret)).toBe(true);
      expect(message.messageContextInfo.messageSecret.equals(secret)).toBe(true);
    });

    it('does not answer a key whose fromMe differs from the stored message', async () => {
      vi.spyOn(service, 'getMessage').mockResolvedValue(pollRow);

      expect(await service.getMessageForBaileys({ ...pollRow.key, fromMe: true })).toBe(undefined);
    });
  });

  it('emits an incoming text message with its conversation text and pushName', async () => {
    const key = { id: 'IN-1', remoteJid: '5511999999999@s.whatsapp.net', fromMe: false };
    await socket.emitEvents({
      'messages.upsert': {
        type: 'notify',
        messages: [{ key, pushName: 'Maria', message: { conversation: 'oi' }, messageTimestamp: 1700000000 }],
      },
    });
    await service.eventProcessingQueue;

    expect(emitMock).toHaveBeenCalledWith(
      expect.objectContaining({
        instanceName: 'contract-inst',
        event: 'messages.upsert',
        data: expect.objectContaining({
          key: expect.objectContaining({ id: 'IN-1', remoteJid: '5511999999999@s.whatsapp.net', fromMe: false }),
          pushName: 'Maria',
          messageType: 'conversation',
          message: expect.objectContaining({ conversation: 'oi' }),
        }),
      }),
    );
    expect(prismaRef.current.message.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ instanceId: 'inst-id-1' }) }),
    );
  });

  it('sends the base64 of an image received in a chat with disappearing messages', async () => {
    service.localWebhook.enabled = true;
    service.localWebhook.webhookBase64 = true;
    const key = { id: 'IN-EPH', remoteJid: ['5511', '900000002@s.whatsapp.net'].join(''), fromMe: false };
    await socket.emitEvents({
      'messages.upsert': {
        type: 'notify',
        messages: [
          {
            key,
            pushName: 'Maria',
            messageTimestamp: 1700000002,
            message: { ephemeralMessage: { message: { imageMessage: { mimetype: 'image/jpeg', caption: 'foto' } } } },
          },
        ],
      },
    });
    await service.eventProcessingQueue;

    expect(emitMock).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'messages.upsert',
        data: expect.objectContaining({
          messageType: 'imageMessage',
          message: expect.objectContaining({ base64: Buffer.from('media-bytes').toString('base64') }),
        }),
      }),
    );
  });

  describe('connection lifecycle and events', () => {
    const jid = ['5511', '900000003@s.whatsapp.net'].join('');
    const group = ['120363', '000000001@g.us'].join('');
    const settle = async () => {
      await service.eventProcessingQueue;
      await new Promise((resolve) => setImmediate(resolve));
    };
    const emitted = (event: string) =>
      emitMock.mock.calls.map(([arg]: any) => arg).filter((arg) => arg.event === event);

    it('pairs again after a logout: the QR count starts over and the 515 restart reconnects', async () => {
      await socket.emitEvents({ 'connection.update': { qr: 'QR-1' } });
      await vi.waitFor(() => expect(service.instance.qrcode.count).toBe(1));

      await service.logoutInstance();
      socket = fakeSocket();
      socketRef.current = socket;
      await service.connectToWhatsapp();

      await socket.emitEvents({ 'connection.update': { qr: 'QR-2' } });
      await vi.waitFor(() => expect(service.instance.qrcode.code).toBe('QR-2'));
      expect(service.instance.qrcode.count).toBe(1);

      const reconnect = vi.spyOn(service, 'connectToWhatsapp').mockResolvedValue(socket);
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        socket.ws.emit('CB:stream:error', { tag: 'stream:error', attrs: { code: '515' } });
        await socket.emitEvents({
          'connection.update': { connection: 'close', lastDisconnect: { error: { output: { statusCode: 515 } } } },
        });
        await settle();
        vi.advanceTimersByTime(3_000);
      } finally {
        vi.useRealTimers();
      }
      expect(reconnect).toHaveBeenCalledTimes(1);
    });

    it('drops a QR code that finishes drawing after a logout and a newer QR code', async () => {
      const draw = vi.spyOn(qrcode, 'toDataURL') as any;
      const finish = new Map<string, () => void>();
      draw.mockImplementation((code: string, _options: unknown, done: (error: null, image: string) => void) =>
        finish.set(code, () => done(null, `image of ${code}`)),
      );

      try {
        await socket.emitEvents({ 'connection.update': { qr: 'QR-1' } });
        await vi.waitFor(() => expect(finish.has('QR-1')).toBe(true));

        await service.logoutInstance();
        finish.get('QR-1')!();
        expect(service.instance.qrcode.code).toBeUndefined();

        socket = fakeSocket();
        socketRef.current = socket;
        await service.connectToWhatsapp();
        await socket.emitEvents({ 'connection.update': { qr: 'QR-2' } });
        await vi.waitFor(() => expect(finish.has('QR-2')).toBe(true));

        finish.get('QR-2')!();
        finish.get('QR-1')!();
        expect(service.instance.qrcode).toMatchObject({ code: 'QR-2', base64: 'image of QR-2', count: 1 });
        expect(emitted('qrcode.updated').map(({ data }) => data.qrcode.code)).toEqual(['QR-2']);
      } finally {
        draw.mockRestore();
      }
    });

    it('drops a QR code that finishes drawing after a newer one of the same pairing', async () => {
      const draw = vi.spyOn(qrcode, 'toDataURL') as any;
      const finish = new Map<string, () => void>();
      draw.mockImplementation((code: string, _options: unknown, done: (error: null, image: string) => void) =>
        finish.set(code, () => done(null, `image of ${code}`)),
      );

      try {
        for (const code of ['QR-1', 'QR-2', 'QR-3']) {
          await socket.emitEvents({ 'connection.update': { qr: code } });
          await vi.waitFor(() => expect(finish.has(code)).toBe(true));
        }
        const announced = () => emitted('qrcode.updated').map(({ data }) => [data.qrcode.code, data.qrcode.count]);

        finish.get('QR-2')!();
        finish.get('QR-1')!();
        expect(service.instance.qrcode).toMatchObject({ code: 'QR-2', base64: 'image of QR-2', count: 3 });
        expect(announced()).toEqual([['QR-2', 2]]);

        finish.get('QR-3')!();
        expect(service.instance.qrcode).toMatchObject({ code: 'QR-3', base64: 'image of QR-3', count: 3 });
        expect(announced()).toEqual([
          ['QR-2', 2],
          ['QR-3', 3],
        ]);
      } finally {
        draw.mockRestore();
      }
    });

    it('drops a QR code that finishes drawing after its connection was replaced', async () => {
      let finish: (() => void) | undefined;
      const draw = vi.spyOn(qrcode, 'toDataURL') as any;
      draw.mockImplementation((_code: string, _options: unknown, done: (error: null, image: string) => void) => {
        finish = () => done(null, 'late image');
      });

      try {
        await socket.emitEvents({ 'connection.update': { qr: 'QR-1' } });
        await vi.waitFor(() => expect(finish).toBeDefined());

        socketRef.current = fakeSocket();
        await service.connectToWhatsapp();
        finish!();
        expect(service.instance.qrcode.code).toBeUndefined();
        expect(emitted('qrcode.updated')).toHaveLength(0);
      } finally {
        draw.mockRestore();
      }
    });

    it('clears the stored credentials when WhatsApp rejects them (401) before any QR code', async () => {
      const authState = vi.mocked((await import('@utils/use-multi-file-auth-state-prisma')).default);
      const before = authState.mock.results.length;
      await socket.emitEvents({
        'connection.update': { connection: 'close', lastDisconnect: { error: { output: { statusCode: 401 } } } },
      });
      await settle();

      const states = await Promise.all(authState.mock.results.slice(before).map((result: any) => result.value));
      expect(states.some((state: any) => state.removeCreds.mock.calls.length > 0)).toBe(true);
    });

    it('gives Baileys an http(s) agent for media uploads through a proxy', async () => {
      prismaRef.current.proxy.findUnique = vi.fn(async () => ({
        enabled: true,
        host: '127.0.0.1',
        port: '3128',
        protocol: 'http',
        username: '',
        password: '',
      }));
      socket = fakeSocket();
      socketRef.current = socket;
      await service.connectToWhatsapp();

      expect(socketRef.config.agent).toBeInstanceOf(http.Agent);
      expect(socketRef.config.fetchAgent).toBeInstanceOf(http.Agent);
    });

    it('emits delivery and read receipts of group messages', async () => {
      await socket.emitEvents({
        'message-receipt.update': [
          {
            key: { id: 'G-1', remoteJid: group, fromMe: true },
            receipt: { userJid: jid, receiptTimestamp: 1700000000 },
          },
          { key: { id: 'G-1', remoteJid: group, fromMe: true }, receipt: { userJid: jid, readTimestamp: 1700000001 } },
        ],
      });
      await settle();

      expect(emitted('messages.update').map((call) => call.data.status)).toEqual(['DELIVERY_ACK', 'READ']);
      expect(emitted('messages.update')[0].data).toEqual(
        expect.objectContaining({ keyId: 'G-1', remoteJid: group, participant: jid }),
      );
    });

    it('stores the error status of an outgoing message and marks it failed in Chatwoot', async () => {
      const stored = { id: 'row-9', key: { id: 'OUT-1', remoteJid: jid, fromMe: true }, chatwootMessageId: 55 };
      queryRawRef.current.mockResolvedValue([stored]);
      service.configService.get('CHATWOOT').ENABLED = true;
      service.localChatwoot.enabled = true;
      service.chatwootService.markMessageAsFailed = vi.fn(async () => undefined);

      await socket.emitEvents({
        'messages.update': [
          { key: { id: 'OUT-1', remoteJid: jid, fromMe: true }, update: { status: 0, messageStubParameters: ['479'] } },
        ],
      });
      await settle();

      expect(prismaRef.current.message.update).toHaveBeenCalledWith({
        where: { id: 'row-9' },
        data: { status: 'ERROR' },
      });
      expect(service.chatwootService.markMessageAsFailed).toHaveBeenCalledWith(
        stored,
        expect.objectContaining({ status: 'ERROR', code: '479', keyId: 'OUT-1', remoteJid: jid }),
      );
      expect(emitted('messages.update').map((call) => call.data.status)).toEqual(['ERROR']);
    });

    it('keeps the unread count of chats from the history sync', async () => {
      await socket.emitEvents({
        'messaging-history.set': { chats: [{ id: jid, unreadCount: 3 }], contacts: [], messages: [], isLatest: true },
      });
      await settle();

      expect(emitted('chats.set')[0].data).toEqual([expect.objectContaining({ remoteJid: jid, unreadMessages: 3 })]);
    });

    it('forwards archived, pinned and unread state in chats.update', async () => {
      await socket.emitEvents({ 'chats.update': [{ id: jid, archived: true, pinned: 1700000000, unreadCount: 0 }] });
      await settle();

      expect(emitted('chats.update')[0].data).toEqual([
        expect.objectContaining({ remoteJid: jid, archived: true, pinned: 1700000000, unreadCount: 0 }),
      ]);
    });

    const withGroupCache = () => {
      const get = service.configService.get.bind(service.configService);
      vi.spyOn(service.configService, 'get').mockImplementation((key: string) =>
        key === 'CACHE' ? { ...get(key), LOCAL: { ENABLED: true, TTL: 60 } } : get(key),
      );
    };

    it('caches full group metadata from groups.update without fetching the group again', async () => {
      withGroupCache();
      await socket.emitEvents({
        'groups.update': [{ id: group, subject: 'Grupo', participants: [{ id: jid, admin: null }] }],
      });
      await settle();
      expect(socket.groupMetadata).not.toHaveBeenCalled();

      await socket.emitEvents({ 'groups.update': [{ id: group, subject: 'Novo nome' }] });
      await settle();
      expect(socket.groupMetadata).toHaveBeenCalledWith(group);
    });

    it('does not fetch group metadata on a group update when there is no cache to keep it', async () => {
      await socket.emitEvents({ 'groups.update': [{ id: group, subject: 'Novo nome' }] });
      await settle();

      expect(socket.groupMetadata).not.toHaveBeenCalled();
    });

    it('does not emit receipts of one-to-one messages twice', async () => {
      await socket.emitEvents({
        'message-receipt.update': [
          { key: { id: 'P-1', remoteJid: jid, fromMe: true }, receipt: { userJid: jid, receiptTimestamp: 1700000000 } },
          { key: { id: 'P-1', remoteJid: jid, fromMe: true }, receipt: { userJid: jid, playedTimestamp: 1700000001 } },
        ],
      });
      await settle();

      expect(emitted('messages.update')).toHaveLength(0);
    });

    it('tells webhook consumers when a chat is unpinned', async () => {
      await socket.emitEvents({ 'chats.update': [{ id: jid, pinned: null }] });
      await settle();

      expect(emitted('chats.update')[0].data).toEqual([expect.objectContaining({ remoteJid: jid, pinned: 0 })]);
    });

    it('keeps sending unreadMessages 0 in chats.upsert when WhatsApp sends no count', async () => {
      await socket.emitEvents({ 'chats.upsert': [{ id: jid }] });
      await settle();

      expect(emitted('chats.upsert')[0].data).toEqual([expect.objectContaining({ remoteJid: jid, unreadMessages: 0 })]);
    });

    it('keeps the stored credentials on the logout that follows a 515 restart before any QR code', async () => {
      const authState = vi.mocked((await import('@utils/use-multi-file-auth-state-prisma')).default);
      const before = authState.mock.results.length;
      socket.ws.emit('CB:stream:error', { tag: 'stream:error', attrs: { code: '515' } });
      await socket.emitEvents({
        'connection.update': { connection: 'close', lastDisconnect: { error: { output: { statusCode: 401 } } } },
      });
      await settle();

      const states = await Promise.all(authState.mock.results.slice(before).map((result: any) => result.value));
      expect(states.every((state: any) => state.removeCreds.mock.calls.length === 0)).toBe(true);
    });

    it.each([
      ['tells the voice calls that a call was rejected', true],
      ['goes on when WhatsApp does not take the rejection of a call', false],
    ])('%s', async (_, works) => {
      prismaRef.current.setting.findUnique = vi.fn(async () => ({ rejectCall: true }));
      const told = vi.spyOn(service.voip, 'onRejected');
      if (!works) socket.rejectCall.mockRejectedValueOnce(new Error('timed out'));
      await socket.emitEvents({ call: [{ id: 'CALL-3', from: '111@s.whatsapp.net', status: 'offer' }] });
      await settle();
      expect(socket.rejectCall).toHaveBeenCalledWith('CALL-3', '111@s.whatsapp.net');
      expect(told.mock.calls).toEqual(works ? [['CALL-3']] : []);
      expect(emitted('call')).toHaveLength(1);
    });

    it('knows the number of a call that arrives before the connection is open', () => {
      service.instance.wuid = undefined;
      service.client.authState = { creds: { me: { id: '5511000000000:1@s.whatsapp.net' } } };
      expect(service.voip.options.ownNumber()).toBe('5511000000000');
    });

    it('keeps handling events while the reply to a call waits for its turn', async () => {
      prismaRef.current.setting.findUnique = vi.fn(async () => ({ msgCall: 'Não atendo', rejectCall: false }));
      // Limits without pace and a full minute quota.
      const sendWindow = [{ at: Date.now(), unknown: false }];
      const sendLimits = { perMinute: 1, perDay: 200, unknownPerDay: 3, typingMs: 3000 };
      prismaRef.current.instance.findUniqueOrThrow = vi.fn(async () => ({ sendLimits, sendWindow, sendRevision: 0 }));
      await socket.emitEvents({ call: [{ id: 'CALL-2', from: '111@s.whatsapp.net', status: 'offer' }] });
      await socket.emitEvents({
        'messages.upsert': {
          type: 'notify',
          messages: [
            {
              key: { id: 'IN-CALL', remoteJid: '5511999999999@s.whatsapp.net', fromMe: false },
              messageTimestamp: 1700000001,
              message: { conversation: 'oi' },
            },
          ],
        },
      });
      await vi.waitFor(() => expect(emitted('messages.upsert')).toHaveLength(1), { timeout: 2000 });
      expect(emitted('call')).toHaveLength(1);
      expect(socket.sendMessage).not.toHaveBeenCalled();
    });

    it('answers a call from an unmapped LID on the LID and still emits the CALL event', async () => {
      prismaRef.current.setting.findUnique = vi.fn(async () => ({ msgCall: 'Não atendo ligações', rejectCall: false }));
      socket.signalRepository.lidMapping.getPNForLID = vi.fn(async () => {
        throw new Error('no mapping');
      });

      await socket.emitEvents({
        call: [{ id: 'CALL-1', from: '123456789@lid', status: 'offer', callerPn: '222@s.whatsapp.net' }],
      });
      await settle();

      expect(socket.sendMessage).toHaveBeenCalledWith('123456789@lid', { text: 'Não atendo ligações' });
      expect(emitted('call')).toHaveLength(1);
    });
  });

  it('keeps the quoted message of a reply in the emitted payload', async () => {
    const key = { id: 'IN-2', remoteJid: '5511999999999@s.whatsapp.net', fromMe: false };
    await socket.emitEvents({
      'messages.upsert': {
        type: 'notify',
        messages: [
          {
            key,
            pushName: 'Maria',
            messageTimestamp: 1700000001,
            message: {
              extendedTextMessage: {
                text: 'resposta',
                contextInfo: {
                  stanzaId: 'ORIG-1',
                  participant: '5511888888888@s.whatsapp.net',
                  quotedMessage: { conversation: 'pergunta original' },
                },
              },
            },
          },
        ],
      },
    });
    await service.eventProcessingQueue;

    expect(emitMock).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'messages.upsert',
        data: expect.objectContaining({
          messageType: 'conversation',
          message: expect.objectContaining({ conversation: 'resposta' }),
          contextInfo: expect.objectContaining({
            quotedMessage: expect.objectContaining({ conversation: 'pergunta original' }),
          }),
        }),
      }),
    );
  });

  it('sends a text to the normalized JID and returns the sent message', async () => {
    const result = await service.textMessage({ number: '5511999999999', text: 'olá' });

    expect(socket.onWhatsApp).toHaveBeenCalledWith('5511999999999@s.whatsapp.net');
    expect(socket.sendMessage).toHaveBeenCalledWith(
      '5511999999999@s.whatsapp.net',
      expect.objectContaining({ text: 'olá' }),
      expect.anything(),
    );
    expect(result).toEqual(expect.objectContaining({ key: expect.objectContaining({ id: 'SENT1' }) }));
  });

  describe('logs', () => {
    const secret = 'texto-secreto-123';
    const contact = ['5511', '900000077'].join('');
    const logged = () => {
      const spy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      return () => spy.mock.calls.map((args) => args.map((arg) => inspect(arg, { depth: 10 })).join(' ')).join('\n');
    };

    afterEach(() => vi.restoreAllMocks());

    it('do not print the text or the sender of a received message', async () => {
      const output = logged();
      await socket.emitEvents({
        'messages.upsert': {
          type: 'notify',
          messages: [
            {
              key: { id: 'LOG-1', remoteJid: `${contact}@s.whatsapp.net`, fromMe: false },
              pushName: 'Maria',
              message: { conversation: secret },
              messageTimestamp: 1700000000,
            },
          ],
        },
      });
      await service.eventProcessingQueue;

      expect(output()).not.toContain(secret);
      expect(output()).not.toContain(contact);
    });

    it('print the last four digits of the phone that asks for a code', async () => {
      const output = logged();

      await service.connectToWhatsapp('15550100001');

      expect(output()).not.toContain('15550100001');
      expect(output()).toContain('Phone number: …0001');
      expect(service.phoneNumber).toBe('15550100001');
    });

    it.each([
      ['192.0.2.1:8080', '192.0.2.1:8080'],
      ['user-hidden:pass-hidden@proxy.example.com:3128 ', 'proxy.example.com:3128'],
      ['user-hidden:pass-hidden@[2001:db8::1]:3128', '[2001:db8::1]:3128'],
      // An address that is not written well can have the password anywhere.
      ['user-hidden:1234#pass-hidden@proxy.example.com:3128', undefined],
      ['http://user-hidden:pass-hidden@proxy.example.com:3128', undefined],
    ])('print the server and the port only of a listed proxy: %s', async (line, shown) => {
      vi.spyOn(service, 'loadProxy').mockResolvedValue(undefined);
      Object.assign(service.localProxy, { enabled: true, host: 'https://proxyscrape.example.com/list' });
      const asked = vi.spyOn(axios, 'get').mockResolvedValue({ data: line });
      const output = logged();
      try {
        await service.connectToWhatsapp();

        expect(asked).toHaveBeenCalledOnce();
        expect(output()).not.toContain('hidden');
        expect(output()).toContain(`Proxy url: ${shown ?? 'not shown, it is not written as host:port'}`);
        expect(service.listedProxy).toBe(`http://${line}`);
      } finally {
        asked.mockRestore();
      }
    });

    it('print the last four digits of the account that connects', async () => {
      const output = logged();

      await socket.emitEvents({ 'connection.update': { connection: 'open' } });
      await service.eventProcessingQueue;

      expect(output()).toContain('wuid: …0000');
      expect(output()).not.toContain('5511000000000');
    });

    describe('with a list of proxies', () => {
      const listed = (answer: () => Promise<unknown>) => {
        vi.spyOn(service, 'loadProxy').mockResolvedValue(undefined);
        Object.assign(service.localProxy, { enabled: true, host: 'https://proxyscrape.example.com/list' });
        return vi.spyOn(axios, 'get').mockImplementation(answer as any);
      };
      const unread = {
        status: 424,
        error: 'Failed Dependency',
        message: [expect.stringContaining('The list of proxies could not be used')],
      };

      it.each([
        ['does not answer', () => Promise.reject(new Error('no answer'))],
        ['is empty', async () => ({ data: '' })],
        ['is not written as host:port', async () => ({ data: 'proxy.example.com:3128:user-hidden:pass-hidden' })],
      ])('that %s, it is not connected without a proxy, and says it', async (_, answer) => {
        const output = logged();
        const asked = listed(answer);
        socketRef.config = undefined;

        await expect(service.connectToWhatsapp()).rejects.toEqual(unread);

        expect(asked).toHaveBeenCalledOnce();
        expect(socketRef.config).toBeUndefined();
        expect(service.client).toBe(socket);
        expect(output()).toContain('The list of proxies could not be used');
        expect(output()).not.toContain('hidden');
        expect(service.isReconnecting).toBe(false);
      });

      it('a restart ends closed, and says it', async () => {
        logged();
        listed(async () => ({ data: '' }));
        await expect(service.restartConnection()).rejects.toEqual(unread);
        expect(service.connectionStatus.state).toBe('close');
      });

      it('a proxy of the same company, which is not a list, is used as any other', async () => {
        logged();
        const asked = listed(async () => ({ data: '' }));
        Object.assign(service.localProxy, { host: 'rp.proxyscrape.example.com', port: '6060', protocol: 'http' });

        await service.connectToWhatsapp();

        expect(asked).not.toHaveBeenCalled();
        expect(socketRef.config.agent.proxy.host).toBe('rp.proxyscrape.example.com:6060');
        expect(service.imageAgents().httpsAgent.proxy.host).toBe('rp.proxyscrape.example.com:6060');
      });

      it('a linked account is tried again, and connects when the list is back', async () => {
        vi.useFakeTimers();
        try {
          logged();
          const creds = { me: { id: '15550100001:1@s.whatsapp.net' }, account: {} };
          service.instance.authState.state.creds = creds;
          let line = '';
          listed(async () => ({ data: line }));
          socketRef.config = undefined;

          await expect(service.connectToWhatsapp()).rejects.toEqual(unread);
          expect(service.isReconnecting).toBe(true);

          line = '192.0.2.1:8080';
          await vi.advanceTimersByTimeAsync(3_000);
          expect(socketRef.config.agent.proxy.host).toBe('192.0.2.1:8080');
        } finally {
          clearTimeout(service.reconnectTimer);
          vi.useRealTimers();
        }
      });

      it('no image is asked for without a proxy while none is known', () => {
        listed(async () => ({ data: '' }));
        expect(() => service.imageAgents()).toThrow('The list of proxies could not be used');
      });
    });

    it('do not print the text or the recipient of a sent message', async () => {
      const output = logged();

      await service.textMessage({ number: contact, text: secret });

      expect(output()).not.toContain(secret);
      expect(output()).not.toContain(contact);
    });
  });
});

class EventEmitter2Stub {
  emit() {
    return true;
  }
}
