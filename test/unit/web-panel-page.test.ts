import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// What the page decides, without a browser: what it does with what a person wrote when an answer is lost, the session ends or
// another person signs in. How it looks and how it is used is in tools/web-panel/e2e.

const from = (name: string) => import(join(process.cwd(), 'tools/web-panel/page', name));
const PAINTERS = ['login', 'crown', 'notices', 'filters', 'rows', 'head', 'log', 'compose', 'empty', 'page'];

type Asked = { method: string; path: string; body: any };
type Answer = { status?: number; body?: unknown };

const ANA = { id: 'c1', name: 'Ana', number: '15550001001', isGroup: false, unread: 0, at: 1_000, last: null };
const BEA = { ...ANA, id: 'c2', name: 'Bea', number: '15550001002' };

let page: Awaited<ReturnType<typeof open>>;

/** A tab with the page, in front of a service that answers what each test says. */
async function open() {
  const asked: Asked[] = [];
  let onMessage = (_: { data: unknown }) => {};
  /** By method and path. What is not here fails as a network that is down. */
  const answers: Record<string, (asked: Asked) => Answer | Promise<Answer>> = {
    'GET about': () => ({ body: {} }),
    'GET chats': () => ({ body: { chats: [ANA], next: null } }),
    'GET sends': () => ({ body: { sends: [] } }),
  };
  const element = () => ({ offsetWidth: 0, focus() {}, append() {}, replaceChildren() {}, dataset: {} });

  vi.resetModules();
  vi.stubGlobal('localStorage', { getItem: () => 'en' });
  vi.stubGlobal('CSS', { escape: String });
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  vi.stubGlobal('history', { pushState() {}, replaceState() {} });
  vi.stubGlobal('addEventListener', () => {});
  vi.stubGlobal('document', { getElementById: element, querySelector: element, createElement: element });
  vi.stubGlobal(
    'BroadcastChannel',
    class {
      postMessage() {}
      addEventListener(_: string, listener: typeof onMessage) {
        onMessage = listener;
      }
    },
  );
  vi.stubGlobal(
    'EventSource',
    class {
      addEventListener() {}
      close() {}
    },
  );
  vi.stubGlobal('fetch', async (url: string, { method, body }: { method: string; body?: string }) => {
    const one = { method, path: url.replace('/api/', ''), body: body && JSON.parse(body) };
    asked.push(one);
    const answer = answers[`${method} ${one.path}`];
    if (!answer) throw new TypeError('Failed to fetch');
    const { status = 200, body: said = {} } = await answer(one);
    return new Response(JSON.stringify(said), { status });
  });

  const { register, state } = await from('store.js');
  register(Object.fromEntries(PAINTERS.map((name) => [name, () => {}])));
  const { signIn } = await from('session.js');
  const { apply, loadAll } = await from('load.js');
  const { send, sendAgain } = await from('sending.js');
  const { unsentChats, viewOfSend } = await from('changes.js');
  return {
    answers,
    state,
    apply,
    loadAll,
    send,
    sendAgain,
    unsentChats,
    viewOfSend,
    asked: (method: string, path: string) => asked.filter((one) => one.method === method && one.path === path),
    signIn(user: string) {
      answers['POST login'] = () => ({ body: { user, role: 'team' } });
      return signIn(user, 'a password');
    },
    /** What another tab of the same browser says. */
    hear: (data: unknown) => onMessage({ data }),
  };
}

