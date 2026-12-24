import { validate } from 'jsonschema';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The channel services and server.module import each other; only what the method calls is needed here.
vi.mock('@api/server.module', () => ({ chatbotController: { emit: vi.fn(async () => undefined) }, waMonitor: {} }));

import { EvolutionStartupService } from '@api/integrations/channel/evolution/evolution.channel.service';
import { BusinessStartupService } from '@api/integrations/channel/meta/whatsapp.business.service';
import { BaileysStartupService } from '@api/integrations/channel/whatsapp/whatsapp.baileys.service';
import { fetchHistoryOnDemandSchema } from '@validate/chat.schema';

const remoteJid = ['5511', '900000003'].join('') + '@s.whatsapp.net';
const saved = { key: { id: 'OLDEST1', remoteJid, fromMe: false }, messageTimestamp: 1_760_000_000 };

const config: Record<string, unknown> = {
  LOG: { BAILEYS: 'error', LEVEL: [], COLOR: false },
  DATABASE: { SAVE_DATA: { NEW_MESSAGE: true, HISTORIC: true } },
  CHATWOOT: { ENABLED: false },
};

function cache() {
  return { get: vi.fn(async () => undefined), set: vi.fn(async () => undefined), delete: vi.fn(async () => undefined) };
}

function newService(rows: any[] = [saved], settings: Record<string, unknown> = {}) {
  const prismaRepository: any = { message: { findMany: vi.fn(async () => rows) } };
  const all = { ...config, ...settings };
  const configService: any = { get: vi.fn((key: string) => all[key] ?? {}) };
  const service: any = new BaileysStartupService(
    configService,
    { emit: vi.fn() } as any,
    prismaRepository,
    cache() as any,
    cache() as any,
    cache() as any,
    {} as any,
  );
  service.instanceId = 'instance-id';
  service.client = { fetchMessageHistory: vi.fn(async () => 'REQ1') };
  return { service, prismaRepository };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-21T19:00:00Z'));
});
afterEach(() => vi.useRealTimers());

describe('fetchHistoryOnDemand asks the phone for older messages of one chat', () => {
  it('starts from the oldest saved message and sends its time in milliseconds', async () => {
    const { service, prismaRepository } = newService();

    const result = await service.fetchHistoryOnDemand({ chat: remoteJid });

    expect(prismaRepository.message.findMany).toHaveBeenCalledWith({
      where: {
        AND: [
          { instanceId: 'instance-id' },
          {
            OR: [
              { key: { path: ['remoteJid'], equals: remoteJid } },
              { key: { path: ['remoteJidAlt'], equals: remoteJid } },
            ],
          },
        ],
      },
      orderBy: [{ messageTimestamp: 'asc' }, { id: 'asc' }],
      take: 1,
    });
    expect(service.client.fetchMessageHistory).toHaveBeenCalledWith(
      50,
      { id: 'OLDEST1', remoteJid, fromMe: false },
      1_760_000_000_000,
    );
    expect(result).toEqual({
      chat: remoteJid,
      anchor: { id: 'OLDEST1', timestamp: 1_760_000_000 },
      count: 50,
      requestId: 'REQ1',
    });
  });

  it('never asks for more than 50 messages', async () => {
    const { service } = newService();

    await service.fetchHistoryOnDemand({ chat: remoteJid, count: 500 });

    expect(service.client.fetchMessageHistory.mock.calls[0][0]).toBe(50);
  });

  it('starts from the given message when messageId is set', async () => {
    const { service, prismaRepository } = newService();

    await service.fetchHistoryOnDemand({ chat: remoteJid, messageId: 'MID7', count: 20 });

    expect(prismaRepository.message.findMany.mock.calls[0][0].where.AND).toEqual([
      { instanceId: 'instance-id' },
      {
        OR: [
          { key: { path: ['remoteJid'], equals: remoteJid } },
          { key: { path: ['remoteJidAlt'], equals: remoteJid } },
        ],
      },
      { key: { path: ['id'], equals: 'MID7' } },
    ]);
    expect(service.client.fetchMessageHistory.mock.calls[0][0]).toBe(20);
  });

  it('answers 404 and asks nothing when the chat has no saved message', async () => {
    const { service } = newService([]);

    await expect(service.fetchHistoryOnDemand({ chat: remoteJid })).rejects.toMatchObject({ status: 404 });
    expect(service.client.fetchMessageHistory).not.toHaveBeenCalled();
  });

  it('refuses a second request within 5 s, before reading the database, and allows it afterwards', async () => {
    const { service, prismaRepository } = newService();

    await service.fetchHistoryOnDemand({ chat: remoteJid });
    await expect(service.fetchHistoryOnDemand({ chat: remoteJid })).rejects.toMatchObject({ status: 400 });
    expect(prismaRepository.message.findMany).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(5000);
    await service.fetchHistoryOnDemand({ chat: remoteJid });

    expect(service.client.fetchMessageHistory).toHaveBeenCalledTimes(2);
  });

  it('answers 400 and asks nothing when history is not saved', async () => {
    const { service } = newService([saved], { DATABASE: { SAVE_DATA: { HISTORIC: false } } });

    await expect(service.fetchHistoryOnDemand({ chat: remoteJid })).rejects.toMatchObject({ status: 400 });
    expect(service.client.fetchMessageHistory).not.toHaveBeenCalled();
  });

  it('answers 400 and asks nothing while Chatwoot is on for the instance', async () => {
    const { service } = newService([saved], { CHATWOOT: { ENABLED: true } });
    service.localChatwoot.enabled = true;

    await expect(service.fetchHistoryOnDemand({ chat: remoteJid })).rejects.toMatchObject({ status: 400 });
    expect(service.client.fetchMessageHistory).not.toHaveBeenCalled();
  });

  it('answers 500 with the reason when the phone cannot be asked', async () => {
    const { service } = newService();
    service.client.fetchMessageHistory.mockRejectedValueOnce(new Error('Connection Closed'));

    await expect(service.fetchHistoryOnDemand({ chat: remoteJid })).rejects.toMatchObject({ status: 500 });
  });
});

describe('fetchHistoryOnDemandSchema', () => {
  it('needs the chat and keeps count between 1 and 50', () => {
    expect(validate({ chat: remoteJid }, fetchHistoryOnDemandSchema).valid).toBe(true);
    expect(validate({ chat: remoteJid, count: 50, messageId: 'X' }, fetchHistoryOnDemandSchema).valid).toBe(true);
    expect(validate({}, fetchHistoryOnDemandSchema).valid).toBe(false);
    expect(validate({ chat: remoteJid, count: 0 }, fetchHistoryOnDemandSchema).valid).toBe(false);
    expect(validate({ chat: remoteJid, count: 51 }, fetchHistoryOnDemandSchema).valid).toBe(false);
    expect(validate({ chat: remoteJid, count: 1.5 }, fetchHistoryOnDemandSchema).valid).toBe(false);
  });
});

describe('fetchHistoryOnDemand on the other channels', () => {
  it.each([
    ['Cloud API', BusinessStartupService],
    ['Evolution', EvolutionStartupService],
  ])('%s answers 400', async (_name, Service: any) => {
    const service = Object.create(Service.prototype);

    await expect(service.fetchHistoryOnDemand({ chat: remoteJid })).rejects.toMatchObject({ status: 400 });
  });
});
