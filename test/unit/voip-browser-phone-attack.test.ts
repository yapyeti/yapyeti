import net from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Leg, NUMBER, ORIGIN, Page, Phone, signIn, startPhone, startYapYeti, usersOf } from '../fixtures/browser-phone';
import { memoryMbOf } from '../support/memory-of.mjs';

/** Node takes this much for itself in a container of 384 MB, as the one of docker-compose.yaml. */
const HEAP_MB = 192;
const CONTAINER_MB = 384;

const eventually = <T>(test: () => T, timeout = 5_000) => vi.waitFor(test, { timeout, interval: 10 });
const pcm = (value: number) => Buffer.alloc(1_280, value);

let api: Awaited<ReturnType<typeof startYapYeti>>;
let phone: Phone;
let cookie: string;
let talking: NodeJS.Timeout;
const pages: Page[] = [];
const wires: net.Socket[] = [];
const attacks: (() => Promise<unknown>)[] = [];

/**
 * Does it again and again, until what it gives back is called. It also ends with its test when that fails: if not, it
 * would go on against the phone of the next ones.
 */
function withoutEnd(attack: () => Promise<unknown>, atOnce = 1) {
  let isOver = false;
  const goOn = async () => {
    while (!isOver) await attack();
  };
  const all = Array.from({ length: atOnce }, goOn);
  const ended = Promise.allSettled(all);
  const stop = async () => {
    isOver = true;
    await ended;
    await Promise.all(all);
  };
  attacks.push(stop);
  return stop;
}

async function openPage(own = cookie) {
  const page = new Page(phone, own);
  pages.push(page);
  await page.opened;
  await eventually(() => expect(page.last('line')).toEqual({ type: 'line', state: 'ready' }));
  return page;
}
async function start(env = {}) {
  const NODE_OPTIONS = `--max-old-space-size=${HEAP_MB}`;
  phone = await startPhone({ YAPYETI_URL: api.url, NODE_OPTIONS, ...env });
  api.phone = phone;
  cookie = await signIn(phone);
}
beforeEach(async () => {
  api = await startYapYeti();
});
afterEach(async () => {
  clearInterval(talking);
  await Promise.allSettled(attacks.splice(0).map((stop) => stop()));
  pages.splice(0).forEach(({ socket }) => socket.terminate());
  wires.splice(0).forEach((wire) => wire.destroy());
  await phone?.stop();
  api.stop();
});

/** As the service says it: with much left to send, the other end can take a while to notice. */
const cuts = () => phone.logs.filter((line) => line.includes('it sends too much')).length;
const pause = (page: Page) => (page.socket as unknown as { _socket: net.Socket })._socket.pause();
const memoryMb = () => memoryMbOf(phone.child.pid);
type Door = 'page' | 'connector';
const connect = async (door: Door = 'page') => {
  const wire = net.connect(Number(new URL(door === 'page' ? phone.url : phone.connector).port), '127.0.0.1');
  wire.on('error', () => undefined);
  wires.push(wire);
  await new Promise((resolve) => wire.once('connect', resolve).once('close', resolve));
  return wire;
};

/** A call that goes on, with sound of both sides. */
async function callOf(page: Page) {
  const before = api.legs.length;
  page.ask({ type: 'dial', number: NUMBER });
  await eventually(() => expect(api.legs).toHaveLength(before + 1));
  const leg = api.legs.at(-1);
  leg.send({ type: 'answered' });
  await eventually(() => expect(page.last('call').state).toBe('active'));
  return leg;
}
async function talk() {
  const page = await openPage(await signIn(phone, 'leo'));
  const leg = await callOf(page);
  talking = setInterval(() => {
    page.socket.send(pcm(1));
    leg.socket.send(pcm(2));
  }, 40);
  return { page, leg };
}
/** Not only that nobody closed it: the voice still passes. */
async function isTalking({ page, leg }: { page: Page; leg: Leg }) {
  const [up, down] = [leg.audio.length, page.audio.length];
  await eventually(() => {
    expect(leg.audio.length).toBeGreaterThan(up + 5);
    expect(page.audio.length).toBeGreaterThan(down + 5);
  });
  expect([leg.closed, page.closed]).toEqual([false, undefined]);
}