const pass = (seconds: number) => vi.advanceTimersByTimeAsync(seconds * 1_000);
const taken = ({ body }: Asked, more = {}) => ({
  body: { id: body.id, chatId: 'c1', text: body.text, by: 'leo', at: Date.now(), state: 'sending', ...more },
});
const unsent = { id: 's1', chatId: 'c1', text: 'We open at ten', by: 'leo', at: 1_000, state: 'notSent' };
const SIGNED_OUT = { status: 401, body: { error: 'signedOut' } };
const REFUSED = { status: 409, body: { error: 'disconnected' } };

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  page = await open();
  await page.signIn('leo');
  await page.loadAll();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('what a person sends from the web panel', () => {
  it('is asked for again with the same id when the answer is lost', async () => {
    let isLost = true;
    page.answers['POST chats/c1/messages'] = (asked) => {
      if (!isLost) return taken(asked);
      isLost = false;
      throw new TypeError('Failed to fetch');
    };
    const sending = page.send('c1', 'We open at ten');
    await pass(2);
    await sending;
    const ids = page.asked('POST', 'chats/c1/messages').map(({ body }) => body.id);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(1);
  });

  it('does not go out with the name of the person who signed in while it waited for its turn', async () => {
    let answerFirst = (_: Answer) => {};
    page.answers['POST chats/c1/messages'] = () => new Promise((resolve) => (answerFirst = resolve));
    const both = [page.send('c1', 'The first'), page.send('c1', 'The second')];
    await pass(0);
    page.hear({ user: 'mia', role: 'team' });
    expect(page.state.session.user).toBe('mia');
    answerFirst(taken(page.asked('POST', 'chats/c1/messages')[0]));
    await pass(60);
    await Promise.all(both);
    expect(page.asked('POST', 'chats/c1/messages').map(({ body }) => body.text)).toEqual(['The first']);
    expect(page.state.sends.size).toBe(0);
  });

  it('waits for the one before, and does not go out if that one did not', async () => {
    let isLost = true;
    // The first answer is lost, and the second one says that meanwhile it could not go out.
    page.answers['POST chats/c1/messages'] = (asked) => {
      if (!isLost) return taken(asked, { state: 'notSent', error: 'disconnected' });
      isLost = false;
      throw new TypeError('Failed to fetch');
    };
    const both = [page.send('c1', 'The first'), page.send('c1', 'The second')];
    await pass(5);
    await Promise.all(both);
    expect(page.asked('POST', 'chats/c1/messages').map(({ body }) => body.text)).toEqual(['The first', 'The first']);
    const [, second] = [...page.state.sends.values()];
    expect(second).toMatchObject({ text: 'The second', state: 'notSent', error: 'previousNotSent' });
  });

  it('does not go out either if an event says that the one before did not, after its answer', async () => {
    page.answers['POST chats/c1/messages'] = (asked) => {
      const { body } = taken(asked);
      page.apply('send', { ...body, state: 'notSent', error: 'disconnected' });
      return { body };
    };
    await Promise.all([page.send('c1', 'The first'), page.send('c1', 'The second')]);
    expect(page.asked('POST', 'chats/c1/messages').map(({ body }) => body.text)).toEqual(['The first']);
    const [first, second] = [...page.state.sends.values()];
    expect(first).toMatchObject({ state: 'notSent', error: 'disconnected' });
    expect(second).toMatchObject({ state: 'notSent', error: 'previousNotSent' });
  });

  it('does not wait for the one of another person, who was in before', async () => {
    page.answers['POST chats/c1/messages'] = () => {
      throw new TypeError('Failed to fetch');
    };
    const theirs = page.send('c1', 'The one of Leo');
    await pass(0);
    page.hear({ user: 'mia', role: 'team' });
    page.answers['POST chats/c1/messages'] = (asked) => taken(asked, { by: 'mia' });
    await page.send('c1', 'The one of Mia');
    const shown = () => [...page.state.sends.values()].map(({ text, by, isLocal }) => [text, by, isLocal]);
    expect(shown()).toEqual([['The one of Mia', 'mia', undefined]]);
    await pass(60);
    await theirs;
    expect(shown()).toHaveLength(1);
  });

  it('is not told as not sent when it was being sent again and the session ended', async () => {
    page.apply('send', unsent);
    page.answers['POST chats/c1/messages'] = () => {
      throw new TypeError('Failed to fetch');
    };
    const again = page.sendAgain(unsent);
    await pass(0);
    page.hear({ isOut: true });
    expect(page.state.session).toBeNull();
    await pass(60);
    await again;
    await page.signIn('leo');
    expect(page.viewOfSend(page.state.sends.get('s1')).state).toBe('unknown');

    // The service started again: that chat is nowhere, and the text comes back with what is known of it.
    page.answers['GET chats'] = () => ({ body: { chats: [BEA], next: null } });
    page.answers['GET chats/c1/messages'] = () => ({ status: 404, body: { error: 'noChat' } });
    await page.loadAll();
    expect(page.state.lost).toEqual([{ kind: 'lostSend', name: 'Ana', text: 'We open at ten' }]);
  });

  it('goes back to where it was written when it did not leave because the session was over', async () => {
    page.answers['POST chats/c1/messages'] = () => SIGNED_OUT;
    await page.send('c1', 'We open at ten');
    expect(page.state.session).toBeNull();
    expect(page.state.drafts.get('c1')).toBe('We open at ten');
    expect(page.state.sends.size).toBe(0);
  });

  it('says what was wrong, and keeps the text, when the service refuses it', async () => {
    page.answers['POST chats/c1/messages'] = () => REFUSED;
    await page.send('c1', 'We open at ten');
    const [send] = [...page.state.sends.values()];
    expect(send).toMatchObject({ text: 'We open at ten', state: 'notSent', error: 'disconnected' });
    expect(page.asked('POST', 'chats/c1/messages')).toHaveLength(1);
  });
});

describe('what was on its way when the service started again', () => {
  const AT = 1_700_000_000_000;
  const onItsWay = { ...unsent, state: 'sending', at: AT + 400 };
  const said = (at: number) => ({ id: 'm1', ref: 'REF1', type: 'text', text: unsent.text, isMine: true, at });
  const chatWith = (messages: unknown[]) => () => ({ body: { chat: ANA, messages, sends: [], next: null } });

  it('is sent if the chat has it: WhatsApp counts in whole seconds', async () => {
    page.apply('send', onItsWay);
    page.answers['GET chats/c1/messages'] = chatWith([said(AT)]);
    await page.loadAll();
    expect(page.state.sends.size).toBe(0);
  });

  it('may have been sent if the chat only has the same words from before', async () => {
    page.apply('send', onItsWay);
    page.answers['GET chats/c1/messages'] = chatWith([said(AT - 30_000)]);
    await page.loadAll();
    expect(page.state.sends.get('s1')).toMatchObject({ state: 'unknown', isLocal: true });
  });
});

