import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@api/server.module', () => ({ metaController: {}, evolutionController: {} }));

import { EvoHubController } from '@api/integrations/channel/evohub/evohub.controller';
import { EvolutionController } from '@api/integrations/channel/evolution/evolution.controller';
import { EvolutionRouter } from '@api/integrations/channel/evolution/evolution.router';
import { MetaController } from '@api/integrations/channel/meta/meta.controller';
import { MetaRouter } from '@api/integrations/channel/meta/meta.router';
import { ChatwootService } from '@api/integrations/chatbot/chatwoot/services/chatwoot.service';
import { evolutionController } from '@api/server.module';
import { ConfigService } from '@config/env.config';
import axios from 'axios';
import express from 'express';

afterEach(() => vi.restoreAllMocks());

const entry = (id: unknown) => ({ changes: [{ value: { metadata: { phone_number_id: id } } }] });

function setup(rows: { name: string; number: string; integration: string }[]) {
  const connected: Record<string, any[]> = {};
  const waInstances = Object.fromEntries(
    rows.map(({ name }) => [name, { connectToWhatsapp: async (data: any) => (connected[name] ??= []).push(data) }]),
  );
  const findFirst = vi.fn(async ({ where }: any) =>
    // None of these rows has a secret.
    rows.find(
      (row) =>
        row.number === where.number &&
        (!where.integration || row.integration === where.integration) &&
        !where.webhookSecret,
    ),
  );
  const prisma = { instance: { findFirst }, template: { findFirst: vi.fn() } };
  return { connected, findFirst, prisma: prisma as any, monitor: { waInstances } as any };
}

