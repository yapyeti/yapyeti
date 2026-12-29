import http from 'node:http';
import { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';

import * as line from '../fixtures/browser-phone';
import {
  ANA,
  ANA_HIDDEN,
  eventually,
  FakeYapYeti,
  GROUP,
  KEY,
  ORIGIN,
  Panel,
  PASSWORD,
  Person,
  startPanel,
  startYapYeti,
  usersOf,
} from '../fixtures/web-panel';

/** The panel with the real phone of tools/voip-browser-phone behind it. Only YapYeti is simulated, once for each. */

const NUMBER = ANA.split('@')[0];
const PHONE_PASSWORD = 'password-of-the-panel-in-the-phone';
const voice = (value: number) => Buffer.alloc(1_280, value);

let api: FakeYapYeti;
let calls: Awaited<ReturnType<typeof line.startYapYeti>>;
let phone: line.Phone;
let panel: Panel;
let ana: Person;
const people: Person[] = [];
const lines: Line[] = [];

/** The WebSocket of a page, for a call. */
class Line {
  readonly messages: any[] = [];
  readonly audio: Buffer[] = [];
  closed = false;
  /** What the panel answered to open it. */
  headers: http.IncomingHttpHeaders;
  readonly socket: WebSocket;
  readonly opened: Promise<Line>;

  constructor(person: Person, { origin = ORIGIN, path = '/api/phone/line' } = {}) {
    lines.push(this);
    this.socket = new WebSocket(`${person.panel.url.replace('http', 'ws')}${path}`, {
      headers: { cookie: person.cookie, origin },
    });
    this.socket.on('error', () => undefined);
    this.socket.on('close', () => (this.closed = true));
    this.socket.on('upgrade', ({ headers }) => (this.headers = headers));
    this.socket.on('message', (data: Buffer, isBinary) =>
      isBinary ? this.audio.push(data) : this.messages.push(JSON.parse(data.toString())),
    );
    this.opened = new Promise((resolve, reject) => {
      this.socket.on('open', () => resolve(this));
      this.socket.on('unexpected-response', (request, response) => {
        request.destroy();
        reject(new Error(String(response.statusCode)));
      });
    });
    this.opened.catch(() => undefined);
  }
  ask(message: object) {
    this.socket.send(JSON.stringify(message));
  }
  call(test: (call: any) => boolean) {
    return eventually(() => {
      const found = this.messages.filter(({ type }) => type === 'call').find(test);
      if (!found) throw new Error(`Not among ${JSON.stringify(this.messages)}`);
      return found;
    });
  }
}

const settings = (service = phone.url) => ({
  YAPYETI_URL: api.url,
  PHONE_PAGE_URL: `${line.ORIGIN}/`,
  PHONE_SERVICE_URL: service,
  PHONE_USER: 'panel',
  PHONE_PASSWORD,
});
async function startLine(env = {}) {
  const { userLine } = await import(`${process.cwd()}/tools/voip-browser-phone/users.mjs`);
  phone = await line.startPhone({
    YAPYETI_URL: calls.url,
    PHONE_USERS: await userLine('panel', PHONE_PASSWORD),
    ...env,
  });
  calls.phone = phone;
}
async function start(env = {}) {
  await startLine();
  panel = await startPanel({ ...settings(), ...env });
  ana = await enter('ana');
}
async function enter(user: string) {
  const person = await new Person(panel).signIn(user);
  people.push(person);
  return person;
}
const isReady = ({ line }: any) => line === 'ready';
/** Rings in the phone and, as WhatsApp is only one, in what the panel can ask. */
function ring(callId: string, peer = ANA) {
  calls.ring(callId, peer);
  api.answers.status = () => ({ status: 200, body: { calls: calls.calls } });
}
const rings = (person: Person) => person.of('phone').at(-1)?.rings;
/** A call that Ana is speaking on. */
async function speak(person = ana) {
  const own = await new Line(person).opened;
  own.ask({ type: 'dial', own: 1, number: NUMBER });
  const leg = await eventually(() => {
    expect(calls.legs.at(-1)?.closed).toBe(false);
    return calls.legs.at(-1);
  });
  await own.call(({ state }) => state === 'calling');
  leg.send({ type: 'answered' });
  await own.call(({ state }) => state === 'active');
  return { own, leg };
}

beforeEach(async () => {
  api = await startYapYeti();
  calls = await line.startYapYeti();
});
afterEach(async () => {
  people.splice(0).forEach((person) => person.leave());
  lines.splice(0).forEach(({ socket }) => socket.terminate());
  await Promise.all([panel?.stop(), phone?.stop()]);
  api.stop();
  calls.stop();
});

describe('who calls, in the web panel', () => {
  it('every page is told with the chat and the card of the person, also the ones that come later', async () => {
    await start();
    api.add({ conversation: 'hello' });
    await ana.open();
    await ana.event('phone', isReady);
    ring('CALL1');
    const told = await ana.event('phone', ({ rings }) => rings[0]?.chat?.name === 'Ana');
    expect(told.rings).toHaveLength(1);
    expect(told.rings[0]).toMatchObject({ number: NUMBER, chat: { id: await ana.chat(), number: NUMBER } });

    const leo = await (await enter('leo')).open();
    expect(rings(leo)[0]).toMatchObject({ id: told.rings[0].id, chat: { name: 'Ana' } });

    calls.calls[0].status = 'missed';
    const end = await ana.event('ringEnd');
    expect(end).toMatchObject({ id: told.rings[0].id, reason: 'missed', number: NUMBER, chat: { name: 'Ana' } });
    await eventually(() => expect(rings(ana)).toEqual([]));
  });

  it('somebody whose number WhatsApp hides is found by their private address, and joined when the number is known', async () => {
    await start();
    api.add({ conversation: 'from the private one' }, { from: ANA_HIDDEN });
    await ana.open();
    ring('CALL1', ANA_HIDDEN);
    const { rings: found } = await ana.event('phone', ({ rings }) => rings[0]?.chat);
    expect(found[0].number).toBeUndefined();
    expect(found[0].chat).toMatchObject({ name: 'Ana', id: await ana.chat() });

    api.hidden[NUMBER] = ANA_HIDDEN;
    calls.answers.history = {
      status: 200,
      body: { calls: [{ callId: 'CALL1', createdAt: calls.calls[0].createdAt, peerNumber: NUMBER }] },
    };
    // The phone asks for it a few times, one each second.
    const joined = await ana.event('phone', ({ rings }) => rings[0]?.number && rings[0].chat.name === 'Ana');
    expect(joined.rings[0].chat).toMatchObject({ number: NUMBER, id: await ana.chat() });
    expect((await ana.get('chats')).chats).toHaveLength(1);
  });

  it('a call of somebody who never wrote rings too, and one of a group does not', async () => {
    await start();
    await ana.open();
    ring('GROUP1', GROUP);
    ring('CALL1', '15550100077@s.whatsapp.net');
    const { rings: found } = await ana.event('phone', ({ rings }) => rings[0]?.chat);
    expect(found).toHaveLength(1);
    expect(found[0].chat).toMatchObject({ number: '15550100077' });
    expect(found[0].chat.name).toBeUndefined();
    expect((await ana.get(`chats/${found[0].chat.id}/card`)).status).toBe(200);
  });

  it('gets nothing from the panel if they never wrote: it starts no chats', async () => {
    await start();
    await ana.open();
    const stranger = '15550100077@s.whatsapp.net';
    ring('CALL1', stranger);
    const { rings: found } = await ana.event('phone', ({ rings }) => rings[0]?.chat);
    const { id } = found[0].chat;
    const send = (person: Person, name: string) =>
      person.get(`chats/${id}/messages`, { body: { id: name.padEnd(16, '0'), text: 'the price is 20' } });
    expect((await send(ana, 'one')).status).toBe(202);
    expect(await ana.event('send', ({ state }) => state !== 'sending')).toMatchObject({
      state: 'notSent',
      error: 'notStarted',
      chatId: id,
    });
    expect(api.asked('sendText')).toEqual([]);

    // Not in the list of YapYeti, as a chat whose last message does not fit in an answer, and no page is open to see it come.
    // It is there all the same.
    const leo = await enter('leo');
    ana.leave();
    await new Promise((resolve) => setTimeout(resolve, 500));
    api.answers.findChats = () => ({ status: 200, body: [] });
    api.add({ conversation: 'how much is it?' }, { from: stranger, name: 'Eva' });
    expect((await send(leo, 'two')).status).toBe(202);
    await eventually(() => expect(api.asked('sendText').map(({ body }) => body.number)).toEqual([stranger]));
  });

  it('gets an answer if their chat is under the private address, which could not be asked for at first', async () => {
    await start();
    api.answers.findChats = () => ({ status: 200, body: [] });
    api.add({ conversation: 'from the private one' }, { from: ANA_HIDDEN });
    await ana.open();
    ring('CALL1');
    const { rings: found } = await ana.event('phone', ({ rings }) => rings[0]?.chat);
    await eventually(() => expect(api.asked('fetchLid')).toHaveLength(1));
    api.hidden[NUMBER] = ANA_HIDDEN;
    const body = { id: 'one'.padEnd(16, '0'), text: 'the price is 20' };
    expect((await ana.get(`chats/${found[0].chat.id}/messages`, { body })).status).toBe(202);
    await eventually(() => expect(api.asked('sendText').map(({ body }) => body.number)).toEqual([ANA_HIDDEN]));
  });

  it('gets an answer although WhatsApp has not said yet if they have a private address', async () => {
    await start();
    api.answers.findChats = () => ({ status: 200, body: [] });
    api.add({ conversation: 'from the private one' }, { from: ANA_HIDDEN });
    let say = (_: unknown) => {};
    api.answers.fetchLid = () => new Promise((resolve) => (say = resolve));
    await ana.open();
    ring('CALL1');
    const { rings: found } = await ana.event('phone', ({ rings }) => rings[0]?.chat);
    await eventually(() => expect(api.asked('fetchLid')).toHaveLength(1));
    const body = { id: 'one'.padEnd(16, '0'), text: 'the price is 20' };
    expect((await ana.get(`chats/${found[0].chat.id}/messages`, { body })).status).toBe(202);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(ana.of('send').filter(({ state }) => state !== 'sending')).toEqual([]);
    say({ status: 200, body: { lid: ANA_HIDDEN } });
    await eventually(() => expect(api.asked('sendText').map(({ body }) => body.number)).toEqual([ANA_HIDDEN]));
    expect(api.asked('fetchLid')).toHaveLength(1);
  });

  it.each([
    ['missed when they gave up before whoever answered could hear them', 'missed', 'missed'],
    ['answered on another device when the mobile picked it up meanwhile', 'answeredElsewhere', 'elsewhere'],
  ])('is told as %s', async (_, status, reason) => {
    await start();
    api.add({ conversation: 'hello' });
    const leo = await (await enter('leo')).open();
    await ana.open();
    ring('CALL1');
    const { rings: found } = await ana.event('phone', ({ rings }) => rings[0]?.chat?.name === 'Ana');
    const own = await new Line(ana).opened;
    own.ask({ type: 'answer', own: 1, id: found[0].id });
    expect(await leo.event('ringEnd')).toMatchObject({ reason: 'taken' });
    const leg = await eventually(() => {
      expect(calls.legs).toHaveLength(1);
      return calls.legs[0];
    });
    calls.calls[0].status = status;
    leg.end({ by: 'missed' });
    await own.call(({ state }) => state === 'ended');
    for (const person of [ana, leo])
      expect(await person.event('ringEnd', (end) => end.reason !== 'taken')).toMatchObject({
        id: found[0].id,
        reason,
        number: NUMBER,
        chat: { name: 'Ana' },
      });
  });

  it('is not told as missed when they talked, nor when whoever answered hung up or could not', async () => {
    await start();
    const leo = await (await enter('leo')).open();
    await ana.open();
    /** Answers the one that rings now. */
    const answer = async (person: Person) => {
      const { id } = await eventually(() => {
        expect(rings(person)).toHaveLength(1);
        return rings(person)[0];
      });
      const own = await new Line(person).opened;
      own.ask({ type: 'answer', own: 1, id });
      return own;
    };
    /** Longer than the panel waits to know if one rings again. */
    const later = () => new Promise((resolve) => setTimeout(resolve, 3_000));
    // YapYeti refuses the first one, it goes on ringing, and Leo talks.
    calls.answers.accept = { status: 503, body: {} };
    ring('CALL1');
    await (await answer(ana)).call(({ state }) => state === 'ended');
    await eventually(() => expect(leo.of('ringEnd')).toHaveLength(1));
    await later();
    expect(leo.of('ringEnd')).toHaveLength(1);
    delete calls.answers.accept;
    const talk = await answer(leo);
    await eventually(() => expect(calls.legs).toHaveLength(1));
    calls.legs[0].send({ type: 'answered' });
    await talk.call(({ state }) => state === 'active');
    calls.calls.splice(0);
    calls.legs[0].end({ by: 'peer' });
    await talk.call(({ state }) => state === 'ended');

    ring('CALL2');
    const cut = await answer(ana);
    await eventually(() => expect(calls.legs).toHaveLength(2));
    calls.calls.splice(0);
    cut.ask({ type: 'hangup' });
    await cut.call(({ state }) => state === 'ended');

    ring('CALL3');
    const picked = await answer(ana);
    await eventually(() => expect(calls.legs).toHaveLength(3));
    calls.calls.splice(0);
    calls.legs[2].end({ by: 'elsewhere' });
    await picked.call(({ state, reason }) => state === 'ended' && reason === 'elsewhere');
    await later();
    expect(leo.of('ringEnd').map(({ reason }) => reason)).toEqual(['taken', 'taken', 'taken', 'taken']);
  }, 30_000);

  it('is declined for everybody from any page, and only what rings can be', async () => {
    await start();
    await ana.open();
    ring('CALL1');
    const { rings: found } = await ana.event('phone', ({ rings }) => rings.length);
    const leo = await (await enter('leo')).open();
    expect(await leo.get('phone/decline', { body: { id: 'another' } })).toMatchObject({ status: 404, error: 'noRing' });
    expect(calls.asked('reject')).toHaveLength(0);
    // Twice, as with two fast clicks: the phone is asked once.
    expect((await leo.get('phone/decline', { body: { id: found[0].id } })).status).toBe(202);
    expect((await leo.get('phone/decline', { body: { id: found[0].id } })).status).toBe(202);
    for (const person of [ana, leo]) expect(await person.event('ringEnd')).toMatchObject({ reason: 'declined' });
    expect(calls.asked('reject')).toHaveLength(1);
    expect(panel.logs.filter((one) => one.endsWith(' leo declined a call'))).toHaveLength(1);
  });

  it('without pages nobody listens, and to load the page again does not cut it', async () => {
    await start();
    await ana.open();
    await ana.event('phone', isReady);
    ana.leave();
    ana = await (await enter('ana')).open();
    expect(ana.of('phone')[0].line).toBe('ready');
    // For longer than it waits for somebody to come back.
    await new Promise((resolve) => setTimeout(resolve, 5_500));
    expect(ana.of('phone').every(isReady)).toBe(true);
    ana.leave();
    await eventually(async () => {
      const before = calls.asked('status').length;
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      expect(calls.asked('status')).toHaveLength(before);
    }, 15_000);
  }, 25_000);

  it('goes on when the phone starts again, and meanwhile the pages know that it is not there', async () => {
    await start();
    await ana.open();
    ring('CALL1');
    await ana.event('phone', ({ rings }) => rings.length);
    const { port } = new URL(phone.url);
    await phone.stop();
    await ana.event('phone', ({ line, rings }) => line === 'lost' && !rings.length);
    const told = ana.events.length;
    await startLine({ PORT: port });
    await eventually(() => expect(ana.events.slice(told).filter(({ data }) => isReady(data))).not.toEqual([]), 20_000);
    await speak();
  }, 40_000);

  it('a password that the phone does not take is tried once, and the pages are told', async () => {
    await start({ PHONE_PASSWORD: 'another-password-that-is-wrong' });
    await ana.open();
    await ana.event('phone', ({ line }) => line === 'noEntry');
    await expect(new Line(ana).opened).rejects.toThrow('503');
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    expect(phone.logs.filter((one) => one.includes('login refused'))).toHaveLength(1);
  });
});

describe('a call from the web panel', () => {
  it('goes with the limits and the voice of the phone, in both directions', async () => {
    await start();
    const { own, leg } = await speak();
    expect(calls.asked('place')).toEqual([{ route: 'place', key: line.KEY, body: { number: NUMBER, bridge: true } }]);
    own.socket.send(voice(7));
    leg.socket.send(voice(9));
    await eventually(() => {
      expect(leg.audio[0]).toEqual(voice(7));
      expect(own.audio[0]).toEqual(voice(9));
    });
    own.ask({ type: 'hangup' });
    expect(await own.call(({ state }) => state === 'ended')).toMatchObject({ reason: 'you' });
    await eventually(() => expect(leg.asked).toContain('hangup'));
    expect(panel.logs.join('\n')).toContain('ana calls');
    expect(panel.logs.join('\n')).not.toContain(NUMBER);
  });

  it('is answered by one person, and the rest are told', async () => {
    await start();
    const leo = await (await enter('leo')).open();
    await ana.open();
    ring('CALL1');
    const { rings: found } = await ana.event('phone', ({ rings }) => rings.length);
    const own = await new Line(ana).opened;
    own.ask({ type: 'answer', own: 1, id: found[0].id });
    expect(await leo.event('ringEnd')).toMatchObject({ reason: 'taken' });
    await eventually(() => expect(own.messages).toContainEqual(expect.objectContaining({ reason: 'yours' })));
    // The phone says whose it is first, and then asks YapYeti.
    await eventually(() => expect(calls.asked('accept')).toHaveLength(1));

    const late = await new Line(leo).opened;
    late.ask({ type: 'answer', own: 1, id: found[0].id });
    await eventually(() => expect(late.messages).toContainEqual(expect.objectContaining({ reason: 'taken' })));
    expect(calls.asked('accept')).toHaveLength(1);
  });

  it('only opens for the page of the panel, with its session, and as a browser asks for it', async () => {
    await start();
    await expect(new Line(ana, { origin: 'https://other.example.test' }).opened).rejects.toThrow('403');
    await expect(new Line(ana, { origin: line.ORIGIN }).opened).rejects.toThrow('403');
    await expect(new Line(new Person(panel)).opened).rejects.toThrow('401');
    await expect(new Line(ana, { path: '/api/events' }).opened).rejects.toThrow('404');
    const { port } = new URL(panel.url);
    const headers = { cookie: ana.cookie, origin: ORIGIN, connection: 'Upgrade', upgrade: 'websocket' };
    const ask = (more: object) =>
      new Promise((resolve) => {
        const asked = http.request({ port, path: '/api/phone/line', headers: { ...headers, ...more } });
        asked.on('response', ({ statusCode }) => resolve(statusCode)).on('error', () => resolve('cut'));
        asked.end();
      });
    expect(await ask({ 'sec-websocket-version': '13' })).toBe(400);
    expect(await ask({ 'sec-websocket-version': '13', 'sec-websocket-key': 'a\tb' })).toBe(400);
    expect(await ask({ 'transfer-encoding': 'chunked' })).toBe('cut');
    expect(phone.logs.join('\n')).not.toContain('login');
  });

  it('nothing of the phone reaches the browser: not its cookie, its password nor its address', async () => {
    await start();
    await ana.open();
    await ana.event('phone', isReady);
    const { own } = await speak();
    expect(Object.keys(own.headers).sort()).toEqual(['connection', 'sec-websocket-accept', 'upgrade']);
    await ana.get('about');
    await ana.get('phone/decline', { body: { id: 'x' } });
    const all = [ana.said, JSON.stringify(own.messages), JSON.stringify(own.headers), ...panel.logs].join('\n');
    for (const secret of [PHONE_PASSWORD, '__Host-phone', new URL(phone.url).host, KEY, line.KEY, line.TOKEN, PASSWORD])
      expect(all).not.toContain(secret);
    // And nothing of the panel reaches the phone.
    expect(phone.logs.join('\n')).not.toContain('ana');
  });

  it('nothing of the browser reaches the phone: it comes in as the panel', async () => {
    const asked: http.IncomingHttpHeaders[] = [];
    const other = http.createServer((_, res) => res.writeHead(200, { 'set-cookie': 'phone=the-panel; Path=/' }).end());
    other.on('upgrade', ({ headers }, tcp) => asked.push(headers) && tcp.destroy());
    await new Promise<void>((resolve) => other.listen(0, '127.0.0.1', resolve));
    const { port } = other.address() as AddressInfo;
    try {
      await start({ PHONE_SERVICE_URL: `http://127.0.0.1:${port}` });
      await expect(new Line(ana).opened).rejects.toThrow('503');
      expect(asked).toHaveLength(1);
      const { 'sec-websocket-key': key, ...rest } = asked[0];
      expect(key).toMatch(/==$/);
      expect(rest).toEqual({
        host: `127.0.0.1:${port}`,
        connection: 'Upgrade',
        upgrade: 'websocket',
        'sec-websocket-version': '13',
        origin: line.ORIGIN,
        cookie: 'phone=the-panel',
      });
    } finally {
      other.close();
    }
  });

  it('ends when the person signs out, or somebody else signs in with that browser', async () => {
    await start();
    const first = await speak();
    await ana.get('logout', { body: {} });
    await eventually(() => expect(first.own.closed).toBe(true));
    await eventually(() => expect(first.leg.asked).toContain('hangup'));

    await ana.signIn('ana');
    const second = await speak();
    await ana.signIn('leo');
    await eventually(() => expect(second.own.closed).toBe(true));
    await eventually(() => expect(second.leg.asked).toContain('hangup'));
  });

  it('lasts more than the session, which waits for it and ends after it', async () => {
    await start({ SESSION_HOURS: '0.001' }); // 3.6 seconds
    await ana.open();
    const { own, leg } = await speak();
    await new Promise((resolve) => setTimeout(resolve, 5_000));
    expect(own.closed).toBe(false);
    expect((await ana.get('chats')).status).toBe(200);
    expect(ana.of('signedOut')).toEqual([]);
    leg.end({ by: 'peer' });
    await own.call(({ state }) => state === 'ended');
    own.socket.close();
    await ana.event('signedOut');
    expect((await ana.get('chats')).status).toBe(401);
  }, 20_000);

  it('does not hold the session without a call, nor opens another one after its time', async () => {
    await start({ SESSION_HOURS: '0.001' }); // 3.6 seconds
    await ana.open();
    const { own } = await speak();
    const idle = await new Line(ana).opened;
    await new Promise((resolve) => setTimeout(resolve, 4_000));
    expect((await ana.get('chats')).status).toBe(200);
    await expect(new Line(ana).opened).rejects.toThrow('401');
    own.ask({ type: 'hangup' });
    await own.call(({ state }) => state === 'ended');
    expect(idle.closed).toBe(false);
    expect((await ana.get('chats')).status).toBe(401);
  }, 20_000);

  it('gives the line back if it has no call, and keeps it for who speaks', async () => {
    await start();
    const { own } = await speak();
    const idle = await new Line(ana).opened;
    await eventually(() => expect(idle.closed).toBe(true), 8_000);
    expect(own.closed).toBe(false);
  }, 20_000);

  it('one person cannot use up what the phone lets the whole team ask', async () => {
    await start();
    const leo = await (await enter('leo')).open();
    await leo.event('phone', isReady);
    const told = leo.of('phone').length;
    const own = await new Line(ana).opened;
    for (let at = 0; at < 200; at++) own.ask({ type: 'hangup' });
    await eventually(() => expect(own.closed).toBe(true));
    for (let at = 1; at < 10; at++) (await new Line(ana).opened).socket.terminate();
    await expect(new Line(ana).opened).rejects.toThrow('429');
    await speak(leo);
    expect(phone.logs.join('\n')).not.toMatch(/sends too much/);
    // Not even for a moment without who tells who calls.
    expect(leo.of('phone').slice(told).every(isReady)).toBe(true);
  });

  it('ends when the other side goes, whichever it is', async () => {
    await start();
    const first = await speak();
    first.own.socket.terminate();
    await eventually(() => expect(first.leg.asked).toContain('hangup'));
    const second = await speak();
    phone.child.kill('SIGKILL');
    await eventually(() => expect(second.own.closed).toBe(true));
    await expect(new Line(ana).opened).rejects.toThrow('503');
  });

  it('three at once are all that a person can open, and the others still have theirs', async () => {
    await start();
    const leo = await enter('leo');
    for (let at = 0; at < 3; at++) await new Line(ana).opened;
    await expect(new Line(ana).opened).rejects.toThrow('503');
    await new Line(leo).opened;
    lines[0].socket.close();
    await eventually(async () => void (await new Line(ana).opened));
  });

  it('eight at once are all that the team can open: the phone keeps a place for who listens', async () => {
    await start({ PANEL_USERS: await usersOf(['ana', 'leo', 'bea']) });
    const team = [ana, await enter('leo'), await enter('bea')];
    // At the same time: one without a call closes by itself in a few seconds.
    await Promise.all(Array.from({ length: 8 }, (_, at) => new Line(team[at % 3]).opened));
    // Bea only has two.
    await expect(new Line(team[2]).opened).rejects.toThrow('503');
    await ana.open();
    await ana.event('phone', isReady);
  });

  it('does not keep the panel from stopping at once', async () => {
    await start();
    const { leg } = await speak();
    const from = Date.now();
    await panel.stop();
    expect(Date.now() - from).toBeLessThan(2_000);
    await eventually(() => expect(leg.asked).toContain('hangup'));
  });
});

describe('the web panel without the phone inside', () => {
  const PHONE_PAGE_URL = 'https://phone.example.test/';
  const headersOf = async () => (await fetch(panel.url)).headers;

  it('is as before: a link, no microphone and no line', async () => {
    panel = await startPanel({ YAPYETI_URL: api.url, PHONE_PAGE_URL });
    ana = await (await enter('ana')).open();
    expect(ana.of('phone')).toEqual([]);
    expect((await ana.get('about')).links.phone).toBe(PHONE_PAGE_URL);
    expect((await ana.get('phone/decline', { body: { id: 'x' } })).status).toBe(404);
    await expect(new Line(ana).opened).rejects.toThrow('404');
    const headers = await headersOf();
    expect(headers.get('permissions-policy')).toContain('microphone=()');
    expect(headers.get('content-security-policy')).toContain("connect-src 'self';");
  });

  it('with it, the page can use the microphone and its line, and there is no link', async () => {
    await start();
    expect((await ana.get('about')).links.phone).toBeNull();
    const headers = await headersOf();
    expect(headers.get('permissions-policy')).toContain('microphone=(self)');
    expect(headers.get('content-security-policy')).toContain("connect-src 'self' wss://panel.example.test;");
  });

  it('does not start with only a part of it, and says what is missing without any value', async () => {
    const all = settings('http://127.0.0.1:1');
    const failure = (env: object) => startPanel({ ...all, ...env }).then(String, ({ message }: Error) => message);
    for (const name of ['PHONE_SERVICE_URL', 'PHONE_USER', 'PHONE_PASSWORD', 'PHONE_PAGE_URL']) {
      const said = await failure({ [name]: '' });
      expect(said).toContain(`For the phone inside the panel, set also ${name}`);
      expect(said).not.toContain(PHONE_PASSWORD);
    }
    expect(await failure({ PHONE_PASSWORD: 'too-short' })).toContain('PHONE_PASSWORD must have at least 16');
    expect(await failure({ PHONE_SERVICE_URL: 'http://phone.example.test' })).toContain(
      'PHONE_SERVICE_URL must be https',
    );
  });
});
