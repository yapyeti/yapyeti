import { inspect } from 'util';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { WebhookController } from '@api/integrations/event/webhook/webhook.controller';
import { WebsocketController } from '@api/integrations/event/websocket/websocket.controller';
import { configService } from '@config/env.config';
import { omitApiKey } from '@utils/omitApiKey';

const token = ['instance', 'token', 'never', 'logged'].join('-');
const globalKey = ['global', 'key', 'never', 'logged'].join('-');
const instanceName = 'logs-apikey';

function fakeLogger() {
  return { log: vi.fn(), error: vi.fn(), verbose: vi.fn(), warn: vi.fn(), info: vi.fn() };
}

function loggedText(logger: ReturnType<typeof fakeLogger>) {
  return Object.values(logger)
    .flatMap((fn) => fn.mock.calls)
    .map((args) => args.map((arg) => inspect(arg, { depth: 10 })).join(' '))
    .join('\n');
}

// Every event log level on, as in an image whose LOG_LEVEL is left at its default.
function configWithEventLogs({ globalWebhook = false } = {}) {
  const config: Record<string, unknown> = {
    LOG: { LEVEL: ['ERROR', 'WARN', 'INFO', 'LOG', 'WEBHOOKS', 'WEBSOCKET'] },
    WEBSOCKET: { ENABLED: true, GLOBAL_EVENTS: true },
    WEBHOOK: {
      GLOBAL: { ENABLED: globalWebhook, URL: 'https://global-hook.example.test', WEBHOOK_BY_EVENTS: false },
      EVENTS: { MESSAGES_UPSERT: true },
      REQUEST: { TIMEOUT_MS: 1000 },
    },
  };
  vi.spyOn(configService, 'get').mockImplementation(((key: string) => config[key] ?? {}) as typeof configService.get);
}

function emitData() {
  return {
    instanceName,
    origin: 'test',
    event: 'messages.upsert',
    // A Typebot session carries the global key in its parameters (typebot.service.ts).
    data: { text: 'hola', session: { parameters: { apiKey: globalKey } } },
    serverUrl: 'http://127.0.0.1:8080',
    dateTime: new Date(0).toISOString(),
    sender: 'sender',
    apiKey: token,
    local: true,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('omitApiKey', () => {
  it('drops apikey and keeps every other field without touching the original', () => {
    const payload = { event: 'x', apikey: token, data: { a: 1 } };

    expect(omitApiKey(payload)).toEqual({ event: 'x', data: { a: 1 } });
    expect(payload.apikey).toBe(token);
  });

  it('drops api keys at any depth and in any spelling, including inside arrays', () => {
    const payload = {
      api_key: globalKey,
      data: { session: { parameters: { apiKey: globalKey, remoteJid: 'x' } }, list: [{ APIKEY: token, id: 1 }] },
    };

    const logged = omitApiKey(payload);

    expect(logged).toEqual({ data: { session: { parameters: { remoteJid: 'x' } }, list: [{ id: 1 }] } });
    expect(payload.data.session.parameters.apiKey).toBe(globalKey);
    expect(payload.data.list[0].APIKEY).toBe(token);
  });

  it('keeps values that are not plain objects as they are', () => {
    const media = Buffer.from('media');
    const date = new Date(0);

    const logged = omitApiKey({ media, date, n: 1, s: 'apikey' });

    expect(logged.media).toBe(media);
    expect(logged.date).toBe(date);
    expect(logged).toMatchObject({ n: 1, s: 'apikey' });
  });
});

describe('event logs never print the instance token', () => {
  it('websocket: consumers still get apikey, the log does not', async () => {
    configWithEventLogs();
    const logger = fakeLogger();
    const globalEmit = vi.fn();
    const namespaceEmit = vi.fn();
    const controller = Object.create(WebsocketController.prototype);
    Object.assign(controller, {
      status: true,
      logger,
      monitor: { waInstances: { [instanceName]: { instanceId: 'instance-id' } } },
      socket: { to: () => ({ emit: globalEmit }), of: () => ({ to: () => ({ emit: namespaceEmit }) }) },
      get: vi.fn().mockResolvedValue({ enabled: true, events: ['MESSAGES_UPSERT'] }),
    });

    await controller.emit(emitData());

    expect(globalEmit.mock.calls[0][1].apikey).toBe(token);
    expect(namespaceEmit.mock.calls[0][1].apikey).toBe(token);
    expect(logger.log).toHaveBeenCalledTimes(2);
    expect(loggedText(logger)).not.toContain(token);
    expect(loggedText(logger)).not.toContain(globalKey);
  });

  it('keeps pairing data in the QR delivery and out of websocket logs', async () => {
    configWithEventLogs();
    const logger = fakeLogger();
    const emit = vi.fn();
    const controller = Object.create(WebsocketController.prototype);
    Object.assign(controller, {
      status: true,
      logger,
      monitor: { waInstances: { [instanceName]: { instanceId: 'instance-id' } } },
      socket: { to: () => ({ emit }), of: () => ({ to: () => ({ emit }) }) },
      get: vi.fn().mockResolvedValue({ enabled: true, events: ['QRCODE_UPDATED'] }),
    });
    const data = { qrcode: { pairingCode: 'test-pairing', code: 'test-qr', base64: 'test-image' } };
    await controller.emit({ ...emitData(), event: 'qrcode.updated', data });
    expect(emit.mock.calls[0][1].data).toEqual(data);
    expect(loggedText(logger)).toContain('qrcode.updated');
    expect(loggedText(logger)).not.toMatch(/test-pairing|test-qr|test-image/);
  });

  it('webhook: the request still carries apikey, the log does not', async () => {
    configWithEventLogs();
    const logger = fakeLogger();
    const retryWebhookRequest = vi.fn().mockResolvedValue(undefined);
    const controller = Object.create(WebhookController.prototype);
    Object.assign(controller, {
      logger,
      monitor: { waInstances: { [instanceName]: { instanceId: 'instance-id' } } },
      retryWebhookRequest,
      get: vi.fn().mockResolvedValue({
        enabled: true,
        url: `https://hook.example.test/${token}?key=${globalKey}`,
        events: ['MESSAGES_UPSERT'],
        webhookByEvents: false,
        headers: {},
      }),
    });

    await controller.emit(emitData());

    expect(retryWebhookRequest.mock.calls[0][1].apikey).toBe(token);
    expect(logger.log).toHaveBeenCalled();
    expect(loggedText(logger)).not.toContain(token);
    expect(loggedText(logger)).not.toContain(globalKey);
  });

  it('global webhook: the request still carries apikey, the log does not', async () => {
    configWithEventLogs({ globalWebhook: true });
    const logger = fakeLogger();
    const retryWebhookRequest = vi.fn().mockResolvedValue(undefined);
    const controller = Object.create(WebhookController.prototype);
    Object.assign(controller, {
      logger,
      monitor: { waInstances: { [instanceName]: { instanceId: 'instance-id' } } },
      retryWebhookRequest,
      get: vi.fn().mockResolvedValue({ enabled: false, events: [] }),
    });

    await controller.emit(emitData());

    expect(retryWebhookRequest).toHaveBeenCalledTimes(1);
    expect(retryWebhookRequest.mock.calls[0][1].apikey).toBe(token);
    expect(logger.log).toHaveBeenCalledTimes(1);
    expect(loggedText(logger)).not.toContain(token);
    expect(loggedText(logger)).not.toContain(globalKey);
  });
});