describe('channel webhooks reach only their own instances', () => {
  const rows = [
    { name: 'meta-a', number: '1', integration: 'WHATSAPP-BUSINESS' },
    { name: 'meta-b', number: '2', integration: 'WHATSAPP-BUSINESS' },
    { name: 'hub', number: '3', integration: 'EVOHUB' },
    { name: 'evo', number: '4', integration: 'EVOLUTION' },
  ];
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

  it('Meta does not deliver to an instance of another channel, and EvoHub does deliver to its own', async () => {
    const { connected, prisma, monitor } = setup(rows);
    const data = { object: 'whatsapp_business_account', entry: [entry('3')] };
    await new MetaController(prisma, monitor).receiveWebhook(data);
    await settle();
    expect(connected).toEqual({});

    await new EvoHubController(prisma, monitor, new ConfigService()).receiveWebhook(data);
    await settle();
    expect(connected.hub).toHaveLength(1);
  });

  it('a batch gives each instance only its own entry', async () => {
    const { connected, prisma, monitor } = setup(rows);
    await new MetaController(prisma, monitor).receiveWebhook({
      object: 'whatsapp_business_account',
      entry: [entry('1'), entry('2')],
    });
    await settle();
    expect(connected['meta-a'][0].entry).toEqual([entry('1')]);
    expect(connected['meta-b'][0].entry).toEqual([entry('2')]);
  });

  it('every change and every message of a batch arrives, once and in order', async () => {
    const { connected, prisma, monitor } = setup(rows);
    const metadata = { phone_number_id: '1' };
    const message = (id: string, from: string) => ({ id, from });
    const contacts = ['34600000001', '34600000002'].map((wa_id) => ({ wa_id }));
    await new MetaController(prisma, monitor).receiveWebhook({
      object: 'whatsapp_business_account',
      entry: [
        {
          changes: [
            { field: 'account_update', value: {} },
            {
              field: 'messages',
              value: {
                metadata,
                contacts,
                messages: [message('a', '34600000001'), message('b', '34600000002')],
                statuses: [{ id: 's1' }],
              },
            },
            { field: 'messages', value: { metadata, statuses: [{ id: 's2' }] } },
          ],
        },
      ],
    });
    await settle();

    const values = connected['meta-a'].map(({ entry }) => {
      expect(entry).toHaveLength(1);
      expect(entry[0].changes).toHaveLength(1);
      return entry[0].changes[0].value;
    });
    expect(values.map((value) => value.messages?.map(({ id }: any) => id))).toEqual([['a'], ['b'], undefined]);
    expect(values.map((value) => value.contacts?.map(({ wa_id }: any) => wa_id))).toEqual([
      ['34600000001'],
      ['34600000002'],
      undefined,
    ]);
    expect(values.map((value) => value.statuses?.map(({ id }: any) => id))).toEqual([['s1'], undefined, ['s2']]);
  });

  it('a message that fails does not stop the ones behind it', async () => {
    const { prisma, monitor } = setup(rows);
    const connect = vi.fn().mockRejectedValueOnce(new Error('first')).mockResolvedValue(undefined);
    monitor.waInstances['meta-a'].connectToWhatsapp = connect;

    await new MetaController(prisma, monitor).receiveWebhook({
      object: 'whatsapp_business_account',
      entry: [entry('1'), entry('1')],
    });
    await settle();
    expect(connect).toHaveBeenCalledTimes(2);
  });

  it('a template status is announced wherever it comes in the batch, and Meta is told when it fails alone', async () => {
    const { connected, prisma, monitor } = setup(rows);
    prisma.template.findFirst = vi.fn(async () => ({ webhookUrl: 'https://hook.example.test' }));
    const post = vi.spyOn(axios, 'post').mockResolvedValue({});
    const status = { field: 'message_template_status_update', value: { message_template_id: 7 } };
    const send = (...entries: object[]) =>
      new MetaController(prisma, monitor).receiveWebhook({ object: 'whatsapp_business_account', entry: entries });

    await send(entry('1'), { changes: [status] });
    await settle();
    expect(post).toHaveBeenCalledWith('https://hook.example.test', status.value, expect.anything());
    expect(connected['meta-a']).toHaveLength(1);

    post.mockRejectedValue(new Error('hook down'));
    await expect(send({ changes: [status] })).rejects.toThrow('hook down');
    await expect(send(entry('1'), { changes: [status] })).resolves.toEqual({ status: 'success' });
  });

  it('the webhook of one template does not decide what the others get', async () => {
    const { prisma, monitor } = setup(rows);
    const urls: Record<string, string | null> = { 1: 'https://dead.example.test', 2: null, 3: 'https://alive.example.test' };
    prisma.template.findFirst = vi.fn(async ({ where }: any) => ({ webhookUrl: urls[where.templateId] }));
    const post = vi.spyOn(axios, 'post').mockImplementation(async (url) => {
      if (url === urls[1]) throw new Error('hook down');
    });
    const changes = [1, 2, 3].map((id) => ({
      field: 'message_template_status_update',
      value: { message_template_id: id },
    }));
    const send = (...more: object[]) =>
      new MetaController(prisma, monitor).receiveWebhook({
        object: 'whatsapp_business_account',
        entry: [{ changes }, ...more],
      });

    // Without messages, Meta is told once all of them were tried.
    await expect(send()).rejects.toThrow('hook down');
    expect(post.mock.calls.map(([url]) => url)).toEqual([urls[1], urls[3]]);
    expect(post.mock.calls[0][2]).toMatchObject({ signal: expect.any(AbortSignal), maxContentLength: expect.any(Number) });

    post.mockClear();
    await expect(send(entry('1'))).resolves.toEqual({ status: 'success' });
    await settle();
    expect(post.mock.calls.map(([url]) => url)).toEqual([urls[1], urls[3]]);
  });

  it.each([
    ['alone', []],
    ['with a message', [entry('1')]],
  ])('two template statuses %s are asked for again when the database does not answer', async (_case, more) => {
    const { connected, prisma, monitor } = setup(rows);
    const template = { webhookUrl: 'https://hook.example.test' };
    prisma.template.findFirst = vi.fn(async () => template).mockRejectedValueOnce(new Error('down'));
    const post = vi.spyOn(axios, 'post').mockResolvedValue({});
    const changes = [1, 2].map((id) => ({
      field: 'message_template_status_update',
      value: { message_template_id: id },
    }));

    const data = { object: 'whatsapp_business_account', entry: [{ changes }, ...more] };
    await expect(new MetaController(prisma, monitor).receiveWebhook(data)).rejects.toMatchObject({ status: 503 });
    await settle();
    expect(prisma.template.findFirst).toHaveBeenCalledTimes(2);
    expect(connected['meta-a'] ?? []).toHaveLength(more.length);
    // With the message, the second one goes out when all of it comes again.
    expect(post).toHaveBeenCalledTimes(more.length ? 0 : 1);
  });

  it('an identifier that is not text never reaches the database', async () => {
    const { findFirst, prisma, monitor } = setup(rows);
    await new MetaController(prisma, monitor).receiveWebhook({
      object: 'whatsapp_business_account',
      entry: [entry({ not: '' })],
    });
    await new EvolutionController(prisma, monitor).receiveWebhook({ numberId: { not: '' } });
    await settle();
    expect(findFirst).not.toHaveBeenCalled();
  });

  it('Evolution delivers to its own channel only', async () => {
    const { connected, prisma, monitor } = setup(rows);
    const controller = new EvolutionController(prisma, monitor);
    await controller.receiveWebhook({ numberId: '1' });
    await controller.receiveWebhook({ numberId: '4' });
    expect(Object.keys(connected)).toEqual(['evo']);
  });
});

