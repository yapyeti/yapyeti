import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { NUMBER, openLeg, Page, Phone, signIn, startPhone, startYapYeti, TOKEN } from '../fixtures/browser-phone';

const eventually = <T>(test: () => T, timeout = 5_000) => vi.waitFor(test, { timeout, interval: 10 });
const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => 'no failure',
    (error: Error) => error.message,
  );

let api: Awaited<ReturnType<typeof startYapYeti>>;
let phone: Phone;
let cookie: string;
const pages: Page[] = [];

async function start(env = {}) {
  phone = await startPhone({ YAPYETI_URL: api.url, ...env });
  api.phone = phone;
}
async function openPage(own = cookie) {
  const page = new Page(phone, own);
  pages.push(page);
  await page.opened;
  await eventually(() => expect(page.last('line')).toEqual({ type: 'line', state: 'ready' }));
  return page;
}
beforeEach(async () => {
  api = await startYapYeti();
});
afterEach(async () => {
  pages.splice(0).forEach(({ socket }) => socket.terminate());
  await phone?.stop();
  api.stop();
});

describe('the calls of the browser phone', () => {
  beforeEach(async () => {
    await start({ RING_SECONDS: '1', PING_INTERVAL_MS: '500' });
    cookie = await signIn(phone);
  });
  const pcm = (value: number) => Buffer.alloc(1_280, value);

  async function dialled(page: Page) {
    const before = api.legs.length;
    page.ask({ type: 'dial', number: NUMBER });
    await eventually(() => expect(api.legs).toHaveLength(before + 1));
    return api.legs.at(-1);
  }
  async function active(page: Page) {
    const leg = await dialled(page);
    leg.send({ type: 'answered', callId: 'X' });
    await eventually(() => expect(page.last('call').state).toBe('active'));
    return leg;
  }

  it('passes the voice both ways, and nothing of what is said while it rings', async () => {
    const page = await openPage();
    const leg = await dialled(page);
    page.socket.send(pcm(1));
    await sleep(100);
    leg.send({ type: 'answered', callId: 'X' });
    await eventually(() => expect(page.last('call')).toMatchObject({ state: 'active', number: NUMBER, name: 'Ana' }));
    page.socket.send(pcm(2));
    leg.socket.send(pcm(3));
    await eventually(() => expect([leg.audio.length, page.audio.length]).toEqual([1, 1]));
    expect(leg.audio[0].equals(pcm(2))).toBe(true);
    expect(page.audio[0].equals(pcm(3))).toBe(true);
    expect(api.asked('place').map(({ body }) => body)).toEqual([{ number: NUMBER, bridge: true }]);
  });

  it('refuses the calls that nobody here asked for, and whoever has no token', async () => {
    await openPage();
    expect(await failure(openLeg(phone, 's1', 'incoming'))).toBe('503');
    expect(await failure(openLeg(phone, 's1', 'incoming', 'another-token'))).toBe('401');
    // The connector is not in the server of the page, which is the one that is open to the internet.
    const there = `${phone.url.replace('http', 'ws')}/call`;
    expect(await failure(openLeg(phone, 's1', 'incoming', TOKEN, there))).toBe('404');
  });

  it('does not dial what is not a number', async () => {
    const page = await openPage();
    for (const number of [
      '',
      '123',
      '+15550100000',
      '15550100000@g.us',
      15550100000,
      null,
      ['15550100000'],
      '0'.repeat(12),
    ])
      page.ask({ type: 'dial', number });
    page.socket.send('not json');
    page.socket.send('null');
    await dialled(page);
    expect(api.asked('place')).toHaveLength(1);
  });

  it('rings without answering, for as long as it takes, and only answers when somebody says so', async () => {
    const page = await openPage();
    api.ring('RING1');
    await eventually(() => expect(page.last('ring')).toMatchObject({ number: NUMBER }));
    await sleep(1_500);
    expect(api.asked('accept')).toEqual([]);
    expect(page.last('ringEnd')).toBeUndefined();
    page.ask({ type: 'answer', id: page.last('ring').id });
    await eventually(() =>
      expect(api.asked('accept').map(({ body }) => body)).toEqual([{ callId: 'RING1', bridge: true }]),
    );
  });

  it('the first who answers has the call, and the others stop ringing', async () => {
    const [ana, leo] = [await openPage(), await openPage(await signIn(phone, 'leo'))];
    api.ring('RING1');
    await eventually(() => [ana, leo].forEach((page) => expect(page.last('ring')).toBeDefined()));
    const { id } = ana.last('ring');
    [ana, leo].forEach((page) => page.ask({ type: 'answer', id }));
    await eventually(() => [ana, leo].forEach((page) => expect(page.last('ringEnd')).toBeDefined()));
    await sleep(200);
    expect(api.asked('accept')).toHaveLength(1);
    expect([ana, leo].map((page) => page.last('ringEnd').reason).sort()).toEqual(['taken', 'yours']);
    expect([ana, leo].filter((page) => page.last('call'))).toHaveLength(1);
  });

  it('rings again for everybody if the answer fails and the call goes on', async () => {
    const [ana, leo] = [await openPage(), await openPage()];
    api.ring('RING1');
    await eventually(() => [ana, leo].forEach((page) => expect(page.last('ring')).toBeDefined()));
    api.answers.accept = { status: 429, body: { response: { message: 'maxConcurrentCalls: calls in progress: 1' } } };
    ana.ask({ type: 'answer', id: ana.last('ring').id });
    await eventually(() => expect(ana.last('call')).toMatchObject({ state: 'ended', reason: 'lineBusy' }));
    await eventually(() => [ana, leo].forEach((page) => expect(page.messages.at(-1).type).toBe('ring')));
  });

  it('declines for everybody, without picking up', async () => {
    const [ana, leo] = [await openPage(), await openPage()];
    api.ring('RING1');
    await eventually(() => expect(ana.last('ring')).toBeDefined());
    ana.ask({ type: 'decline', id: ana.last('ring').id });
    await eventually(() => [ana, leo].forEach((page) => expect(page.last('ringEnd')?.reason).toBe('declined')));
    await eventually(() => expect(api.asked('reject').map(({ body }) => body)).toEqual([{ callId: 'RING1' }]));
    expect(api.asked('accept')).toEqual([]);
  });

  it('a call of a group does not ring', async () => {
    const page = await openPage();
    api.ring('GROUP', '123456789@g.us');
    await sleep(1_500);
    expect(page.last('ring')).toBeUndefined();
  });

  it('hangs up when the page goes away, also if YapYeti was still placing the call', async () => {
    const page = await openPage();
    const leg = await active(page);
    page.socket.terminate();
    await eventually(() => expect(leg.asked).toEqual(['clear', 'hangup']));

    api.delayMs = 400;
    const other = await openPage();
    const late = await dialled(other);
    other.socket.terminate();
    await eventually(() => expect(late.asked).toEqual(['clear', 'hangup']));
  });

  it('hangs up when the page is there but nobody answers its pings', async () => {
    const page = await openPage();
    const leg = await active(page);
    (page.socket as any)._socket.pause();
    const from = Date.now();
    await eventually(() => expect(leg.asked).toEqual(['clear', 'hangup']), 8_000);
    expect(Date.now() - from).toBeLessThan(7_000);
  });

  it('hangs up when the page sends no sound, as a tab that is frozen', async () => {
    const page = await openPage();
    const leg = await active(page);
    const talking = setInterval(() => page.socket.send(pcm(1)), 100);
    await sleep(3_000);
    clearInterval(talking);
    expect(leg.asked).toEqual([]);
    await eventually(() => expect(page.last('call')).toMatchObject({ state: 'ended', reason: 'pageGone' }), 13_000);
    await eventually(() => expect(leg.asked).toEqual(['clear', 'hangup']));
  }, 25_000);

  it('hangs up an outgoing call that nobody answers', async () => {
    const page = await openPage();
    const leg = await dialled(page);
    await eventually(() => expect(leg.asked).toEqual(['clear', 'hangup']));
    expect(page.last('call')).toMatchObject({ state: 'ended', reason: 'noAnswer' });
  });

  it('asks the API to hang up if the connector is not enough, or if the call went to another one', async () => {
    const page = await openPage();
    (await active(page)).obeys = false;
    page.ask({ type: 'hangup' });
    await eventually(() => expect(api.asked('hangup').map(({ body }) => body)).toEqual([{ callId: 'PLACED1' }]));

    api.answers.place = { status: 201, body: { callId: 'ELSEWHERE', bridge: { sessionId: 'of-another' } } };
    page.ask({ type: 'dial', number: NUMBER });
    await eventually(() => expect(api.asked('hangup').at(-1).body).toEqual({ callId: 'ELSEWHERE' }));
    expect(page.last('call')).toMatchObject({ state: 'ended', reason: 'connector' });
  });

  it.each([
    ['offline', 'the instance is not ready yet', [{ nothingSent: true }]],
    ['connector', 'the connector does not answer', []],
  ])('says %s when %s', async (reason, _, marks) => {
    api.answers.place = { status: 503, body: { status: 503, response: { message: ['Repeat it', ...marks] } } };
    const page = await openPage();
    page.ask({ type: 'dial', number: NUMBER });
    await eventually(() => expect(page.last('call')).toMatchObject({ state: 'ended', reason }));
  });

  it('a call that YapYeti opened and then refused does not stay open', async () => {
    const page = await openPage();
    api.delayMs = 200;
    const leg = await dialled(page);
    api.stop();
    await eventually(() => expect(page.last('call')).toMatchObject({ state: 'ended', reason: 'unreachable' }));
    await eventually(() => expect(leg.closed).toBe(true));
  });

  it('the call ends in the page when YapYeti disappears without closing', async () => {
    const page = await openPage();
    const leg = await active(page);
    leg.socket.pause();
    await eventually(() => expect(page.last('call')).toMatchObject({ state: 'ended', reason: 'connection' }));
  });

  it('hangs up everything when the service stops', async () => {
    const leg = await active(await openPage());
    await phone.stop();
    expect(leg.asked).toEqual(['clear', 'hangup']);
  });

  it('hangs up with the API, trying again, when only the socket of a call is lost', async () => {
    const page = await openPage();
    const leg = await active(page);
    api.answers.hangup = { status: 500, body: {} };
    leg.socket.terminate();
    await eventually(() => expect(page.last('call')).toMatchObject({ state: 'ended', reason: 'connection' }));
    await eventually(() => expect(api.asked('hangup')).toHaveLength(1));
    delete api.answers.hangup;
    await eventually(() => expect(api.asked('hangup').map(({ body }) => body.callId)).toEqual(['PLACED1', 'PLACED1']));
    await sleep(300);
    // And not when YapYeti says that it is over.
    (await active(page)).end({ by: 'peer' });
    await eventually(() => expect(page.last('call').reason).toBe('peer'));
    await sleep(300);
    expect(api.asked('hangup')).toHaveLength(2);
  });

  it('nobody is called or answered for a page that left before YapYeti opened the socket', async () => {
    const [ana, leo] = [await openPage(), await openPage()];
    api.beforeMs = 300;
    ana.ask({ type: 'dial', number: NUMBER });
    await eventually(() => expect(api.asked('place')).toHaveLength(1));
    ana.ask({ type: 'hangup' });
    await sleep(500);
    expect(api.legs).toEqual([]);

    api.ring('RING1');
    await eventually(() => expect(leo.last('ring')).toBeDefined());
    leo.ask({ type: 'answer', id: leo.last('ring').id });
    await eventually(() => expect(api.asked('accept')).toHaveLength(1));
    leo.socket.terminate();
    await sleep(500);
    expect(api.legs).toEqual([]);
    // It still rings, for whoever is there.
    expect(ana.messages.at(-1)).toMatchObject({ type: 'ring', number: NUMBER });
  });

  it('hangs up at once if whoever asked leaves before YapYeti answers, not when it answers', async () => {
    const page = await openPage();
    api.delayMs = 3_000;
    const leg = await dialled(page);
    page.ask({ type: 'hangup' });
    await eventually(() => expect(leg.asked).toEqual(['clear', 'hangup']), 1_000);
  });

  it('asks to hang up only once, also if YapYeti answers later', async () => {
    const page = await openPage();
    api.delayMs = 500;
    const leg = await dialled(page);
    leg.obeys = false;
    page.ask({ type: 'hangup' });
    await sleep(1_200);
    expect(leg.asked).toEqual(['clear', 'hangup']);
  });

  it('a call that has ended does not take the place of the next one', async () => {
    const page = await openPage();
    api.delayMs = 1_000;
    (await dialled(page)).end({ by: 'peer' });
    page.ask({ type: 'hangup' });
    await dialled(page);
    expect(api.legs).toHaveLength(2);
  });

  it('does not wait for ever for the voice of a call that it answered', async () => {
    const page = await openPage();
    api.ring('RING1');
    await eventually(() => expect(page.last('ring')).toBeDefined());
    page.ask({ type: 'answer', id: page.last('ring').id });
    await eventually(() => expect(api.legs[0]?.asked).toEqual(['clear', 'hangup']), 18_000);
    expect(page.last('call')).toMatchObject({ state: 'ended', reason: 'connection' });
  }, 25_000);

  it('says of which call it speaks, and gives the name without what would disguise it', async () => {
    api.name = '\u202e00000105551+\u0000Ana';
    const page = await openPage();
    page.ask({ type: 'dial', own: 7, number: NUMBER });
    await eventually(() => expect(api.legs).toHaveLength(1));
    api.legs[0].send({ type: 'answered', callId: 'X' });
    await eventually(() =>
      expect(page.last('call')).toMatchObject({ own: 7, state: 'active', name: '00000105551+Ana' }),
    );
  });

  it('only says that a call was declined when it was', async () => {
    const page = await openPage();
    api.ring('RING1');
    await eventually(() => expect(page.last('ring')).toBeDefined());
    api.answers.reject = { status: 500, body: {} };
    page.ask({ type: 'decline', id: page.last('ring').id });
    await eventually(() => expect(phone.logs.join()).toContain('500 to a decline'));
    expect(page.last('ringEnd')).toBeUndefined();
    delete api.answers.reject;
    page.ask({ type: 'decline', id: page.last('ring').id });
    await eventually(() => expect(page.last('ringEnd')?.reason).toBe('declined'));
  });

  it('does not say that a call was missed when it only stopped knowing of it', async () => {
    const page = await openPage();
    api.ring('RING1');
    await eventually(() => expect(page.last('ring')).toBeDefined());
    api.answers.status = { status: 500, body: {} };
    await eventually(() => expect(page.last('ringEnd')?.reason).toBe('unknown'), 8_000);
  }, 12_000);

  it('is not ended by a name that is not a text', async () => {
    api.name = 5 as unknown as string;
    const page = await openPage();
    await active(page);
    expect(page.last('call')).not.toHaveProperty('name');
  });

  it('tells the page that it is still there', async () => {
    const page = await openPage();
    await eventually(() => expect(page.last('beat')).toBeDefined());
  });

  it.each([
    ['by the other person', { by: 'peer' }, true, 'peer'],
    ['because they decline', { by: 'peer', reason: 'declined' }, false, 'declined'],
    ['because it is too long', { by: 'local' }, true, 'yapyeti'],
    ['because WhatsApp disconnects', { by: 'connection' }, true, 'connection'],
  ])('says that it ended %s', async (_how, ended, isAnswered, reason) => {
    const page = await openPage();
    const leg = isAnswered ? await active(page) : await dialled(page);
    await sleep(100);
    leg.end(ended);
    await eventually(() => expect(page.last('call')).toMatchObject({ state: 'ended', reason }));
  });

  it('never writes the number, the name or what YapYeti says of them', async () => {
    const page = await openPage();
    await active(page);
    page.ask({ type: 'hangup' });
    api.answers.place = {
      status: 403,
      body: { response: { message: 'allowedDestinations: the number ending in 0000' } },
    };
    page.ask({ type: 'dial', number: NUMBER });
    await eventually(() => expect(phone.logs.join()).toContain('403 notAllowed'));
    expect(phone.logs.join('\n')).not.toMatch(/0000\b|Ana|ending/);
  });
});
