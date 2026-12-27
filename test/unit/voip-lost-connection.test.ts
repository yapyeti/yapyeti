import { once } from 'node:events';
import { createServer } from 'node:net';
import { afterEach, expect, it, vi } from 'vitest';

import { Call, Connector, startConnector, TOKEN } from '../fixtures/voice-connector';

let connector: Connector | undefined;
const calls: Call[] = [];
afterEach(async () => {
  calls.splice(0).forEach(({ socket }) => socket.terminate());
  await connector?.stop();
});

/** The bridge only tells the port that it was given. */
async function freePort() {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as any;
  server.close();
  await once(server, 'close');
  return String(port);
}

const bridgeEnv = { LIVEKIT_URL: 'ws://livekit.test', LIVEKIT_API_KEY: 'key', LIVEKIT_API_SECRET: 'secret', BRIDGE_TOKEN: TOKEN };
const phoneEnv = {
  CONNECTOR_PORT: '0',
  INSTANCE: 'support',
  INSTANCE_KEY: 'key',
  // Nobody signs in here: any line with the right shape will do.
  PHONE_USERS: `ana:scrypt:16384:${'A'.repeat(22)}:${'A'.repeat(43)}`,
};
const tools: Array<[string, Record<string, string>, object?]> = [
  ['voip-connector-example', {}],
  ['voip-asterisk-connector', { ASTERISK_URL: 'http://127.0.0.1:1', ASTERISK_PASSWORD: 'password' }],
  ['voip-vapi-connector', { VAPI_API_KEY: 'key', VAPI_ASSISTANT_ID: 'assistant' }],
  ['voip-browser-phone', phoneEnv, { file: 'phone.mjs' }],
  ['voip-livekit-bridge', bridgeEnv, { file: 'bridge.mjs', imports: ['simulated-livekit.mjs'] }],
];

// With one of these, the first ping would end every call at once.
it.each(tools)('%s does not start with a time between pings that is not one, and says it', async (tool, env, options) => {
  const refused = await Promise.all(
    ['15s', '0', '-1', '99', '600001'].map((value) =>
      startConnector(tool, { ...env, PING_INTERVAL_MS: value }, options).then(
        (started) => started.stop().then(() => `started with ${value}`),
        (error) => error.message,
      ),
    ),
  );
  for (const message of refused)
    expect(message).toContain('PING_INTERVAL_MS must be a number of milliseconds from 100 to 600000');
}, 20_000);

it.each(tools)('%s starts without a time between pings', async (tool, env, options) => {
  connector = await startConnector(tool, { ...env, PORT: await freePort(), PING_INTERVAL_MS: '' }, options);
  expect(connector.port).toBeGreaterThan(0);
}, 20_000);

it.each([
  ['the example connector', 'voip-connector-example', /\[lost\] closed after hearing/, /\[alive\] closed/],
  ['the LiveKit bridge', 'voip-livekit-bridge', /deleted wa-instance-1-lost/, /deleted wa-instance-1-alive/],
])(
  '%s ends a call whose other side disappears without closing, and no other',
  async (_name, tool, ended, other) => {
    const isBridge = tool === 'voip-livekit-bridge';
    const livekit = { LIVEKIT_URL: 'ws://livekit.test', LIVEKIT_API_KEY: 'key', LIVEKIT_API_SECRET: 'secret' };
    connector = await startConnector(
      tool,
      { PING_INTERVAL_MS: '500', ...(isBridge && { ...livekit, BRIDGE_TOKEN: TOKEN, PORT: await freePort() }) },
      isBridge ? { file: 'bridge.mjs', imports: ['simulated-livekit.mjs'] } : {},
    );
    const [lost, alive] = ['lost', 'alive'].map((callId) => new Call(connector!, { callId }));
    calls.push(lost, alive);
    let pings = 0;
    alive.socket.on('ping', () => (pings += 1));
    await vi.waitFor(() => expect([lost.opened, alive.opened]).toEqual([true, true]), 5_000);

    lost.socket.pause(); // it reads nothing more, so it answers no ping, and its connection stays open
    await vi.waitFor(() => expect(connector!.logs.join('\n')).toMatch(ended), 5_000);
    expect(connector.logs.join('\n')).toContain('YapYeti does not answer');
    // The fourth one only comes to who answered the others.
    await vi.waitFor(() => expect(pings).toBeGreaterThan(3), 5_000);
    expect(alive.closed).toBeUndefined();
    expect(connector.logs.join('\n')).not.toMatch(other);
  },
  20_000,
);