/** Makes the service say how much it still kept for each connection that it cuts. */
const SAYS_UNREAD = `--import data:text/javascript,${encodeURIComponent(`
  import { Socket } from 'node:net';
  const { destroy } = Socket.prototype;
  Socket.prototype.destroy = function (...args) {
    if (this.writableLength) console.log('unread: ' + this.writableLength);
    return destroy.apply(this, args);
  };
`)}`;

const unread = () => Math.max(...phone.logs.map((line) => Number(/^unread: (\d+)$/.exec(line)?.[1] ?? 0)));

/**
 * From SIGUSR2 on, nothing that the service writes to who was already connected leaves: as if the network had no more
 * room. How much the network keeps for who does not read changes with each system: some hundreds of KB, or many MB.
 */
const FILLS_THE_NETWORK = `--import data:text/javascript,${encodeURIComponent(`
  import { Socket } from 'node:net';
  const [before, full] = [new Set(), new Set()];
  process.on('SIGUSR2', () => { before.forEach((one) => full.add(one)); console.log('the network is full'); });
  for (const name of ['_write', '_writev']) {
    const write = Socket.prototype[name];
    Socket.prototype[name] = function (...args) {
      if (this.server) before.add(this);
      if (!full.has(this)) return write.apply(this, args);
    };
  }
`)}`;