describe('each Evolution instance has its own secret', () => {
  const common = 'common-of-the-server';

  function evolution(commonSecret = common) {
    const rows = ['a', 'b', 'c'].map((name, index) => ({
      id: `id-${name}`,
      name,
      number: String(index + 1),
      integration: 'EVOLUTION',
      webhookSecret: null as string | null,
    }));
    const matches = (row: any, where: any) => Object.entries(where).every(([field, value]: any) =>
        value && typeof value === 'object' ? row[field] !== value.not : row[field] === value,
      );
    const instance = {
      findFirst: vi.fn(async ({ where }: any) => rows.find((row) => matches(row, where)) ?? null),
      updateMany: vi.fn(async ({ where, data }: any) => {
        const found = rows.filter((row) => matches(row, where));
        found.forEach((row) => Object.assign(row, data));
        return { count: found.length };
      }),
    };
    const delivered: string[] = [];
    const waInstances = Object.fromEntries(
      rows.map(({ name }) => [name, { connectToWhatsapp: async () => void delivered.push(name) }]),
    );
    const controller = new EvolutionController({ instance } as any, { waInstances } as any);
    const logger = (controller as any).logger;
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

    // As the router does.
    const config = new ConfigService();
    vi.spyOn(config, 'get').mockReturnValue({ WEBHOOK_SECRET: commonSecret } as any);
    const router: any = new EvolutionRouter(config);
    const send = async (numberId: unknown, secret?: string) => {
      const isCommonAccepted = router.isCommonSecretAccepted({ headers: { 'x-webhook-secret': secret } });
      try {
        await controller.receiveWebhook({ numberId }, { received: secret, isCommonAccepted });
        return 200;
      } catch (error: any) {
        return error.status;
      }
    };
    return { rows, controller, delivered, warn, send };
  }

  it('the one of an instance does not open another', async () => {
    const { controller, delivered, send } = evolution();
    const a = await controller.createSecret({ instanceName: 'a' });
    const b = await controller.createSecret({ instanceName: 'b' });

    expect(await send('1', a.webhookSecret)).toBe(200);
    expect(await send('2', b.webhookSecret)).toBe(200);
    expect(delivered).toEqual(['a', 'b']);
    expect(await send('2', a.webhookSecret)).toBe(401);
    expect(await send('3', a.webhookSecret)).toBe(401);
    expect(await send('1', common)).toBe(401);
    expect(await send('1')).toBe(401);
    expect(delivered).toEqual(['a', 'b']);
  });

  it('the common one is worth for the instances without their own, and the log says it once', async () => {
    const { controller, delivered, send, warn } = evolution();
    await controller.createSecret({ instanceName: 'a' });
    expect(await send('3', common)).toBe(200);
    expect(await send('3', common)).toBe(200);
    expect(await send('3', 'wrong')).toBe(401);
    expect(await send('9', common)).toBe(200);
    expect(await send(undefined, 'wrong')).toBe(401);
    expect(delivered).toEqual(['c', 'c']);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('"c"');
  });

  it('an instance with its own is closed also when the server has no common one', async () => {
    const { controller, delivered, send } = evolution('');
    const { webhookSecret } = await controller.createSecret({ instanceName: 'a' });
    expect(await send('1')).toBe(401);
    expect(await send('1', webhookSecret)).toBe(200);
    expect(await send('2')).toBe(200);
    expect(delivered).toEqual(['a', 'b']);
  });

  it('two instances with the same number: only the secret of one of them opens it', async () => {
    const { rows, controller, delivered, send } = evolution();
    rows[1].number = '1';
    const { webhookSecret } = await controller.createSecret({ instanceName: 'b' });
    expect(await send('1', webhookSecret)).toBe(200);
    expect(await send('1', common)).toBe(401);
    expect(delivered).toEqual(['b']);
  });

  it('a new one replaces the former, the database only keeps its hash, and it can be removed', async () => {
    const { rows, controller, send } = evolution();
    const first = await controller.createSecret({ instanceName: 'a' });
    const second = await controller.createSecret({ instanceName: 'a' });
    expect(rows[0].webhookSecret).toMatch(/^[0-9a-f]{64}$/);
    expect(rows[0].webhookSecret).not.toBe(second.webhookSecret);
    expect(await send('1', first.webhookSecret)).toBe(401);
    expect(await send('1', rows[0].webhookSecret!)).toBe(401);
    expect(await send('1', second.webhookSecret)).toBe(200);
    await controller.removeSecret({ instanceName: 'a' });
    expect(await send('1', second.webhookSecret)).toBe(401);
    expect(await send('1', common)).toBe(200);
  });

  it('a refused sender gets its 401 from the route, and the other errors go on', async () => {
    const { controller } = evolution();
    Object.assign(evolutionController, { receiveWebhook: controller.receiveWebhook.bind(controller) });
    const config = new ConfigService();
    vi.spyOn(config, 'get').mockReturnValue({ WEBHOOK_SECRET: common } as any);
    const handled = vi.fn((error: any, _req: any, res: any, _next: any) => res.status(error.status).json({}));
    const app = express().use(express.json()).use(new EvolutionRouter(config).router).use(handled);
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const send = (body: object, secret: string) =>
      fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/webhook/evolution`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-webhook-secret': secret },
        body: JSON.stringify(body),
      });
    try {
      for (const body of [{ numberId: '1' }, {}]) {
        const refused = await send(body, 'wrong');
        expect(refused.status).toBe(401);
        expect(await refused.json()).toEqual({ error: 'invalid secret' });
      }
      expect(handled).not.toHaveBeenCalled();
      expect((await send({ numberId: '1', message: {} }, common)).status).toBe(400);
      expect(handled).toHaveBeenCalledTimes(1);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });

  it('is only for the instances of the Evolution channel', async () => {
    const { rows, controller } = evolution();
    rows[0].integration = 'EVOHUB';
    await expect(controller.createSecret({ instanceName: 'a' })).rejects.toMatchObject({ status: 400 });
    expect(rows[0].webhookSecret).toBeNull();
  });
});

it('without WA_BUSINESS_APP_SECRET Meta keeps working and the log says it once', () => {
  const config = new ConfigService();
  vi.spyOn(config, 'get').mockReturnValue({ APP_SECRET: '' } as any);
  const router: any = new MetaRouter(config);
  const warn = vi.spyOn(router.logger, 'warn').mockImplementation(() => undefined);

  expect(router.isSignatureAccepted({ headers: {} })).toBe(true);
  expect(router.isSignatureAccepted({ headers: {} })).toBe(true);
  expect(warn).toHaveBeenCalledTimes(1);
  expect(warn.mock.calls[0][0]).toContain('WA_BUSINESS_APP_SECRET');
});

describe('an inbox that already exists in Chatwoot', () => {
  const expected = 'https://api.example.test/chatwoot/webhook/cw%20a?secret=abc';

  async function updatedUrl(webhook_url: string | undefined) {
    const service: any = new ChatwootService({} as any, new ConfigService(), {} as any, {} as any);
    service.provider = { accountId: 1 };
    const update = vi.fn();
    await service.updateInboxWebhook({ inboxes: { update } }, { id: 7, webhook_url }, expected);
    return update.mock.calls[0]?.[0].data.channel.webhook_url;
  }

  it('gets the secret and keeps the address it used', async () => {
    expect(await updatedUrl('http://evolution:8080/chatwoot/webhook/cw%20a')).toBe(
      'http://evolution:8080/chatwoot/webhook/cw%20a?secret=abc',
    );
    expect(await updatedUrl(undefined)).toBe(expected);
  });

  it('recognises its own address with other escaping', async () => {
    const service: any = new ChatwootService({} as any, new ConfigService(), {} as any, {} as any);
    service.provider = { accountId: 1 };
    const update = vi.fn();
    const inbox = { id: 7, webhook_url: 'https://api.example.test/chatwoot/webhook/a@b' };
    const url = 'https://api.example.test/chatwoot/webhook/a%40b?secret=abc';
    expect(await service.updateInboxWebhook({ inboxes: { update } }, inbox, url)).toBe(true);
    expect(update).toHaveBeenCalledTimes(1);
    // Without SERVER_URL there is no full address, and that must not break an inbox that already exists.
    expect(await service.updateInboxWebhook({ inboxes: { update } }, inbox, 'undefined/chatwoot/webhook/a%40b')).toBe(true);
  });

  it('is left alone when it is up to date or calls something else', async () => {
    expect(await updatedUrl(expected)).toBeUndefined();
    expect(await updatedUrl('https://n8n.example.test/webhook/other')).toBeUndefined();
  });
});

describe('protecting a Chatwoot connection that already works', () => {
  function setup(webhook_url: string, update = vi.fn(), nameInbox = 'inbox', more: any[] = []) {
    const row: { webhookSecret: string | null } = { webhookSecret: null };
    const service: any = new ChatwootService(
      { waInstances: { cw: { instanceId: 'id', setChatwoot: async (_: any, secret: any) => (row.webhookSecret = secret) } } } as any,
      new ConfigService(),
      { chatwoot: { findUnique: async () => row, update: async ({ data }: any) => Object.assign(row, data) } } as any,
      {} as any,
    );
    const list = async () => ({ payload: [{ id: 7, name: 'inbox', webhook_url }, ...more] });
    vi.spyOn(service, 'clientCw').mockImplementation(async () => {
      service.provider = { accountId: 1 };
      return { inboxes: { list, update } };
    });
    vi.spyOn(service, 'initInstanceChatwoot').mockResolvedValue(true);
    const protect = (newSecret: string) =>
      service.create({ instanceName: 'cw' }, { nameInbox, autoCreate: true }, newSecret);
    return { row, update, protect };
  }
  const own = 'https://api.example.test/chatwoot/webhook/cw';

  it('keeps the inbox working when Chatwoot fails or the URL is another one', async () => {
    const down = setup(own, vi.fn().mockRejectedValue(new Error('down')));
    await expect(down.protect('new')).rejects.toThrow('down');
    expect(down.row.webhookSecret).toBeNull();

    const other = setup('https://n8n.example.test/webhook/x');
    await expect(other.protect('new')).rejects.toMatchObject({ status: 400 });
    expect(other.row.webhookSecret).toBeNull();
  });

  it('stores the secret once the inbox has it, and asking again does not change it', async () => {
    const { row, update, protect } = setup(own);
    await protect('first');
    expect(update.mock.calls[0][0].data.channel.webhook_url).toBe(`${own}?secret=first`);
    expect(row.webhookSecret).toBe('first');
    await protect('second');
    expect(row.webhookSecret).toBe('first');
  });

  it('finds the inbox by its URL when it was renamed in Chatwoot', async () => {
    const { row, update, protect } = setup(own, vi.fn(), 'another name');
    await protect('new');
    expect(update).toHaveBeenCalledTimes(1);
    expect(row.webhookSecret).toBe('new');
  });

  it('protects every inbox that calls the instance', async () => {
    const second = { id: 8, name: 'created later', webhook_url: 'http://evolution:8080/chatwoot/webhook/cw' };
    const { update, protect } = setup(own, vi.fn(), 'created later', [second]);
    await protect('new');
    expect(update.mock.calls.map(([{ id }]) => id)).toEqual([7, 8]);
  });

  it('can be asked again after failing halfway', async () => {
    const second = { id: 8, name: 'created later', webhook_url: own };
    const first = { id: 9, name: 'renamed', webhook_url: own };
    const update = vi.fn(async ({ id, data }: any) => {
      if (id === 8 && update.mock.calls.length === 3) throw new Error('down');
      if (id === 9) first.webhook_url = data.channel.webhook_url;
    });
    const { row, protect } = setup(own, update, 'inbox', [first, second]);
    await expect(protect('one')).rejects.toThrow('down');
    expect(row.webhookSecret).toBeNull();

    await protect('two');
    expect(row.webhookSecret).toBe('one');
    expect(first.webhook_url).toBe(`${own}?secret=one`);
  });

  it('changes nothing when an inbox carries the secret of another server', async () => {
    const other = { id: 8, name: 'other', webhook_url: 'https://other.example.test/chatwoot/webhook/cw?secret=theirs' };
    const { row, update, protect } = setup(own, vi.fn(), 'inbox', [other]);
    await expect(protect('new')).rejects.toMatchObject({ status: 400 });
    expect(update).not.toHaveBeenCalled();
    expect(row.webhookSecret).toBeNull();
  });
});
