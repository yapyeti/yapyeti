import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { startVapi } from '../fixtures/fake-vapi';
import { Call, CallOptions, Connector, pcm, startConnector } from '../fixtures/voice-connector';

const KEY = 'vapi-key-only-for-tests';
const eventually = <T>(test: () => T) => vi.waitFor(test, { timeout: 3_000, interval: 10 });

describe('the Vapi connector', () => {
  let vapi: Awaited<ReturnType<typeof startVapi>>;
  let connector: Connector;
  const calls: Call[] = [];
  const start = (env = {}) =>
    startConnector('voip-vapi-connector', {
      VAPI_API_KEY: KEY,
      VAPI_ASSISTANT_ID: 'assistant-1',
      VAPI_URL: vapi.url,
      ...env,
    });

  beforeAll(async () => {
    vapi = await startVapi(KEY);
    connector = await start();
  });
  afterAll(async () => {
    await connector?.stop();
    await vapi?.stop();
  });
  beforeEach(() => void Object.assign(vapi, { requests: [], calls: [], status: 201, delayMs: 0, joinable: true }));
  afterEach(async () => {
    calls.splice(0).forEach(({ socket }) => socket.terminate());
    await sleep(50);
  });

  const call = (options?: CallOptions, to = connector) => {
    calls.push(new Call(to, options));
    return calls.at(-1);
  };
  const answered = async (options?: CallOptions, to = connector) => {
    const evolution = call(options, to);
    await eventually(() => expect(evolution.opened).toBe(true));
    evolution.send({ type: 'start', direction: options?.direction ?? 'incoming' });
    evolution.send({ type: 'answered', callId: 'WHATSAPP-ID' });
    await eventually(() => expect(vapi.calls).toHaveLength(1));
    return { evolution, agent: vapi.calls[0] };
  };

  it.each([
    'http://user:hidden-word@pbx.example.test',
    'user:hidden-word@pbx.example.test',
    'http://user:hidden/word@pbx',
  ])('does not start with a user and a password in its address, and does not write them: %s', async (url) => {
    const reason = await start({ VAPI_URL: url }).then(
      () => 'it started',
      (error: Error) => error.message,
    );
    expect(reason).toContain('VAPI_URL must not carry a user or a password');
    expect(reason).not.toMatch(/hidden|word@|pbx/);
  });

  it('asks Vapi for the call as its documentation says', async () => {
    await answered();
    expect(vapi.requests).toEqual([
      {
        authorization: `Bearer ${KEY}`,
        type: 'application/json',
        body: {
          assistantId: 'assistant-1',
          transport: {
            provider: 'vapi.websocket',
            audioFormat: { format: 'pcm_s16le', container: 'raw', sampleRate: 16_000 },
          },
        },
      },
    ]);
  });

  it('has the call ready before an incoming one is answered, and joins it only then', async () => {
    const evolution = call();
    await eventually(() => expect(evolution.opened).toBe(true));
    expect(vapi.requests).toHaveLength(1);
    evolution.send({ type: 'start' });
    await sleep(200);
    expect(vapi.calls).toHaveLength(0);
  });

  it('creates nothing in Vapi while an outgoing call rings', async () => {
    const evolution = call({ direction: 'outgoing' });
    await eventually(() => expect(evolution.opened).toBe(true));
    evolution.send({ type: 'start' });
    await sleep(200);
    evolution.socket.close();
    await eventually(() => expect(evolution.closed).toBeDefined());
    expect(vapi.requests).toHaveLength(0);
  });

  it('passes the voice of the caller untouched, with what was said while Vapi connected', async () => {
    vapi.delayMs = 300;
    const evolution = call({ direction: 'outgoing' });
    await eventually(() => expect(evolution.opened).toBe(true));
    const said = pcm(1_500);
    // Without `answered`, as an Evolution API that only sends audio.
    for (let at = 0; at < said.length; at += 1_920) {
      evolution.socket.send(said.subarray(at, at + 1_920));
      await sleep(10);
    }
    await eventually(() => expect(Buffer.concat(vapi.calls[0]?.audio ?? []).equals(said)).toBe(true));
  });

  it('passes the voice of the agent whole and at its pace, however Vapi sends it', async () => {
    const { evolution, agent } = await answered();
    const speech = pcm(2_500);
    const started = performance.now();
    // A burst, cut in the middle of samples and with a piece larger than what Evolution takes.
    agent.socket.send(speech.subarray(0, 333));
    agent.socket.send(speech.subarray(333, 70_001));
    agent.socket.send(speech.subarray(70_001));
    await eventually(() => expect(evolution.heard).toHaveLength(speech.length));
    expect(evolution.heard.equals(speech)).toBe(true);
    expect(Math.max(...evolution.audio.map(({ length }) => length))).toBeLessThanOrEqual(1_920);
    // Never more than a second ahead of what has been spoken.
    let sentMs = 0;
    const ahead = evolution.audio.map(({ length }, i) => (sentMs += length / 32) - (evolution.audioTimes[i] - started));
    expect(Math.max(...ahead)).toBeLessThan(1_000);
  });

  it('hangs up when Vapi does, after the last words', async () => {
    const { evolution, agent } = await answered();
    const goodbye = pcm(1_500);
    agent.socket.send(goodbye);
    agent.socket.close();
    await eventually(() => expect(evolution.closed).toBe(1_000));
    expect(evolution.heard.equals(goodbye)).toBe(true);
    expect(evolution.messages).toEqual([{ v: 1, type: 'hangup', reason: 'Vapi ended the call' }]);
  });

  it('ends the call in Vapi when WhatsApp hangs up', async () => {
    const { evolution, agent } = await answered();
    evolution.send({ type: 'ended', by: 'peer' });
    evolution.socket.close(1_000);
    await eventually(() => expect(agent.closed).toBe(true));
    expect(agent.messages).toEqual([{ type: 'end-call' }]);
  });

  it('releases the Vapi call of an incoming one that nobody answered', async () => {
    const evolution = call();
    await eventually(() => expect(evolution.opened).toBe(true));
    evolution.socket.close(1_000);
    await eventually(() => expect(vapi.calls[0]?.closed).toBe(true));
    expect(vapi.calls[0].messages).toEqual([{ type: 'end-call' }]);
  });

  it('releases the Vapi call when Evolution gives up while it is created', async () => {
    vapi.delayMs = 300;
    const evolution = call();
    await eventually(() => expect(vapi.requests).toHaveLength(1));
    evolution.socket.terminate();
    await eventually(() => expect(vapi.calls[0]?.closed).toBe(true));
    expect(vapi.calls[0].messages).toEqual([{ type: 'end-call' }]);
    expect(evolution.opened).toBe(false);
    const next = call();
    await eventually(() => expect(next.opened).toBe(true));
  });

  it('releases the Vapi call when the person hangs up while it is created', async () => {
    vapi.delayMs = 300;
    const evolution = call({ direction: 'outgoing' });
    await eventually(() => expect(evolution.opened).toBe(true));
    evolution.send({ type: 'answered' });
    await eventually(() => expect(vapi.requests).toHaveLength(1));
    evolution.socket.close(1_000);
    await eventually(() => expect(vapi.calls[0]?.messages).toEqual([{ type: 'end-call' }]));
  });

  it('ends the calls in Vapi when it is stopped', async () => {
    const other = await start();
    const { agent } = await answered({}, other);
    await other.stop();
    expect(agent.messages).toEqual([{ type: 'end-call' }]);
  });

  it('waits for the calls being created when it is stopped, and ends them', async () => {
    vapi.delayMs = 1_500;
    const other = await start();
    const outgoing = call({ direction: 'outgoing' }, other);
    await eventually(() => expect(outgoing.opened).toBe(true));
    outgoing.send({ type: 'answered' });
    const incoming = call({ direction: 'incoming' }, other);
    await eventually(() => expect(vapi.requests).toHaveLength(2));
    await other.stop();
    expect(vapi.calls.map(({ messages }) => messages)).toEqual([[{ type: 'end-call' }], [{ type: 'end-call' }]]);
    expect(incoming.opened).toBe(false);
  });

  it('ends the calls in Vapi when it is stopped, although Evolution does not answer', async () => {
    const other = await start();
    const { evolution, agent } = await answered({}, other);
    evolution.socket.pause();
    await other.stop();
    expect(agent.messages).toEqual([{ type: 'end-call' }]);
  });

  it('ends the call in Vapi when Evolution disappears without closing', async () => {
    const other = await start({ PING_INTERVAL_MS: '1000' });
    const lost = await answered({}, other);
    const alive = call({}, other);
    let pings = 0;
    alive.socket.on('ping', () => (pings += 1));
    await eventually(() => expect(alive.opened).toBe(true));
    lost.evolution.socket.pause(); // it reads nothing more, so it answers no ping, and its connection stays open
    await vi.waitFor(() => expect(lost.agent.closed).toBe(true), 10_000);
    expect(lost.agent.messages).toEqual([{ type: 'end-call' }]);
    // The third one only comes to who answered the others.
    await vi.waitFor(() => expect(pings).toBeGreaterThan(2), 10_000);
    expect(alive.closed).toBeUndefined();
    await other.stop();
  });

  it('does not let WhatsApp answer a call that Vapi refuses', async () => {
    vapi.status = 400;
    const evolution = call();
    await eventually(() => expect(evolution.refused).toBe(503));
    expect(evolution.opened).toBe(false);
  });

  it('hangs up when Vapi fails after somebody answered', async () => {
    vapi.status = 500;
    const outgoing = call({ direction: 'outgoing' });
    await eventually(() => expect(outgoing.opened).toBe(true));
    outgoing.send({ type: 'answered' });
    await eventually(() => expect(outgoing.closed).toBe(1_000));
    expect(outgoing.messages).toEqual([{ v: 1, type: 'hangup', reason: 'Vapi answered 500 to the new call' }]);

    Object.assign(vapi, { status: 201, joinable: false });
    const incoming = call();
    await eventually(() => expect(incoming.opened).toBe(true));
    incoming.send({ type: 'answered' });
    await eventually(() => expect(incoming.closed).toBe(1_000));
  });

  it('ignores messages it does not know', async () => {
    const { evolution, agent } = await answered();
    evolution.socket.send('not json');
    evolution.socket.send('null');
    evolution.send({ type: 'something-new', reason: 'unknown' });
    agent.socket.send('{"type":"something-new"}');
    agent.socket.send(pcm(20));
    await eventually(() => expect(evolution.heard.equals(pcm(20))).toBe(true));
  });

  it('refuses whoever does not bring the token, and asks Vapi for nothing', async () => {
    for (const options of [{ token: '' }, { token: 'wrong' }]) {
      const evolution = call(options);
      await eventually(() => expect(evolution.refused).toBe(401));
    }
    const strange = call({ callId: '..%2Fother' });
    await eventually(() => expect(strange.refused).toBe(400));
    expect(vapi.requests).toHaveLength(0);
  });

  it('writes no secret in its log', async () => {
    await answered();
    const logs = connector.logs.join('\n');
    expect(logs).toContain('answered');
    for (const secret of [KEY, 'connector-token', '/transport']) expect(logs).not.toContain(secret);
  });

  it('does not start without its settings', async () => {
    await expect(startConnector('voip-vapi-connector', { VAPI_ASSISTANT_ID: 'a' })).rejects.toThrow(
      'VAPI_API_KEY is not set',
    );
    const env = { VAPI_API_KEY: KEY, VAPI_ASSISTANT_ID: 'a', CONNECTOR_TOKEN: 'short' };
    await expect(startConnector('voip-vapi-connector', env)).rejects.toThrow('at least 16 characters');
  });
});
