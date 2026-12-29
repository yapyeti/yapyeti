import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ANA, BEA, from, openPage } from '../fixtures/web-panel-page';

// What the page does with the calls, without a browser nor a sound card. The service has its own tests, with the real phone:
// web-panel-phone.test.ts. How it looks and how it sounds is in tools/web-panel/e2e.

const soundFile = join(process.cwd(), 'tools/voip-browser-phone/page/sound.js');
const CONNECTED = { yapyeti: 'ok', whatsapp: 'connected', sending: 'ok' };
const pass = (seconds: number) => vi.advanceTimersByTimeAsync(seconds * 1_000);

/** The microphone and the tones. */
class FakeSound {
  static last: FakeSound;
  isOn = true;
  tones: (string | undefined)[] = [];
  heard: unknown[] = [];
  isMuted = false;
  isOpen = false;
  say = (_: unknown) => {};
  /** What the browser answers when the page asks for the microphone. */
  permission = () => Promise.resolve();

  constructor() {
    FakeSound.last = this;
  }
  async startCall(onVoice: (pcm: unknown) => void, _: () => void, isWanted: () => boolean) {
    await this.permission();
    if (!isWanted()) return;
    this.isOpen = true;
    this.say = onVoice;
  }
  endCall() {
    this.isOpen = false;
  }
  play(pcm: unknown) {
    this.heard.push(pcm);
  }
  mute(isMuted: boolean) {
    this.isMuted = isMuted;
  }
  tone(name?: string) {
    if (name !== this.tones.at(-1)) this.tones.push(name);
  }
  async turnOn() {
    this.isOn = true;
  }
  wake() {}
}

/** The line of a call, as the page opens it. */
class FakeLine {
  static readonly OPEN = 1;
  static all: FakeLine[] = [];
  readyState = 0;
  bufferedAmount = 0;
  sent: any[] = [];
  onopen = () => {};
  onclose = () => {};
  onmessage = (_: { data: unknown }) => {};

  constructor(readonly url: string) {
    FakeLine.all.push(this);
  }
  open() {
    this.readyState = 1;
    this.onopen();
  }
  send(data: unknown) {
    this.sent.push(typeof data === 'string' ? JSON.parse(data) : data);
  }
  says(message: object) {
    this.onmessage({ data: JSON.stringify(message) });
  }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose();
  }
}

let page: Awaited<ReturnType<typeof openPage>>;
let sound: FakeSound;
let root: ReturnType<typeof page.document.getElementById>;