describe('the chats of the web panel', () => {
  it('takes what was written, and what was on its way, to the chat that the service has now for that person', async () => {
    page.state.drafts.set('c9', 'Half a sentence');
    page.apply('send', { ...unsent, chatId: 'c9', state: 'sending' });
    page.answers['GET chats/c9/messages'] = () => ({ body: { chat: ANA, messages: [], sends: [], next: null } });
    await page.loadAll();
    expect(page.state.drafts).toEqual(new Map([['c1', 'Half a sentence']]));
    expect(page.state.sends.get('s1')).toMatchObject({ chatId: 'c1', state: 'unknown' });
  });

  it('looks once for a chat that is not in the list and has messages that did not go out', async () => {
    const theirs = { ...unsent, chatId: 'c2', by: 'mia' };
    page.answers['GET chats/c2/messages'] = () => ({ body: { chat: BEA, messages: [], sends: [theirs], next: null } });
    page.apply('send', theirs);
    page.apply('send', { ...theirs, id: 's2' });
    await pass(1);
    expect(page.asked('GET', 'chats/c2/messages')).toHaveLength(1);
    expect(page.state.chats.get('c2')).toMatchObject({ name: 'Bea' });
    expect([...page.unsentChats().keys()]).toEqual(['c2']);
  });

  it('goes on looking for the chat of what did not go out when the first try fails', async () => {
    const theirs = { ...unsent, chatId: 'c2', by: 'mia' };
    page.answers['GET chats/c2/messages'] = () => ({ status: 502, body: { error: 'unreachable' } });
    page.apply('send', theirs);
    await pass(1);
    expect(page.state.chats.has('c2')).toBe(false);
    page.answers['GET chats/c2/messages'] = () => ({ body: { chat: BEA, messages: [], sends: [theirs], next: null } });
    await pass(70);
    expect(page.state.chats.has('c2')).toBe(true);
    expect(page.asked('GET', 'chats/c2/messages')).toHaveLength(2);
  });

  it('gives nothing up as lost before it knows which chats there are', async () => {
    page.apply('send', unsent);
    page.state.drafts.set('c1', 'Half a sentence');
    page.hear({ isOut: true });
    // The service started again, and gives other ids. A colleague fails to send before this page has the chats.
    await page.signIn('leo');
    page.answers['GET chats/c1/messages'] = () => ({ status: 404, body: { error: 'noChat' } });
    page.answers['GET chats/c7/messages'] = () => ({ body: { chat: { ...BEA, id: 'c7' }, messages: [], sends: [] } });
    page.apply('send', { ...unsent, id: 's7', chatId: 'c7', by: 'mia' });
    await pass(2);
    expect(page.state.lost).toEqual([]);
    page.answers['GET chats'] = () => ({ body: { chats: [{ ...ANA, id: 'c5' }], next: null } });
    await page.loadAll();
    expect(page.state.lost).toEqual([]);
    expect(page.state.drafts.get('c5')).toBe('Half a sentence');
    expect(page.state.sends.get('s1')).toMatchObject({ chatId: 'c5', state: 'notSent' });
  });

  it('are asked for again at another moment in each tab, as all of them have one limit', async () => {
    const waits: number[] = [];
    for (const luck of [0, 0.5]) {
      vi.spyOn(Math, 'random').mockReturnValue(luck);
      page = await open();
      await page.signIn('leo');
      page.answers['GET chats'] = () => ({ status: 429, body: { error: 'tooManyRequests', retryAfter: 5 } });
      await page.loadAll();
      const start = Date.now();
      while (page.asked('GET', 'chats').length < 2) await pass(0.5);
      waits.push(Date.now() - start);
    }
    vi.restoreAllMocks();
    expect(waits).toEqual([5_000, 7_500]);
  });
});

describe('who is in the web panel', () => {
  it('finds what they were writing when their session ends and they come back', async () => {
    page.state.drafts.set('c1', 'Half a sentence');
    page.hear({ isOut: true });
    expect(page.state.chats.size).toBe(0);
    await page.signIn('leo');
    expect(page.state.drafts.get('c1')).toBe('Half a sentence');
  });

  it('finds nothing of the person before, also when that one signed in from another tab', async () => {
    for (const comes of [() => page.signIn('mia'), async () => page.hear({ user: 'mia', role: 'team' })]) {
      page = await open();
      await page.signIn('leo');
      await page.loadAll();
      page.state.drafts.set('c1', 'Half a sentence');
      page.apply('send', unsent);
      page.hear({ isOut: true });
      await comes();
      expect([page.state.drafts.size, page.state.sends.size, page.state.lost]).toEqual([0, 0, []]);
    }
  });
});
