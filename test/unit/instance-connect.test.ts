import express from 'express';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { server } = vi.hoisted(() => ({ server: {} as any }));
vi.mock('@api/server.module', () => server);
// Nobody has to wait here for the time that WhatsApp is given to answer.
vi.mock('baileys', async (original) => ({ ...(await original<object>()), delay: async () => undefined }));

// First: the routers and the abstract one import each other.
import '@api/routes/index.router';

import { InstanceController } from '@api/controllers/instance.controller';
import { InstanceRouter } from '@api/routes/instance.router';

const codes = { pairingCode: null as string, code: '2@code', base64: 'data:image/png;base64,AAAA', count: 1 };
const stateOf = (state: string) => ({ instance: { instanceName: 'one', state } });
const linked = { me: { id: '15550100001:1@s.whatsapp.net' }, account: {} };
const noCode = { pairingCode: null as string, count: 0 };
const logger = { log: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() };

let instances: Record<string, any>;
let listening: ReturnType<express.Express['listen']>;

/** An instance of WhatsApp Web: `after` is what connecting leaves. */
function web(state: string, { after = {}, creds = {}, ...more }: any = {}) {
  const instance: any = {
    integration: 'WHATSAPP-BAILEYS',
    connectionStatus: { state },
    qrCode: { pairingCode: null, code: undefined, base64: undefined, count: 0 },
    instance: { authState: { state: { creds } } },
    releaseDisconnectStop: vi.fn(async () => undefined),
    connectToWhatsapp: vi.fn(async () => void Object.assign(instance, after)),
    restartConnection: vi.fn(async () => void Object.assign(instance, after)),
    clearCacheChatwoot: vi.fn(),
    ...more,
  };
  return instance;
}

beforeEach(async () => {
  instances = {};
  server.instanceController = Object.assign(Object.create(InstanceController.prototype), {
    logger,
    configService: { get: () => ({ ENABLED: false }) },
    waMonitor: { waInstances: instances },
  });
  const app = express().use('/instance', new InstanceRouter({} as any).router);
  // As the last step of src/main.ts.
  app.use((error: any, _req: any, res: any, _next: any) =>
    res.status(error.status || 500).json({ status: error.status, error: error.error, response: { message: error.message } }),
  );
  await new Promise<void>((resolve) => (listening = app.listen(0, '127.0.0.1', () => resolve())));
});

afterEach(() => {
  listening.close();
  vi.clearAllMocks();
});

async function ask(action: 'connect' | 'restart', name = 'one', query = '') {
  const url = `http://127.0.0.1:${(listening.address() as AddressInfo).port}/instance/${action}/${name}${query}`;
  const res = await fetch(url, { method: action === 'connect' ? 'GET' : 'POST' });
  return { status: res.status, body: await res.json() };
}

describe.each([
  ['connect', 'connected', 'connectToWhatsapp', 'close'],
  ['restart', 'restarted', 'restartConnection', 'open'],
] as const)('a failure of %s', (action, done, method, state) => {
  it('of an instance that is not loaded is not a success', async () => {
    expect(await ask(action)).toEqual({
      status: 500,
      body: {
        status: 500,
        error: 'Internal Server Error',
        response: {
          message: [
            `The "one" instance is not loaded, and it was not ${done}. If the server is starting, repeat it in a moment`,
          ],
        },
      },
    });
  });

  it('keeps the status and the reason of a refusal', async () => {
    const refusal = { status: 400, error: 'Bad Request', message: ['The account is stopped'] };
    instances.one = web(state, { [method]: async () => Promise.reject(refusal) });
    expect(await ask(action)).toEqual({
      status: 400,
      body: { status: 400, error: 'Bad Request', response: { message: ['The account is stopped'] } },
    });
  });

  it.each([
    ['an error', (text: string) => new Error(text)],
    ['one that the service answers', (text: string) => ({ status: 500, error: 'Internal Server Error', message: [text] })],
  ])('that comes as %s says what to do and the reason, without the query', async (_, failure) => {
    const query = 'Invalid `prisma.instance.findUnique()` invocation:\n{ where: { id: "secret-id" } }\nTimed out';
    instances.one = web(state, { [method]: async () => Promise.reject(failure(query)) });
    const { status, body } = await ask(action);
    expect(status).toBe(500);
    expect(body).toMatchObject({ status: 500, error: 'Internal Server Error' });
    expect(body.response.message).toEqual([expect.stringMatching(`was not ${done}. Use GET /instance/connect/one in a moment. .*Timed out$`)]);
    expect(JSON.stringify([body, logger.error.mock.calls])).not.toContain('secret-id');
  });
});

it('restarting one that is not connected says how to connect it', async () => {
  instances.one = web('close');
  const { status, body } = await ask('restart');
  expect(status).toBe(400);
  expect(body.response.message).toEqual(['The "one" instance is not connected: use GET /instance/connect/one']);
  expect(instances.one.restartConnection).not.toHaveBeenCalled();
});