const ring = (id = 'r1', chat: object | undefined = ANA, number = '15550001001') => ({ id, number, chat });
const phone = (...rings: object[]) => page.event('phone', { line: 'ready', rings });
const press = async (key: string) => {
  const found = page.byKey(key);
  if (!found) throw new Error(`There is no ${key}`);
  await found.do('click');
  await pass(0.1);
};
const line = () => FakeLine.all.at(-1);
const shown = async () => {
  await pass(0.1);
  return root.hidden ? '' : root.textContent;
};
/** In the middle of a call with Ana, who called. */
async function talk() {
  phone(ring());
  await pass(0.1);
  await press('call-answer');
  line().open();
  line().says({ type: 'call', own: 1, state: 'active' });
  page.event('ringEnd', { ...ring(), reason: 'taken' });
  phone();
  await pass(0.1);
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  FakeLine.all = [];
  vi.doMock(soundFile, () => ({ Sound: FakeSound }));
  vi.stubGlobal('WebSocket', FakeLine);
  vi.stubGlobal('location', { origin: 'https://panel.example.test' });
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('navigator', { languages: ['en'], mediaDevices: {} });
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
    },
  );
  page = await openPage();
  sound = FakeSound.last;
  const { paintCall } = await from('call.js');
  const { paintCard } = await from('card.js');
  const { paintNotices } = await from('notices.js');
  const { paintHead } = await from('conversation.js');
  page.register({ call: paintCall, card: paintCard, notices: paintNotices, head: paintHead });
  root = page.document.getElementById('call');
  for (const chat of [ANA, BEA]) {
    page.answers[`GET chats/${chat.id}/card`] = () => ({ body: { chat, notes: [], next: null } });
    page.answers[`GET chats/${chat.id}/messages`] = () => ({ body: { chat, messages: [], sends: [], next: null } });
  }
  page.answers['GET chats'] = () => ({ body: { chats: [ANA, BEA], next: null } });
  await page.signIn('leo');
  page.event('status', CONNECTED);
  await page.loadAll();
});
afterEach(() => {
  vi.doUnmock(soundFile);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('a panel without the phone', () => {
  it('has nothing of calls', async () => {
    page.openConversation('c1');
    await pass(1);
    expect(await shown()).toBe('');
    expect(page.byKey('call')).toBeNull();
    expect(page.byKey('call-chat')).toBeNull();
    expect(page.byKey('card-title')).not.toBeNull();
  });
});

describe('when somebody calls', () => {
  it('has the Y of the brand, as on a phone the header is not seen then, and it says nothing', async () => {
    const brand = () => root.querySelector('.call-brand');
    const drawn = brand();
    phone(ring());
    expect(await shown()).not.toContain('YapYeti');
    expect(['src', 'alt'].map((name) => brand().attributes.get(name))).toEqual(['/logo-light.svg', '']);
    await talk();
    expect(brand()).toBe(drawn);
  });

  it('says who, with their labels, and sounds until it stops', async () => {
    page.event('labels', { labels: [{ id: 'l1', name: 'Workshop', version: 1, people: 1 }] });
    phone(ring('r1', { ...ANA, labels: ['l1'] }));
    page.event('chat', { ...ANA, labels: ['l1'] });
    expect(await shown()).toMatch(/Ana.*\+15550001001.*Workshop/);
    expect(page.document).toMatchObject({ title: '☎ Ana' });
    expect(sound.tones.at(-1)).toBe('ring');
    page.event('ringEnd', { ...ring(), reason: 'other' });
    phone();
    expect(await shown()).toBe('');
    expect(sound.tones.at(-1)).toBeUndefined();
  });

  it('answers with the microphone open, and with the card of who calls', async () => {
    let allow = () => {};
    sound.permission = () => new Promise((resolve) => (allow = resolve));
    page.openConversation('c2');
    phone(ring());
    await pass(0.1);
    await press('call-answer');
    expect(page.state).toMatchObject({ openId: 'c1', pane: 'card' });
    expect(FakeLine.all).toHaveLength(0);
    allow();
    await pass(0.1);
    expect(line().url).toBe('wss://panel.example.test/api/phone/line');
    line().open();
    expect(line().sent).toEqual([{ type: 'answer', id: 'r1', own: 1 }]);
  });

  it('goes on ringing, and says why, if the browser does not give the microphone', async () => {
    sound.permission = () => Promise.reject(Object.assign(new Error(), { name: 'NotAllowedError' }));
    phone(ring());
    await pass(0.1);
    await press('call-answer');
    expect(FakeLine.all).toHaveLength(0);
    expect(page.byKey('call-answer')).not.toBeNull();
    expect(await shown()).toMatch(/microphone/i);
  });

  it('does not go on with the answer if another person of the team was faster', async () => {
    let allow = () => {};
    sound.permission = () => new Promise((resolve) => (allow = resolve));
    phone(ring());
    await pass(0.1);
    await press('call-answer');
    page.event('ringEnd', { ...ring(), reason: 'taken' });
    phone();
    expect(await shown()).toMatch(/Answered in the panel already/);
    allow();
    await pass(0.1);
    expect(FakeLine.all).toHaveLength(0);
    expect(sound.isOpen).toBe(false);
    await pass(7);
    expect(await shown()).toBe('');
  });

  it.each([
    ['taken', /Answered in the panel already/, 0],
    ['missed', /^$/, 1],
  ])('gives up when the phone says on its line that it was late: %s', async (reason, text, missed) => {
    for (const isEventFirst of [true, false]) {
      const id = `r-${isEventFirst}`;
      const end = () => {
        page.event('ringEnd', { ...ring(id), reason });
        phone();
      };
      phone(ring(id));
      await pass(0.1);
      await press('call-answer');
      line().open();
      if (isEventFirst) end();
      line().says({ type: 'ringEnd', id, reason });
      if (!isEventFirst) end();
      expect(await shown()).toMatch(text);
      expect(sound.isOpen).toBe(false);
      expect(line().readyState).toBe(3);
      expect(page.state.missed.get('15550001001')?.times ?? 0).toBe(missed * (isEventFirst ? 1 : 2));
      await pass(7);
      expect(await shown()).toBe('');
    }
  });

  it('goes on when the phone says that the call is for this page', async () => {
    phone(ring());
    await pass(0.1);
    await press('call-answer');
    line().open();
    line().says({ type: 'ringEnd', id: 'r1', reason: 'yours' });
    line().says({ type: 'call', own: 1, state: 'calling', direction: 'incoming' });
    // The phone lost YapYeti for a moment, and does not know of any call.
    line().says({ type: 'ringEnd', id: 'r1', reason: 'unknown' });
    expect(await shown()).toMatch(/Answering/);
    expect(sound.isOpen).toBe(true);
  });

  it('says why it goes on ringing when the answer was refused, and if they give up, that it was missed', async () => {
    phone(ring());
    await pass(0.1);
    await press('call-answer');
    line().open();
    page.event('ringEnd', { ...ring(), reason: 'taken' });
    phone();
    line().says({ type: 'call', own: 1, state: 'calling', direction: 'incoming' });
    line().says({ type: 'call', own: 1, state: 'ended', reason: 'lineBusy' });
    phone(ring());
    expect(await shown()).toMatch(/Incoming call.*busy with another call/);
    expect(page.byKey('call-answer')).not.toBeNull();
    // It is of that call, and not of the next one.
    phone(ring('r2', BEA, BEA.number));
    expect(await shown()).not.toMatch(/busy/);
    phone(ring());
    page.event('ringEnd', { ...ring(), reason: 'missed' });
    phone();
    await pass(0.1);
    expect(page.document.getElementById('notices').textContent).toMatch(/Missed call from Ana/);
  });

  it('says once for each person the calls that nobody answered, until they are seen', async () => {
    for (const id of ['r1', 'r2']) {
      phone(ring(id));
      page.event('ringEnd', { ...ring(id), reason: 'missed' });
    }
    page.event('ringEnd', { ...ring('r3', BEA, BEA.number), reason: 'taken' });
    phone();
    await pass(0.1);
    const notices = page.document.getElementById('notices');
    expect(notices.textContent).toMatch(/2 missed calls from Ana/);
    expect(notices.textContent).not.toMatch(/Bea/);
    await press('missed-see-15550001001');
    expect(page.state).toMatchObject({ openId: 'c1', pane: 'card' });
    expect(notices.textContent).not.toMatch(/missed/i);
  });

  it('is declined for everybody, and can be declined again if it goes on ringing', async () => {
    page.answers['POST phone/decline'] = () => ({ status: 202 });
    phone(ring());
    await pass(0.1);
    // What was found out of who calls came after the button was painted.
    phone(ring());
    await pass(0.1);
    await press('call-decline');
    expect(page.asked('POST', 'phone/decline').map(({ body }) => body)).toEqual([{ id: 'r1' }]);
    expect(page.byKey('call-decline').attributes.has('disabled')).toBe(true);
    // The same ring comes again with what is found out meanwhile.
    phone(ring());
    await pass(0.1);
    expect(page.byKey('call-decline').attributes.has('disabled')).toBe(true);
    expect(await shown()).not.toMatch(/could not be declined/);
    await pass(11);
    expect(page.byKey('call-decline').attributes.has('disabled')).toBe(false);
    expect(await shown()).toMatch(/Incoming call.*It could not be declined yet/);
    // It is of what was pressed before, and not of this.
    await press('call-decline');
    expect(await shown()).not.toMatch(/could not be declined/);
  });

  it('says why the answer failed, and not that an older decline did', async () => {
    page.answers['POST phone/decline'] = () => ({ status: 202 });
    phone(ring());
    await pass(0.1);
    await press('call-decline');
    await pass(3);
    await press('call-answer');
    line().open();
    line().says({ type: 'ringEnd', id: 'r1', reason: 'yours' });
    line().says({ type: 'call', own: 1, state: 'ended', reason: 'lineBusy' });
    phone(ring());
    await pass(11);
    expect(await shown()).toMatch(/Incoming call.*busy with another call/);
    expect(await shown()).not.toMatch(/could not be declined/);
  });

  it('waits the same for a second decline as for the first, and not what was left of that one', async () => {
    page.answers['POST phone/decline'] = () => ({ status: 202 });
    phone(ring());
    await pass(0.1);
    await press('call-decline');
    await pass(3);
    await press('call-answer');
    line().open();
    page.event('ringEnd', { ...ring(), reason: 'taken' });
    phone();
    line().says({ type: 'call', own: 1, state: 'ended', reason: 'lineBusy' });
    phone(ring());
    await pass(2);
    await press('call-decline');
    await pass(7);
    expect(await shown()).not.toMatch(/could not be declined/);
    await pass(4);
    expect(await shown()).toMatch(/Incoming call.*It could not be declined yet/);
  });

  it('says that the panel did not take the decline, and only once', async () => {
    page.answers['POST phone/decline'] = () => ({ status: 503, body: { error: 'noPhone' } });
    phone(ring());
    await pass(0.1);
    await press('call-decline');
    expect(page.document.getElementById('notices').textContent).toMatch(/The phone does not answer/);
    expect(page.byKey('call-decline').attributes.has('disabled')).toBe(false);
    await pass(11);
    expect(await shown()).not.toMatch(/could not be declined/);
  });

  it('says why it still rings when somebody else had it first, who may not be able to decline it', async () => {
    phone(ring());
    await pass(0.1);
    await press('call-answer');
    line().open();
    line().says({ type: 'ringEnd', id: 'r1', reason: 'taken' });
    expect(await shown()).toMatch(/Incoming call.*Somebody is answering it, or declining it/);
    // It comes again with what is found out meanwhile.
    phone(ring());
    expect(await shown()).toMatch(/Somebody is answering it/);
    await press('call-answer');
    expect(await shown()).not.toMatch(/Somebody is answering it/);
    line().open();
    line().says({ type: 'ringEnd', id: 'r1', reason: 'yours' });
    line().says({ type: 'call', own: 2, state: 'active' });
    expect(await shown()).toMatch(/On the call/);
  });

  it('is only seen until somebody presses something, and then it sounds', async () => {
    sound.isOn = false;
    phone(ring());
    expect(await shown()).toMatch(/Ana/);
    await press('call-sound');
    expect(sound.isOn).toBe(true);
    phone(ring('r2', BEA, BEA.number));
    await shown();
    expect(page.byKey('call-sound')).toBeNull();
  });

  it('leaves no box to write to who never wrote, until they do', async () => {
    const eva = { id: 'c9', number: '15550001009', isGroup: false, unread: 0 };
    page.answers['GET chats/c9/card'] = () => ({ body: { chat: eva, notes: [], next: null } });
    page.answers['GET chats/c9/messages'] = () => ({ body: { chat: eva, messages: [], sends: [], next: null } });
    const { paintCompose } = await from('compose.js');
    page.register({ compose: paintCompose });
    const box = page.document.getElementById('compose');
    const [why, form] = box.children;
    const [field] = form.children;
    const write = async (text: string) => {
      field.value = text;
      await field.do('input');
      await form.do('submit');
      await pass(0.1);
    };
    phone(ring('r1', eva, eva.number));
    await pass(0.1);
    await press('call-who');
    expect(why.textContent).toMatch(/The panel has no chat with this person/);
    expect(form.hidden).toBe(true);
    // Somebody who began to write before it was known.
    await write('the price is 20');
    expect(page.asked('POST', 'chats/c9/messages')).toEqual([]);
    expect(form.hidden).toBe(false);

    page.event('chat', { ...eva, at: 2_000, last: { id: 'm1', text: 'how much is it?' } });
    await pass(0.1);
    expect(why.textContent).toBe('');
    await write('the price is 20');
    expect(page.asked('POST', 'chats/c9/messages')).toHaveLength(1);
  });

  it('stops ringing here when the service is no longer heard, as nobody knows', async () => {
    phone(ring());
    expect(await shown()).toMatch(/Ana/);
    page.event('error');
    expect(await shown()).toBe('');
    expect(sound.tones.at(-1)).toBeUndefined();
  });

  it('shows who hides the number, without a card to open', async () => {
    page.event('phone', { line: 'ready', rings: [{ id: 'r1' }] });
    expect(await shown()).toMatch(/Hidden number/);
    expect(page.byKey('call-who')).toBeNull();
    await press('call-answer');
    expect(page.state.openId).toBeNull();
  });
});

describe('a call from the page', () => {
  const call = async (key = 'call') => {
    phone();
    page.openConversation('c1');
    await pass(1);
    await press(key);
  };

  it.each(['call', 'call-chat'])('is made with the button "%s"', async (key) => {
    await call(key);
    line().open();
    expect(line().sent).toEqual([{ type: 'dial', number: '15550001001', own: 1 }]);
    line().says({ type: 'call', own: 1, state: 'ringing' });
    await pass(0.1);
    expect(sound.tones.at(-1)).toBe('ringback');
    expect(page.byKey('call').attributes.has('disabled')).toBe(true);
  });

  it('calls nobody without a microphone, and says it', async () => {
    sound.permission = () => Promise.reject(Object.assign(new Error(), { name: 'NotFoundError' }));
    await call();
    expect(FakeLine.all).toHaveLength(0);
    expect(await shown()).toMatch(/microphone/i);
    expect(page.byKey('call-close')).not.toBeNull();
  });

  it('cannot be made to a group, nor to who hides the number, nor without WhatsApp', async () => {
    phone();
    page.answers['GET chats/c2/messages'] = () => ({
      body: { chat: { ...BEA, number: undefined }, messages: [], sends: [], next: null },
    });
    page.openConversation('c2');
    await pass(1);
    expect(page.byKey('call').attributes.has('disabled')).toBe(true);
    page.answers['GET chats/c2/messages'] = () => ({
      body: { chat: { id: 'c2', name: 'Friends', isGroup: true }, messages: [], sends: [], next: null },
    });
    page.openConversation(null);
    page.openConversation('c2');
    await pass(1);
    expect(page.byKey('call-chat')).toBeNull();
    page.openConversation('c1');
    await pass(1);
    expect(page.byKey('call').attributes.has('disabled')).toBe(false);
    page.event('status', { ...CONNECTED, whatsapp: 'disconnected' });
    await pass(0.1);
    expect(page.byKey('call').attributes.has('disabled')).toBe(true);
  });

  it('says that the line could not be opened', async () => {
    await call();
    line().close();
    expect(await shown()).toMatch(/The line could not be opened/);
    expect(sound.isOpen).toBe(false);
  });
});

describe('while they talk', () => {
  it('goes on although the call no longer rings for the rest', async () => {
    await talk();
    expect(page.state.call).toMatchObject({ state: 'active', chat: { id: 'c1' } });
    const voice = new ArrayBuffer(1_280);
    line().onmessage({ data: voice });
    expect(sound.heard).toEqual([voice]);
    sound.say(voice);
    expect(line().sent.at(-1)).toBe(voice);
  });

  it('mutes, and does not show nor sound who else calls', async () => {
    await talk();
    await press('call-mute');
    expect(sound.isMuted).toBe(true);
    phone(ring('r2', BEA, BEA.number));
    expect(await shown()).not.toMatch(/Bea/);
    expect(sound.tones.at(-1)).toBeUndefined();
  });

  it('hangs up, and leaves a note to be written in the card of that person', async () => {
    await talk();
    page.openConversation('c2');
    await press('call-hang');
    expect(line().sent.at(-1)).toEqual({ type: 'hangup' });
    expect(line().readyState).toBe(3);
    expect(sound.isOpen).toBe(false);
    expect(page.document.activeElement.dataset.key).toBe('call-note');
    await press('call-note');
    expect(page.state).toMatchObject({ openId: 'c1', pane: 'card', call: null });
    expect(page.document.activeElement.dataset.key).toBe('note');
  });

  it.each([
    ['the session is over', () => page.event('signedOut')],
    ['another person signs in', () => page.hear({ user: 'mia', role: 'team' })],
  ])('is cut when %s', async (_, happens) => {
    await talk();
    happens();
    await pass(0.1);
    expect(line().readyState).toBe(3);
    expect(sound.isOpen).toBe(false);
    expect(page.state.call).toBeNull();
    expect(await shown()).toBe('');
  });

  it('is given up when nothing comes through the line', async () => {
    await talk();
    for (let i = 0; i < 4; i++) {
      await pass(3);
      line().says({ type: 'beat' });
    }
    expect(page.state.call.state).toBe('active');
    await pass(10);
    expect(page.state.call).toMatchObject({ state: 'ended', reason: 'connection' });
    expect(line().readyState).toBe(3);
  });
});