describe('the browser phone against who wants to end it', () => {
  it.each([
    ['long orders', 65_000],
    ['short orders', 200],
  ])(
    'goes on with a person who signs in without end, with pages that do not read: %s',
    async (_how, length) => {
      await start();
      const call = await talk();
      const message = JSON.stringify({ type: 'answer', id: 'x'.repeat(length) });
      const attack: Page[] = [];
      let most = 0;
      // Each session takes the place of the oldest one, and has as many orders as fit in the brake.
      const stop = withoutEnd(async () => {
        const own = await signIn(phone).catch(() => undefined);
        if (!own) await sleep(100);
        for (let i = 0; own && i < 2; i++) {
          const page = new Page(phone, own);
          attack.push(page);
          pages.push(page);
          const asking = () => {
            pause(page);
            for (let sent = 0; sent < 29; sent++) page.socket.send(message);
          };
          void page.opened.then(asking).catch(() => undefined);
        }
      }, 3);
      for (const end = Date.now() + 25_000; Date.now() < end; await sleep(200)) {
        for (const { socket } of attack) if (socket.readyState === 1) socket.pong();
        most = Math.max(most, memoryMb());
      }
      await stop();
      attack.forEach(({ socket }) => socket.terminate());
      await isTalking(call);
      expect(most).toBeLessThan(CONTAINER_MB);
    },
    70_000,
  );

  it('does not let a person open more pages by signing in again', async () => {
    await start();
    const cookies = [cookie, await signIn(phone), await signIn(phone)];
    const own = cookies.flatMap((one) => Array.from({ length: 6 }, () => new Page(phone, one)));
    pages.push(...own);
    const opened = await Promise.all(own.map(({ opened }) => opened.then(() => 1).catch(() => 0)));
    expect(opened.reduce((sum, one) => sum + one, 0)).toBe(10);
    await openPage(await signIn(phone, 'leo'));
    pages[0].socket.terminate();
    await sleep(300);
    await openPage(); // the place of the one that left
  });

  it('has a limit of pages among all the people', async () => {
    const names = ['ana', ...Array.from({ length: 20 }, (_, i) => `user${i}`)];
    await start({ PHONE_USERS: await usersOf(names) });
    const open = async (name: string) => {
      const own = await signIn(phone, name);
      const some = Array.from({ length: 10 }, () => new Page(phone, own));
      pages.push(...some);
      await Promise.all(some.map(({ opened }) => opened));
    };
    for (const name of names.slice(1)) await open(name);
    await expect(new Page(phone, cookie).opened).rejects.toThrow('503');
    pages[0].socket.terminate();
    await sleep(300);
    await openPage();
  }, 30_000);

  it('does not give back what is too long, nor takes a message that no page sends', async () => {
    await start();
    const page = await openPage();
    for (const type of ['answer', 'decline']) page.ask({ type, id: 'x'.repeat(201) });
    page.ask({ type: 'answer', id: 'short' });
    await eventually(() => expect(page.last('ringEnd')).toMatchObject({ id: 'short' }));
    expect(page.messages.filter(({ type }) => type === 'ringEnd')).toHaveLength(1);
    page.ask({ type: 'answer', id: 'x'.repeat(17_000) });
    await eventually(() => expect(page.closed).toBe(1009));
  });

  it('counts together what a person asks from all their sessions', async () => {
    await start();
    const own = [await openPage(), await openPage(await signIn(phone))];
    for (const page of own) for (let i = 0; i < 45; i++) page.ask({ type: 'decline', id: 'x' });
    await eventually(() => expect(cuts()).toBe(1));
  });

  it('does not keep the answers to the pings of who does not read them', async () => {
    await start({ NODE_OPTIONS: `${SAYS_UNREAD} ${FILLS_THE_NETWORK}` });
    const page = await openPage();
    phone.child.kill('SIGUSR2');
    await eventually(() => expect(phone.logs).toContain('the network is full'));
    for (let i = 0; i < 1_500; i++) page.socket.ping(Buffer.alloc(125));
    for (let i = 0; i < 1_500; i++) page.socket.send(pcm(1)); // too much: it is cut, and says what was left
    await eventually(() => expect(unread()).toBeGreaterThan(0));
    expect(unread()).toBeLessThan(3_000);
  });

  it('only shows the calls that have the form of a call', async () => {
    await start();
    const page = await openPage();
    const deep = JSON.parse('['.repeat(3_000) + ']'.repeat(3_000));
    const strange = { direction: 'incoming', status: 'ringing', peer: `${NUMBER}@s.whatsapp.net`, createdAt: '2026' };
    api.calls.push(null, { ...strange, callId: 'x'.repeat(129) }, { ...strange, callId: { a: 1 } });
    api.calls.push({ ...strange, callId: 'NODATE', createdAt: undefined }, { ...strange, callId: deep });
    api.ring('RING1');
    await eventually(() => expect(page.last('ring')).toBeDefined());
    await sleep(1_500); // another look at the API
    expect(page.messages.filter(({ type }) => type === 'ring').map(({ id }) => id.split(' ')[0])).toEqual(['RING1']);
  });

  it('answers the pings of a page', async () => {
    await start();
    const { socket } = await openPage();
    const answer = new Promise((resolve) => socket.once('pong', (data) => resolve(String(data))));
    socket.ping('hello');
    expect(await answer).toBe('hello');
  });

  it.each<[string, Door, string]>([
    ['', 'page', 'GET /session HTTP/1.1\r\nHost: a\r\n\r\n'],
    ['of a picture', 'page', 'GET /day-booth.webp HTTP/1.1\r\nHost: a\r\n\r\n'],
    ['without Host', 'page', 'GET / HTTP/1.1\r\n\r\n'],
    ['with an Expect', 'page', 'GET / HTTP/1.1\r\nHost: a\r\nExpect: x\r\n\r\n'],
    ['without Host', 'connector', 'GET / HTTP/1.1\r\n\r\n'],
    ['with an Expect', 'connector', 'GET / HTTP/1.1\r\nHost: a\r\nExpect: x\r\n\r\n'],
  ])(
    'goes on with many requests at once, without a password, from who does not read the answers: %s, to the %s',
    async (_how, door, request) => {
      await start();
      const call = await talk();
      const many = Buffer.from(request.repeat(Math.ceil(65_536 / request.length)));
      let most = 0;
      const stop = withoutEnd(async () => {
        const missing = 400 - wires.filter((wire) => !wire.destroyed).length;
        // All of them write at the same moment.
        const fresh = await Promise.all(Array.from({ length: missing }, () => connect(door)));
        for (const wire of fresh) {
          wire.pause();
          wire.write(many);
        }
        for (const wire of wires) if (!wire.destroyed && wire.writableLength < 1_000_000) wire.write(many);
        await sleep(50);
        most = Math.max(most, memoryMb());
      });
      await sleep(5_000);
      await isTalking(call);
      await stop();
      await isTalking(call);
      expect(most).toBeLessThan(CONTAINER_MB);
    },
    40_000,
  );

  it('goes on with many bodies in pieces of a byte that never end, without a password', async () => {
    await start();
    const call = await talk();
    const head = `POST /login HTTP/1.1\r\nHost: a\r\nOrigin: ${ORIGIN}\r\nTransfer-Encoding: chunked\r\n\r\n`;
    let most = 0;
    for (const end = Date.now() + 5_000; Date.now() < end; await sleep(100)) {
      const missing = 490 - wires.filter((wire) => !wire.destroyed).length;
      const fresh = await Promise.all(Array.from({ length: missing }, () => connect()));
      for (const wire of fresh) wire.write(head + '1\r\n \r\n'.repeat(4_000));
      most = Math.max(most, memoryMb());
    }
    await isTalking(call);
    expect(most).toBeLessThan(250);
  }, 40_000);

  describe.each<Door>(['page', 'connector'])('each connection to the %s', (door) => {
    const request = 'GET /health HTTP/1.1\r\nHost: a\r\n\r\n';
    const talkTo = async () => {
      const wire = await connect(door);
      const got = { text: '', isOver: false, write: (text: string) => wire.write(text) };
      wire.on('data', (data) => (got.text += data));
      wire.on('close', () => (got.isOver = true));
      return got;
    };
    const answers = (text: string) => text.split('HTTP/1.1 ').length - 1;

    it('has one request answered at a time, and is cut if it sends the next one before', async () => {
      await start();
      const [polite, all] = [await talkTo(), await talkTo()];
      for (let i = 1; i <= 3; i++) {
        polite.write(request);
        await eventually(() => expect(answers(polite.text)).toBe(i));
      }
      expect(polite.isOver).toBe(false);
      all.write(request.repeat(50));
      await eventually(() => expect(all.isOver).toBe(true));
      expect(answers(all.text)).toBeLessThan(3);
    });

    const inPieces = 'Transfer-Encoding: chunked\r\n\r\n';
    const upgrade = `GET /line HTTP/1.1\r\nHost: a\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n${inPieces}`;
    it.each([
      ['without Host', 'GET /health HTTP/1.1\r\n\r\n', 0],
      ['with an Expect', 'GET /health HTTP/1.1\r\nHost: a\r\nExpect: x\r\n\r\n', 0],
      ['that waits for a 100', 'GET /health HTTP/1.1\r\nHost: a\r\nExpect: 100-continue\r\n\r\n', 0],
      ['with a body in pieces', 'POST /login HTTP/1.1\r\nHost: a\r\nTransfer-Encoding: chunked\r\n\r\n1\r\n{\r\n', 0],
      ['with a body that is not expected', 'GET /health HTTP/1.1\r\nHost: a\r\nContent-Length: 5\r\n\r\nhello', 0],
      ['with a long body', `POST /login HTTP/1.1\r\nHost: a\r\nContent-Length: 65000\r\n\r\n${'x'.repeat(65_000)}`, 0],
      ['for a WebSocket with a body in pieces', `${upgrade}1\r\n{\r\n`, 0],
      ['for a WebSocket with a body', upgrade.replace(inPieces, 'Content-Length: 5\r\n\r\nhello'), 0],
      ['for a WebSocket that is not a GET', upgrade.replace('GET', 'POST').replace(inPieces, '\r\n'), 0],
      ['that is not HTTP', 'nothing\r\n\r\n', 1],
      ['with endless headers', `GET /health HTTP/1.1\r\nHost: a\r\nX: ${'x'.repeat(20_000)}\r\n\r\n`, 1],
      ['to be a proxy', 'CONNECT a:1 HTTP/1.1\r\nHost: a\r\n\r\n', 0],
      ['for another protocol', 'GET / HTTP/1.1\r\nHost: a\r\nConnection: Upgrade\r\nUpgrade: h2c\r\n\r\n', 1],
    ])('is cut after a request %s, with one answer at most', async (_what, wrong, most) => {
      await start();
      const wire = await talkTo();
      wire.write(wrong.repeat(20));
      await eventually(() => expect(wire.isOver).toBe(true));
      // Who is cut while still sending can lose the answer on the way: TCP drops it.
      expect(answers(wire.text)).toBeLessThanOrEqual(most);
    });
  });

  it('lets others in while a person signs in without end', async () => {
    await start();
    let isOver = false;
    const signingIn = async () => {
      while (!isOver) await signIn(phone).catch(() => undefined);
    };
    const attack = Promise.all(Array.from({ length: 30 }, signingIn));
    await sleep(500);
    // At the first try, every time.
    const others: string[] = [];
    for (let i = 0; i < 5; i++) others.push(await signIn(phone, 'leo').catch((error: Error) => error.message));
    isOver = true;
    await attack;
    for (const other of others) expect(other).toContain('phone=');
  }, 30_000);

  it('places no more calls for a person who signs in many times', async () => {
    await start();
    const own: Page[] = [];
    for (let i = 0; i < 8; i++) own.push(await openPage(i ? await signIn(phone) : cookie));
    for (let round = 0; round < 6; round++)
      for (const page of own) {
        page.ask({ type: 'dial', own: round, number: NUMBER });
        await sleep(5);
        page.ask({ type: 'hangup' });
      }
    await sleep(1_000);
    expect(api.asked('place').length).toBeGreaterThanOrEqual(10);
    expect(api.asked('place').length).toBeLessThanOrEqual(12);
    // Another person still can.
    await callOf(await openPage(await signIn(phone, 'leo')));
  });

  it('says that there were too many calls, and does not cut the page', async () => {
    await start({ CALLS_PER_MINUTE: '1' });
    const page = await openPage();
    (await callOf(page)).end({ by: 'peer' });
    await eventually(() => expect(page.last('call').state).toBe('ended'));
    page.ask({ type: 'dial', own: 2, number: NUMBER });
    await eventually(() => expect(page.last('call')).toMatchObject({ own: 2, state: 'ended', reason: 'tooManyCalls' }));
    expect(page.closed).toBeUndefined();
    expect(api.asked('place')).toHaveLength(1);
  });

  it.each(['by', 'reason'])(
    'is not ended by a connector that says how a call ended with anything in "%s"',
    async (field) => {
      await start();
      const [other, page] = [await talk(), await openPage()];
      const leg = await callOf(page);
      const deep = '['.repeat(30_000) + ']'.repeat(30_000);
      leg.socket.send(`{"v":1,"type":"ended","${field}":${deep}}`);
      await eventually(() => expect(page.last('call').state).toBe('ended'));
      await isTalking(other);
    },
  );

  it('cuts whoever sends a message byte by byte', async () => {
    await start();
    const page = await openPage();
    const wire = (page.socket as unknown as { _socket: net.Socket })._socket;
    wire.setNoDelay(true);
    wire.write(Buffer.from([0x82, 0xfe, 0x3a, 0x98, 0, 0, 0, 0])); // the start of one of 15,000 bytes
    for (let i = 0; i < 10_000 && page.closed === undefined; i++) {
      wire.write(Buffer.alloc(1));
      await sleep(1);
    }
    expect(page.closed).toBe(1008);
  }, 20_000);

  it('does not keep for long who signed out and does not close', async () => {
    await start();
    const page = await openPage();
    pause(page);
    await fetch(`${phone.url}/logout`, { method: 'POST', headers: { origin: ORIGIN, cookie } });
    cookie = await signIn(phone);
    const others = Array.from({ length: 9 }, () => openPage());
    await Promise.all(others);
    await vi.waitFor(async () => void (await openPage()), { timeout: 4_000, interval: 200 });
  });

  it('is not ended by a call with a name that cannot be written back', async () => {
    await start();
    const page = await openPage();
    const deep = '['.repeat(7_000) + ']'.repeat(7_000);
    page.socket.send(`{"type":"dial","number":"${NUMBER}","own":${deep}}`);
    api.ring('RING1');
    await eventually(() => expect(page.last('ring')).toBeDefined());
    page.socket.send(`{"type":"answer","id":${JSON.stringify(page.last('ring').id)},"own":${deep}}`);
    page.ask({ type: 'dial', own: { a: 1 }, number: NUMBER });
    await sleep(300);
    expect([...api.asked('place'), ...api.asked('accept')]).toHaveLength(0);
    await callOf(page);
  });

  it('cuts whoever asks without end, and the calls of others go on', async () => {
    await start();
    const [call, page] = [await talk(), await openPage()];
    pause(page);
    for (let i = 0; i < 3_000; i++) page.ask({ type: 'answer', id: 'x' });
    await eventually(() => expect(phone.logs.join()).toMatch(/a page was cut: it sends too much/));
    await isTalking(call);
  });

  it('cuts whoever does not read, however much there is to tell', async () => {
    await start({ NODE_OPTIONS: `${SAYS_UNREAD} ${FILLS_THE_NETWORK}` });
    await openPage();
    phone.child.kill('SIGUSR2');
    await eventually(() => expect(phone.logs).toContain('the network is full'));
    const reads = await openPage();
    const rings = () => reads.messages.filter(({ type }) => type === 'ring').length;
    const isCut = () => phone.logs.some((line) => line.includes('a page was cut: it does not read'));
    // Each round is less than what a page can have unread, and the next one waits until this one is read.
    for (let round = 1; round <= 8 && !isCut(); round++) {
      for (let i = 0; i < 500; i++) api.ring(`RING${round}-${i}`.padEnd(100, 'x'));
      await eventually(() => expect(rings()).toBe(round * 500));
    }
    expect(isCut()).toBe(true);
    await eventually(() => expect(unread()).toBeGreaterThan(0));
    expect(unread()).toBeLessThan(200_000);
    expect(reads.closed).toBeUndefined();
  }, 20_000);

  it('cuts whoever calls and hangs up without end, also with several pages', async () => {
    await start();
    const own = [await openPage(), await openPage(), await openPage()];
    for (let i = 0; i < 500; i++)
      for (const page of own) {
        page.ask({ type: 'dial', own: i, number: NUMBER });
        page.ask({ type: 'hangup' });
      }
    await eventually(() => expect(cuts()).toBe(3));
    expect(api.asked('place').length).toBeLessThan(50);
  });

  it('cuts whoever sends pings or sound without end, but not the voice that waited for the network', async () => {
    await start();
    const [pings, sound, late] = [
      await openPage(),
      await openPage(await signIn(phone, 'leo')),
      await openPage(await signIn(phone, 'leo')),
    ];
    for (let i = 0; i < 4_000; i++) pings.socket.ping();
    for (let i = 0; i < 4_000; i++) sound.socket.send(pcm(1));
    for (let i = 0; i < 500; i++) late.socket.send(pcm(1)); // ten seconds
    await eventually(() => expect(cuts()).toBe(2));
    expect(late.closed).toBeUndefined();
  });

  it('cuts whoever sends a message in endless pieces, or pongs that nobody asked for', async () => {
    await start();
    const [pieces, pongs] = [await openPage(), await openPage()];
    const before = memoryMb();
    for (let i = 0; i < 400; i++) {
      pieces.socket.send('x', { fin: false });
      for (let j = 0; j < 100 && i < 15; j++) pieces.socket.pong(Buffer.alloc(125));
    }
    for (let i = 0; i < 4_000; i++) pongs.socket.pong();
    await eventually(() => expect([pieces.closed, cuts()]).toEqual([1008, 1]));
    expect(memoryMb() - before).toBeLessThan(100);
  });

  it('nobody touches the call of another user', async () => {
    await start();
    const [ana, leo] = [await openPage(), await openPage(await signIn(phone, 'leo'))];
    const leg = await callOf(ana);
    for (const type of ['hangup', 'decline', 'answer']) leo.ask({ type, id: 'PLACED1', callId: 'PLACED1', own: 1 });
    leo.socket.send(pcm(9));
    await sleep(300);
    expect(leg.closed).toBe(false);
    expect(leg.audio).toHaveLength(0);
    expect(ana.last('call').state).not.toBe('ended');
    expect(api.requests.filter(({ route }) => ['hangup', 'reject', 'accept'].includes(route))).toHaveLength(0);
  });
});