describe('what goes well is answered as always', () => {
  it.each([
    ['connect', 'close', codes],
    ['connect', 'connecting', codes],
    ['restart', 'open', codes],
  ] as const)('%s of one that is %s gives its codes', async (action, state, qrCode) => {
    instances.one = web(state, { after: { qrCode, connectionStatus: { state: 'connecting' } }, ...(state === 'connecting' && { qrCode }) });
    expect(await ask(action)).toEqual({ status: 200, body: codes });
  });

  it('connect of one that is open gives its state', async () => {
    instances.one = web('open');
    expect(await ask('connect')).toEqual({ status: 200, body: { instance: { instanceName: 'one', state: 'open' } } });
  });

  it('restart of an official one, which connects by itself, gives its state', async () => {
    instances.one = { integration: 'WHATSAPP-BUSINESS', connectionStatus: { state: 'open' }, qrCode: {} };
    expect(await ask('restart')).toEqual({ status: 200, body: { instance: { instanceName: 'one', state: 'open' } } });
  });
});

describe('connect without a code', () => {
  it.each(['close', 'connecting'])('of one that was %s says that it has not arrived, and how to ask again', async (state) => {
    instances.one = web(state, { after: { connectionStatus: { state: 'connecting' } } });
    expect(await ask('connect')).toEqual({
      status: 200,
      body: { ...noCode, waitingForCode: expect.stringContaining('GET /instance/connect/one again in a few seconds.') },
    });
  });

  it('restart says it too', async () => {
    instances.one = web('connecting');
    const { status, body } = await ask('restart');
    expect(status).toBe(200);
    expect(body).toEqual({ ...noCode, waitingForCode: expect.stringContaining('GET /instance/connect/one') });
  });

  it.each([
    ['WHATSAPP-BAILEYS', '15550100001'],
    ['WHATSAPP-BUSINESS', undefined],
    ['EVOLUTION', undefined],
  ])('the phone of the request is for WhatsApp Web only (%s)', async (integration, number) => {
    instances.one = web('close', { integration, after: { connectionStatus: { state: 'open' } } });
    expect((await ask('connect', 'one', '?number=15550100001')).status).toBe(200);
    expect(instances.one.connectToWhatsapp).toHaveBeenCalledExactlyOnceWith(number);
  });

  // Nothing is coming for them: with no code, only the state tells what happened.
  it.each([
    ['a linked phone that is opening', { creds: linked, after: { connectionStatus: { state: 'connecting' } } }, { ...noCode, ...stateOf('connecting') }],
    ['a linked phone that will try again', { creds: linked, isReconnecting: true }, { ...noCode, ...stateOf('close') }],
    ['one that has just been linked', { after: { connectionStatus: { state: 'open' } } }, { ...noCode, ...stateOf('open') }],
    ['a refused pairing code', { after: { qrCode: { pairingCodeError: 'refused' } } }, { pairingCodeError: 'refused' }],
    [
      'a pairing code without its image',
      { after: { connectionStatus: { state: 'connecting' }, qrCode: { pairingCode: 'ABCD1234' } } }, { pairingCode: 'ABCD1234' },
    ],
    [
      'an official one',
      { integration: 'WHATSAPP-BUSINESS', qrCode: {}, after: { connectionStatus: { state: 'open' } } },
      stateOf('open'),
    ],
    [
      'an official one that is not open',
      { integration: 'WHATSAPP-BUSINESS', qrCode: {}, after: { connectionStatus: { state: 'connecting' } } },
      stateOf('connecting'),
    ],
  ])('expects none of %s', async (_, options, body) => {
    instances.one = web('close', options);
    expect(await ask('connect')).toEqual({ status: 200, body });
  });
});

describe.each([
  ['connect', 'close'],
  ['restart', 'open'],
] as const)('a connection that closed during %s', (action, state) => {
  const closed = (statusReason?: number) => ({ after: { connectionStatus: { state: 'close', statusReason } } });

  it.each([
    [408, 'reaches web.whatsapp.com'],
    [500, 'reaches web.whatsapp.com'],
    [407, 'or its proxy, reaches web.whatsapp.com'],
    [502, 'or its proxy, reaches web.whatsapp.com'],
    [504, 'or its proxy, reaches web.whatsapp.com'],
    [440, 'Another session or server uses this account: close it first'],
    [401, 'The phone is no longer linked'],
    [403, 'GET /settings/sendLimits/one'],
    [405, 'GET /settings/sendLimits/one'],
    [undefined, 'GET /settings/sendLimits/one'],
  ])('is a failure that says what to do (%s)', async (statusReason, advice) => {
    // Its credentials can still look linked: the ones of a phone that was unlinked do.
    for (const creds of [{}, linked]) {
      instances.one = web(state, { ...closed(statusReason), creds });
      const { status, body } = await ask(action);
      expect(status).toBe(424);
      expect(body).toMatchObject({ status: 424, error: 'Failed Dependency' });
      const [message] = body.response.message;
      expect(message).toContain(advice);
      expect(message).toContain('GET /instance/connect/one again');
      expect(message.includes('(reason')).toBe(!!statusReason);
    }
  });

  it('is not one while it is going to connect again', async () => {
    instances.one = web(state, { ...closed(428), creds: linked, isReconnecting: true });
    expect(await ask(action)).toEqual({ status: 200, body: { ...noCode, ...stateOf('close') } });
  });
});
