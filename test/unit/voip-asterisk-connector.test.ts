import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { FakeChannel, startAsterisk } from '../fixtures/fake-asterisk';
import { Call, CallOptions, Connector, handled, pcm, startConnector } from '../fixtures/voice-connector';

const PASSWORD = 'ari-password-only-for-tests';
const CUSHION = Buffer.alloc(120 * 32);
const eventually = <T>(test: () => T) => vi.waitFor(test, { timeout: 3_000, interval: 10 });

describe('the Asterisk connector', () => {
  let asterisk: Awaited<ReturnType<typeof startAsterisk>>;
  let connector: Connector;
  const calls: Call[] = [];

  const start = (env = {}) =>
    startConnector('voip-asterisk-connector', { ASTERISK_URL: asterisk.url, ASTERISK_PASSWORD: PASSWORD, ...env });

  beforeAll(async () => {
    asterisk = await startAsterisk('evolution', PASSWORD);
    connector = await start();
  });
  afterAll(async () => {
    await connector?.stop();
    await asterisk?.stop();
  });
  beforeEach(
    () =>
      void Object.assign(asterisk, {
        channels: [],
        globals: {},
        status: 200,
        readStatus: 200,
        held: undefined,
        delayMs: 0,
        ready: true,
      }),
  );
  afterEach(async () => {
    calls.splice(0).forEach(({ socket }) => socket.terminate());
    await sleep(50);
  });

  const call = (options?: CallOptions, to = connector) => {
    calls.push(new Call(to, options));
    return calls.at(-1);
  };
  const connected = async (options?: CallOptions) => {
    const evolution = call(options);
    await eventually(() => expect(evolution.opened).toBe(true));
    return { evolution, channel: asterisk.channels[0] };
  };
  const answered = async () => {
    const both = await connected();
    both.evolution.send({ type: 'start' });
    both.evolution.send({ type: 'answered', callId: 'WHATSAPP-ID' });
    await eventually(() => expect(both.channel.answered).toBe(true));
    return both;
  };

  it.each([
    'http://user:hidden-word@pbx.example.test',
    'user:hidden-word@pbx.example.test',
    'http://user:hidden/word@pbx',
  ])('does not start with a user and a password in its address, and does not write them: %s', async (url) => {
    const reason = await start({ ASTERISK_URL: url }).then(
      () => 'it started',
      (error: Error) => error.message,
    );
    expect(reason).toContain('ASTERISK_URL must not carry a user or a password');
    expect(reason).not.toMatch(/hidden|word@|pbx/);
  });

  it('leaves a channel waiting, and nothing rings until the call is answered', async () => {
    const { evolution, channel } = await connected({ direction: 'outgoing' });
    expect(channel.originate).toMatchObject({
      endpoint: 'WebSocket/INCOMING/c(slin16)f(json)n',
      context: 'from-whatsapp',
      extension: 's',
      variables: { WHATSAPP_DIRECTION: 'outgoing', WHATSAPP_INSTANCE: 'instance-1', WHATSAPP_CALL: 'session-1' },
    });
    evolution.send({ type: 'start' });
    await sleep(200);
    expect(channel.answered).toBe(false);
    evolution.send({ type: 'answered' });
    await eventually(() => expect(channel.answered).toBe(true));
  });

  it('takes the first audio as an answer', async () => {
    const { evolution, channel } = await connected();
    evolution.socket.send(pcm(60));
    await eventually(() => expect(channel.answered).toBe(true));
  });

  it('passes the voice of the caller whole, whatever the size of the messages', async () => {
    const { evolution, channel } = await answered();
    const said = pcm(900);
    for (const [from, to] of [
      [0, 1_920],
      [1_920, 2_020],
      [2_020, 9_000],
      [9_000, said.length],
    ]) {
      evolution.socket.send(said.subarray(from, to));
    }
    await eventually(() => expect(Buffer.concat(channel.played).equals(Buffer.concat([CUSHION, said]))).toBe(true));
    expect(channel.problems).toEqual([]);
  });

  it('never sends Asterisk a message that would end the call', async () => {
    const { evolution, channel } = await answered();
    const largest = pcm(2_048); // 64 KiB, the most that Evolution sends
    evolution.socket.send(largest);
    await eventually(() => expect(Buffer.concat(channel.played).equals(Buffer.concat([CUSHION, largest]))).toBe(true));
    expect(channel.problems).toEqual([]);
    expect(channel.hungUp).toBe(false);
  });

  describe('with ten seconds of voice in both directions', () => {
    const MESSAGE_MS = 60;
    const STALL_AT_MS = 4_020;
    const said = pcm(10_020, 1);
    const spoken = pcm(10_020, 2);
    const part = (from: number, to?: number) => said.subarray(from * 32, to && to * 32);

    /** Both people talk without pause. In the stall nothing arrives, and then all of it does at once. */
    async function talk(stallMs = 0) {
      const env = { ASTERISK_URL: asterisk.url, ASTERISK_PASSWORD: PASSWORD };
      const other = await startConnector('voip-asterisk-connector', env, { virtualClock: true });
      const evolution = call({}, other);
      await eventually(() => expect(evolution.opened).toBe(true));
      const [channel] = asterisk.channels;
      evolution.send({ type: 'answered' });
      await eventually(() => expect(channel.answered).toBe(true));

      let sentMs = 0;
      const pass = async (ms: number) => {
        channel.play(ms);
        await other.advance(ms);
        await handled(channel.socket); // the connector asks how long the queue is, and gets the answer
        for (const until = sentMs + ms; sentMs < until; sentMs += MESSAGE_MS) {
          evolution.socket.send(part(sentMs, sentMs + MESSAGE_MS));
          channel.socket.send(spoken.subarray(sentMs * 32, (sentMs + MESSAGE_MS) * 32));
        }
        await handled(evolution.socket);
        await handled(channel.socket);
      };
      while (sentMs < STALL_AT_MS) await pass(MESSAGE_MS);
      if (stallMs) await pass(stallMs);
      while (sentMs < said.length / 32) await pass(MESSAGE_MS);
      await eventually(() => expect(evolution.heard).toHaveLength(spoken.length));
      channel.play(5_000);
      await other.stop();
      expect(channel.problems).toEqual([]);
      return { toPhone: channel.heard, toWhatsApp: evolution.heard };
    }

    it('passes every byte, in order', async () => {
      const { toPhone, toWhatsApp } = await talk();
      expect(toPhone.equals(Buffer.concat([CUSHION, said]))).toBe(true);
      expect(toWhatsApp.equals(spoken)).toBe(true);
    });

    it('loses nothing in a stall under a second', async () => {
      const { toPhone, toWhatsApp } = await talk(840);
      const expected = [CUSHION, part(0, STALL_AT_MS), CUSHION, part(STALL_AT_MS)];
      expect(toPhone.equals(Buffer.concat(expected))).toBe(true);
      expect(toWhatsApp.equals(spoken)).toBe(true);
    });

    it('drops the oldest of a longer stall, and nothing else', async () => {
      const { toPhone, toWhatsApp } = await talk(1_500);
      // Of the 1,500 ms that arrive at once, 900 and the cushion make over a second. The last 120 of them are the new
      // cushion, so the voice goes on without a silence.
      const expected = [CUSHION, part(0, STALL_AT_MS), part(STALL_AT_MS + 780)];
      expect(toPhone.equals(Buffer.concat(expected))).toBe(true);
      expect(toWhatsApp.equals(spoken)).toBe(true);
    });
  });

  it('goes back to the present after a stall', async () => {
    const { evolution, channel } = await answered();
    const said = Array.from({ length: 31 }, (_, i) => pcm(60, i));
    said.forEach((part) => evolution.socket.send(part));
    const last = said.at(-1);
    await eventually(() => expect(Buffer.concat(channel.played).includes(last)).toBe(true));
    // 1.9 seconds arrived at once: what is left to play is under the limit, and starts with voice, not with silence.
    const left = Buffer.concat(channel.played);
    expect(left.length / 32).toBeLessThanOrEqual(1_200);
    expect(left.equals(Buffer.concat(said).subarray(-left.length))).toBe(true);
    expect(channel.problems).toEqual([]);
  });

  it('goes back to the present when Asterisk plays late', async () => {
    const { evolution, channel } = await answered();
    evolution.socket.send(pcm(60, 1));
    channel.queueLength = 200; // four seconds waiting, though only 180 ms were sent
    const { timesAsked } = channel;
    await eventually(() => expect(channel.timesAsked).toBeGreaterThan(timesAsked));
    await handled(channel.socket);
    evolution.socket.send(pcm(60, 2));
    await eventually(() =>
      expect(Buffer.concat(channel.played).equals(Buffer.concat([pcm(60, 1), pcm(60, 2)]))).toBe(true),
    );
  });

  it('stops sending when Asterisk is full, and goes on when it has room', async () => {
    const { evolution, channel } = await answered();
    channel.event('MEDIA_XOFF');
    await handled(channel.socket);
    evolution.socket.send(pcm(60, 1));
    await handled(evolution.socket);
    await handled(channel.socket);
    expect(channel.played).toHaveLength(0);
    channel.event('MEDIA_XON');
    await handled(channel.socket);
    evolution.socket.send(pcm(60, 2));
    await eventually(() =>
      expect(Buffer.concat(channel.played).equals(Buffer.concat([CUSHION, pcm(60, 2)]))).toBe(true),
    );
  });

  it('passes the voice of the phone untouched', async () => {
    const { evolution, channel } = await answered();
    const said = pcm(1_000);
    for (let at = 0; at < said.length; at += 640) channel.socket.send(said.subarray(at, at + 640));
    await eventually(() => expect(evolution.heard.equals(said)).toBe(true));
  });

  it('shows the number of the caller, if Evolution shares it, before the phone rings', async () => {
    const { evolution, channel } = await connected();
    evolution.send({ type: 'start', peer: { number: '15550100000', name: 'Ana' } });
    evolution.send({ type: 'answered' });
    await eventually(() => expect(channel.answered).toBe(true));
    expect(channel.numberWhenAnswered).toBe('15550100000');
    expect(connector.logs.join('\n')).not.toContain('15550100000');
    evolution.socket.close(1_000);
    await eventually(() => expect(asterisk.globals).toEqual({}));
  });

  it('does not pass on a number that is not one', async () => {
    const { evolution, channel } = await connected();
    evolution.send({ type: 'start', peer: { number: '1555${SHELL(id)}' } });
    evolution.send({ type: 'answered' });
    await eventually(() => expect(channel.answered).toBe(true));
    expect(channel.numberWhenAnswered).toBeUndefined();
  });

  it('hangs up in WhatsApp when the PBX does', async () => {
    const { evolution, channel } = await answered();
    channel.hangUp();
    await eventually(() => expect(evolution.closed).toBe(1_000));
    expect(evolution.messages).toEqual([{ v: 1, type: 'hangup', reason: 'the PBX hung up' }]);
  });

  it('hangs up in the PBX when WhatsApp does, answered or not', async () => {
    const first = await answered();
    first.evolution.socket.close(1_000);
    await eventually(() => expect(first.channel.hungUp).toBe(true));

    const { evolution } = await connected();
    evolution.socket.close(1_000);
    await eventually(() => expect(asterisk.channels[1].hungUp).toBe(true));
    expect(asterisk.channels[1].answered).toBe(false);
  });

  it('hangs up in the PBX when Evolution disappears without closing', async () => {
    const other = await start({ PING_INTERVAL_MS: '1000' });
    const lost = call({}, other);
    await eventually(() => expect(lost.opened).toBe(true));
    const alive = call({}, other);
    let pings = 0;
    alive.socket.on('ping', () => (pings += 1));
    await eventually(() => expect(alive.opened).toBe(true));
    lost.socket.pause(); // it reads nothing more, so it answers no ping, and its connection stays open
    await vi.waitFor(() => expect(asterisk.channels[0].hungUp).toBe(true), 10_000);
    // The third one only comes to who answered the others.
    await vi.waitFor(() => expect(pings).toBeGreaterThan(2), 10_000);
    expect(alive.closed).toBeUndefined();
    expect(asterisk.channels[1].hungUp).toBe(false);
    await other.stop();
  });

  it('hangs up in WhatsApp when Asterisk stops answering without closing', async () => {
    const env = { ASTERISK_URL: asterisk.url, ASTERISK_PASSWORD: PASSWORD, PING_INTERVAL_MS: '600000' };
    const other = await startConnector('voip-asterisk-connector', env, { virtualClock: true });
    const evolution = call({}, other);
    await eventually(() => expect(evolution.opened).toBe(true));
    const [channel] = asterisk.channels;
    const pass = async (seconds: number) => {
      for (let second = 0; second < seconds; second++) {
        await other.advance(1_000);
        await handled(channel.socket);
      }
    };
    await pass(30);
    channel.frozen = true;
    await pass(9);
    channel.frozen = false; // it was only late
    await pass(15);
    expect(evolution.closed).toBeUndefined();
    channel.frozen = true;
    await pass(10);
    await other.advance(1_000);
    await eventually(() => expect(evolution.closed).toBe(1_000));
    await other.stop();
  });

  it('leaves no channel behind when Evolution gives up while it is prepared', async () => {
    asterisk.ready = false;
    const evolution = call();
    await eventually(() => expect(asterisk.channels[0]?.socket).toBeDefined());
    evolution.socket.terminate();
    await eventually(() => expect(asterisk.channels[0].hungUp).toBe(true));
  });

  it('leaves no channel behind when Evolution gives up before Asterisk creates it', async () => {
    asterisk.delayMs = 300;
    const evolution = call();
    await sleep(100);
    evolution.socket.terminate();
    await eventually(() => expect(asterisk.channels[0]?.hungUp).toBe(true));
  });

  it('does not let WhatsApp answer when Asterisk is not ready', async () => {
    asterisk.status = 500;
    const failed = call();
    await eventually(() => expect(failed.refused).toBe(503));

    Object.assign(asterisk, { status: 200, ready: false, channels: [] });
    const silent = call();
    await vi.waitFor(() => expect(silent.refused).toBe(503), { timeout: 5_000 });
    await eventually(() => expect(asterisk.channels[0].hungUp).toBe(true));
  }, 10_000);

  describe('transferring the call to a phone', () => {
    const NUMBER = '15550100001';
    const DIAL = { type: 'dial', id: 't1', number: NUMBER, ringSeconds: 30, maxSeconds: 180 };
    const said = (phone: FakeChannel) => Buffer.concat(phone.played);
    type Transfer = { evolution: Call; agent: FakeChannel; phone: FakeChannel };
    const statuses = ({ messages }: Call) => messages.map(({ id, status, reason }) => [id, status, reason]);
    /** What the dialplan writes in Asterisk. */
    const becomes = (phone: FakeChannel, status: string) =>
      (asterisk.globals[`WHATSAPP_TRANSFER_${phone.originate.channelId}`] = status);

    /** Somebody speaks with the agent, and Evolution has asked for a phone, which rings. */
    async function ringing() {
      const { evolution, channel: agent } = await answered();
      evolution.send(DIAL);
      await eventually(() => expect(asterisk.channels[1]?.answered).toBe(true));
      return { evolution, agent, phone: asterisk.channels[1] };
    }
    async function phoneAnswered() {
      const all = await ringing();
      becomes(all.phone, 'ANSWERED');
      await eventually(() => expect(statuses(all.evolution).at(-1)).toEqual(['t1', 'answered', undefined]));
      return all;
    }
    async function joined() {
      const all = await phoneAnswered();
      all.evolution.send({ type: 'dial_confirmed', id: 't1' });
      await eventually(() => expect(all.agent.hungUp).toBe(true));
      return all;
    }
    let seed = 10;
    /** The person and the agent hear each other, and nobody else is heard. */
    async function speaksWith(evolution: Call, channel: FakeChannel) {
      const [voice, answer] = [pcm(60, seed++), pcm(60, seed++)];
      evolution.socket.send(voice);
      await eventually(() => expect(said(channel).includes(voice)).toBe(true));
      channel.socket.send(answer);
      await eventually(() => expect(evolution.heard.subarray(-answer.length).equals(answer)).toBe(true));
    }

    it('does not hang up WhatsApp when the phone takes the place of the agent', async () => {
      const { evolution, phone } = await joined();
      await sleep(200);
      expect(evolution.messages.filter(({ type }) => type === 'hangup')).toEqual([]);
      expect(evolution.closed).toBeUndefined();
      expect(phone.hungUp).toBe(false);
      await speaksWith(evolution, phone);
    });

    it('says at once that it rings, and dials in the context of the transfers with its limits', async () => {
      const { evolution } = await answered();
      asterisk.delayMs = 500;
      evolution.send(DIAL);
      await eventually(() => expect(statuses(evolution)).toEqual([['t1', 'ringing', undefined]]));
      expect(asterisk.channels).toHaveLength(1);
      await eventually(() => expect(asterisk.channels[1]?.answered).toBe(true));
      expect(asterisk.channels[1].originate).toMatchObject({
        context: 'whatsapp-transfer',
        extension: NUMBER,
        variables: { WHATSAPP_CALL: 'session-1', WHATSAPP_RING_SECONDS: '30', WHATSAPP_MAX_MS: '180000' },
      });
      expect(connector.logs.join('\n')).not.toContain(NUMBER);
    });

    it('goes on with the agent until Evolution confirms the phone', async () => {
      const { evolution, agent, phone } = await phoneAnswered();
      phone.socket.send(pcm(60, 3));
      await handled(phone.socket);
      await speaksWith(evolution, agent);
      expect(evolution.heard).toHaveLength(60 * 32);
      expect(said(phone)).toHaveLength(0);
      expect(agent.hungUp).toBe(false);
    });

    it('ends the call when the phone hangs up after taking it', async () => {
      const { evolution, phone } = await joined();
      phone.hangUp();
      await eventually(() => expect(evolution.closed).toBe(1_000));
      expect(evolution.messages.at(-1)).toMatchObject({ type: 'hangup' });
      await eventually(() => expect(asterisk.globals).toEqual({}));
    });

    it.each([
      ['BUSY', 'busy'],
      ['NOANSWER', 'no_answer'],
      ['CONGESTION', 'unavailable'],
      ['NOTALLOWED', 'unavailable'],
    ])('goes on with the agent when Asterisk says %s, and says why', async (status, reason) => {
      const { evolution, agent, phone } = await ringing();
      becomes(phone, status);
      phone.hangUp();
      await eventually(() => expect(statuses(evolution).at(-1)).toEqual(['t1', 'failed', reason]));
      expect(connector.logs.at(-1)).toContain(
        status === 'NOTALLOWED' ? 'not in TRUNK_ALLOWED' : `Asterisk says ${status}`,
      );
      await eventually(() => expect(asterisk.globals).toEqual({}));
      await speaksWith(evolution, agent);
      expect(evolution.closed).toBeUndefined();
    });

    it('goes on with the agent when there is no channel, or it ends without a word', async () => {
      const { evolution, channel: agent } = await answered();
      asterisk.status = 500;
      evolution.send(DIAL);
      await eventually(() => expect(statuses(evolution).at(-1)).toEqual(['t1', 'failed', 'unavailable']));
      asterisk.status = 200;
      evolution.send({ ...DIAL, id: 't2' });
      await eventually(() => expect(asterisk.channels[1]?.answered).toBe(true));
      asterisk.channels[1].hangUp();
      await eventually(() => expect(statuses(evolution).at(-1)).toEqual(['t2', 'failed', 'unavailable']));
      await speaksWith(evolution, agent);
    });

    it('says why also when the phone is gone before the answer about it arrives', async () => {
      const { evolution, phone } = await ringing();
      let release: () => void;
      asterisk.held = new Promise((resolve) => (release = resolve));
      await sleep(300); // the connector has asked, and what it will be told is that there is nothing yet
      becomes(phone, 'BUSY');
      phone.hangUp();
      await handled(evolution.socket);
      await sleep(100);
      release();
      await eventually(() => expect(statuses(evolution).at(-1)).toEqual(['t1', 'failed', 'busy']));
    });

    it('does not leave a phone on the line when Asterisk does not say how it is doing', async () => {
      const { evolution, agent, phone } = await ringing();
      asterisk.readStatus = 500;
      await vi.waitFor(() => expect(statuses(evolution).at(-1)).toEqual(['t1', 'failed', 'unavailable']), 6_000);
      await eventually(() => expect(phone.hungUp).toBe(true));
      expect(connector.logs.join('\n')).toContain('does not say how it is doing');
      await speaksWith(evolution, agent);
    });

    it('does not join a phone that has not answered', async () => {
      const { evolution, agent, phone } = await ringing();
      evolution.send({ type: 'dial_confirmed', id: 't1' });
      await speaksWith(evolution, agent);
      expect(said(phone)).toHaveLength(0);
    });

    it('says that it failed when the phone hangs up before the confirmation', async () => {
      const { evolution, agent, phone } = await phoneAnswered();
      phone.hangUp();
      await eventually(() => expect(statuses(evolution).at(-1)).toEqual(['t1', 'failed', 'unavailable']));
      evolution.send({ type: 'dial_confirmed', id: 't1' });
      await speaksWith(evolution, agent);
      expect(agent.hungUp).toBe(false);
    });

    it.each([
      ['rings', ringing],
      ['has answered', phoneAnswered],
    ])('hangs up the phone when Evolution calls it off while it %s, and can dial again', async (_, state) => {
      const { evolution, agent, phone } = await state();
      evolution.send({ type: 'transfer_status', id: 'other', status: 'failed', reason: 'unavailable' });
      await handled(evolution.socket);
      expect(phone.hungUp).toBe(false);
      evolution.send({ type: 'transfer_status', id: 't1', status: 'failed', reason: 'no_answer' });
      await eventually(() => expect(phone.hungUp).toBe(true));
      await eventually(() => expect(asterisk.globals).toEqual({}));
      await speaksWith(evolution, agent);

      evolution.send({ ...DIAL, id: 't2' });
      await eventually(() => expect(asterisk.channels[2]?.answered).toBe(true));
      becomes(asterisk.channels[2], 'ANSWERED');
      await eventually(() => expect(statuses(evolution).at(-1)).toEqual(['t2', 'answered', undefined]));
      evolution.send({ type: 'dial_confirmed', id: 't2' });
      await speaksWith(evolution, asterisk.channels[2]);
    });

    it.each([
      [
        'Evolution calls it off',
        (evolution: Call) => evolution.send({ type: 'transfer_status', id: 't1', status: 'failed' }),
      ],
      ['the call ends', (evolution: Call) => evolution.socket.close(1_000)],
    ])('dials nobody if %s while the channel is prepared', async (_, end) => {
      const { evolution } = await answered();
      asterisk.delayMs = 300;
      evolution.send(DIAL);
      await sleep(100);
      end(evolution);
      await eventually(() => expect(asterisk.channels[1]?.hungUp).toBe(true));
      expect(asterisk.channels[1].answered).toBe(false);
    });

    it('does not wait for a channel that is not ready to let it go', async () => {
      const { evolution } = await answered();
      asterisk.ready = false;
      evolution.send(DIAL);
      await eventually(() => expect(asterisk.channels[1]?.socket).toBeDefined());
      evolution.send({ type: 'transfer_status', id: 't1', status: 'failed' });
      await vi.waitFor(() => expect(asterisk.channels[1].hungUp).toBe(true), 1_000);
    });

    it.each([
      ['rings', ringing],
      ['has answered', phoneAnswered],
      ['is on the call', joined],
    ])('hangs up everybody when WhatsApp does while the phone %s', async (_, state) => {
      const { evolution, agent, phone } = await state();
      evolution.socket.close(1_000);
      await eventually(() => expect([agent.hungUp, phone.hungUp]).toEqual([true, true]));
      await eventually(() => expect(asterisk.globals).toEqual({}));
    });

    it('gives the call to the phone when the agent hangs up before the connector knows that it answered', async () => {
      const { evolution, agent, phone } = await ringing();
      let release: () => void;
      asterisk.held = new Promise((resolve) => (release = resolve));
      await sleep(300); // it has asked, and what it will be told is that the phone rings
      becomes(phone, 'ANSWERED');
      agent.hangUp();
      await sleep(100);
      asterisk.held = undefined;
      release();
      await eventually(() => expect(statuses(evolution).at(-1)).toEqual(['t1', 'answered', undefined]));
      evolution.send({ type: 'dial_confirmed', id: 't1' });
      await speaksWith(evolution, phone);
    });

    it('does not say that a phone answered when it has already hung up', async () => {
      const { evolution, agent, phone } = await ringing();
      let release: () => void;
      asterisk.held = new Promise((resolve) => (release = resolve));
      await sleep(300);
      becomes(phone, 'ANSWERED');
      phone.hangUp();
      await sleep(100);
      asterisk.held = undefined;
      release();
      await eventually(() => expect(statuses(evolution).at(-1)).toEqual(['t1', 'failed', 'unavailable']));
      expect(statuses(evolution)).not.toContainEqual(['t1', 'answered', undefined]);
      await speaksWith(evolution, agent);
    });

    it('does not dial when the PBX has hung up and the call is closing', async () => {
      const { evolution, channel: agent } = await answered();
      evolution.socket.pause(); // its end takes long to arrive
      agent.hangUp();
      await sleep(100);
      evolution.send(DIAL);
      await sleep(300);
      expect(asterisk.channels).toHaveLength(1);
    });

    it('gives the call to the phone when the agent hangs up just before the confirmation', async () => {
      const { evolution, agent, phone } = await phoneAnswered();
      agent.hangUp();
      await sleep(300);
      expect(evolution.messages.filter(({ type }) => type === 'hangup')).toEqual([]);
      evolution.send({ type: 'dial_confirmed', id: 't1' });
      await speaksWith(evolution, phone);
      await sleep(3_000); // what it would have waited for the confirmation
      await speaksWith(evolution, phone);
      expect(evolution.closed).toBeUndefined();
    }, 10_000);

    it.each([
      [
        'Evolution calls it off',
        ({ evolution }: Transfer) => evolution.send({ type: 'transfer_status', id: 't1', status: 'failed' }),
        1_000,
      ],
      ['the phone hangs up too', ({ phone }: Transfer) => phone.hangUp(), 1_000],
      ['Evolution says nothing', () => undefined, 5_000],
    ])('ends the call when the agent leaves before the confirmation and %s', async (_, then, timeout) => {
      const all = await phoneAnswered();
      all.agent.hangUp();
      await sleep(100);
      then(all);
      await vi.waitFor(() => expect(all.evolution.closed).toBe(1_000), timeout);
      await eventually(() => expect(all.phone.hungUp).toBe(true));
    });

    it('ends the call, and the ringing, when the agent hangs up', async () => {
      const { evolution, agent, phone } = await ringing();
      evolution.socket.pause(); // the connection with Evolution is cut, so its end takes long
      agent.hangUp();
      await eventually(() => expect(phone.hungUp).toBe(true));
      evolution.socket.resume();
      await eventually(() => expect(evolution.closed).toBe(1_000));
    });

    it('dials one phone at a time, and only what it understands', async () => {
      const { evolution } = await answered();
      for (const wrong of [
        { number: '1555${SHELL(id)}' },
        { maxSeconds: 0 },
        { maxSeconds: 3_601 },
        { ringSeconds: 61 },
        { maxSeconds: undefined },
        { ringSeconds: 1.5 },
      ])
        evolution.send({ ...DIAL, ...wrong });
      await handled(evolution.socket);
      expect(evolution.messages).toEqual([]);
      evolution.send(DIAL);
      evolution.send(DIAL);
      evolution.send({ ...DIAL, id: 't2' });
      await eventually(() => expect(asterisk.channels[1]?.answered).toBe(true));
      expect(statuses(evolution)).toEqual([
        ['t1', 'ringing', undefined],
        ['t2', 'failed', 'unavailable'],
      ]);
      expect(asterisk.channels).toHaveLength(2);
    });
  });

  it('ignores messages it does not know', async () => {
    const { evolution, channel } = await answered();
    evolution.socket.send('not json');
    evolution.socket.send('null');
    evolution.send({ type: 'something-new' });
    channel.event('SOMETHING_NEW');
    channel.socket.send(pcm(20));
    await eventually(() => expect(evolution.heard.equals(pcm(20))).toBe(true));
  });

  it('refuses whoever does not bring the token, and creates nothing in Asterisk', async () => {
    for (const options of [{ token: '' }, { token: 'wrong' }]) {
      const evolution = call(options);
      await eventually(() => expect(evolution.refused).toBe(401));
    }
    const strange = call({ callId: '..%2Fother' });
    await eventually(() => expect(strange.refused).toBe(400));
    expect(asterisk.channels).toHaveLength(0);
  });

  it('writes no secret in its log', async () => {
    const logs = connector.logs.join('\n');
    expect(logs).toContain('answered');
    for (const secret of [PASSWORD, 'connector-token']) expect(logs).not.toContain(secret);
  });
});
