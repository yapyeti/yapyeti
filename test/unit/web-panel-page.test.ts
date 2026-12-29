import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ANA, Answer, Asked, BEA, from, openPage } from '../fixtures/web-panel-page';

// What the page decides, without a browser: what it does with what a person wrote when an answer is lost, the session ends or
// another person signs in. How it looks and how it is used is in tools/web-panel/e2e.

let page: Awaited<ReturnType<typeof openPage>>;

const pass = (seconds: number) => vi.advanceTimersByTimeAsync(seconds * 1_000);
const taken = ({ body }: Asked, more = {}) => ({
  body: { id: body.id, chatId: 'c1', text: body.text, by: 'leo', at: Date.now(), state: 'sending', ...more },
});
const unsent = { id: 's1', chatId: 'c1', text: 'We open at ten', by: 'leo', at: 1_000, state: 'notSent' };
const SIGNED_OUT = { status: 401, body: { error: 'signedOut' } };
const REFUSED = { status: 409, body: { error: 'disconnected' } };

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  page = await openPage();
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
      page = await openPage();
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
      page = await openPage();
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

describe('the notes that a person writes in the web panel', () => {
  const NOTE = { id: 'n1', text: 'Mornings', version: 1, by: 'mia', at: 5_000 };
  const changed = (text: string, version = 2) => ({ ...NOTE, text, version, changedBy: 'mia', changedAt: 6_000 });
  const cardWith = (notes: unknown[], next: string | null = null) => ({
    body: { chat: ANA, isDoubtful: false, notes, next },
  });
  const saved = ({ body }: Asked) => ({ body: { ...NOTE, ...body, version: 1, by: 'leo' } });
  const edit = () => page.state.edits.get('n1');
  const notes = () => [...page.state.card.notes.values()].map(({ text }: { text: string }) => text);

  /** Leo is changing the note of Mia. */
  async function change(text: string) {
    page.noting.begin('edit', 'c1', NOTE);
    edit().text = text;
  }

  beforeEach(async () => {
    page.answers['GET chats/c1/messages'] = () => ({ body: { chat: ANA, messages: [], sends: [], next: null } });
    page.answers['GET chats/c1/card'] = () => cardWith([NOTE]);
    page.openConversation('c1');
    await pass(1);
  });

  it('are saved once when the answer is lost and the person presses again', async () => {
    let isLost = true;
    page.answers['POST chats/c1/notes'] = (asked) => {
      if (!isLost) return saved(asked);
      isLost = false;
      throw new TypeError('Failed to fetch');
    };
    page.noting.writeNew('c1', 'She pays by card');
    await page.noting.saveNew('c1');
    expect(page.state.newNotes.get('c1')).toMatchObject({ text: 'She pays by card', problem: 'noNetwork' });
    await page.noting.saveNew('c1');
    const asked = page.asked('POST', 'chats/c1/notes').map(({ body }) => body.id);
    expect(asked).toHaveLength(2);
    expect(new Set(asked).size).toBe(1);
    expect(page.state.newNotes.size).toBe(0);
    expect(notes()).toEqual(['Mornings', 'She pays by card']);
  });

  it('go out of the field when the event says that they were saved, though the answer was lost', async () => {
    page.answers['POST chats/c1/notes'] = () => {
      throw new TypeError('Failed to fetch');
    };
    page.noting.writeNew('c1', 'She pays by card');
    await page.noting.saveNew('c1');
    const { id } = page.state.newNotes.get('c1');
    page.apply('note', { chatId: 'c1', note: { ...NOTE, id, text: 'She pays by card' } });
    expect(page.state.newNotes.size).toBe(0);
  });

  it('are another note once the text changes', async () => {
    page.answers['POST chats/c1/notes'] = () => ({ status: 503, body: { error: 'notSaved' } });
    page.noting.writeNew('c1', 'She pays by card');
    await page.noting.saveNew('c1');
    page.noting.writeNew('c1', 'She pays by card, always');
    await page.noting.saveNew('c1');
    expect(new Set(page.asked('POST', 'chats/c1/notes').map(({ body }) => body.id)).size).toBe(2);
  });

  it('show both texts, and lose none, when another person changed the note meanwhile', async () => {
    await change('Mornings, not Mondays');
    page.answers['POST chats/c1/notes/n1'] = () => ({
      status: 409,
      body: { error: 'changedBefore', note: changed('Evenings') },
    });
    await page.noting.saveChange('n1', 1);
    expect(notes()).toEqual(['Evenings']);
    expect(edit()).toMatchObject({ text: 'Mornings, not Mondays', version: 1, problem: null });
    expect(page.isClash(edit(), page.state.card.notes.get('n1'))).toBe(true);

    // Both can stay, with the text of each one in its own note.
    page.answers['POST chats/c1/notes'] = saved;
    await page.noting.saveAsNew('n1');
    expect(notes().sort()).toEqual(['Evenings', 'Mornings, not Mondays']);
    expect(page.state.edits.size).toBe(0);
  });

  it('are saved with what the person wrote after an answer was lost, also beside the one of another person', async () => {
    await change('Mornings, not Mondays');
    page.apply('note', { chatId: 'c1', note: changed('Evenings') });
    const kept: Asked[] = [];
    page.answers['POST chats/c1/notes'] = (asked) => {
      kept.push(asked);
      throw new TypeError('Failed to fetch');
    };
    await page.noting.saveAsNew('n1');
    await page.noting.saveAsNew('n1');
    edit().text = 'Mornings, not Mondays nor Fridays';
    // The first one had arrived, and the service says so.
    page.apply('note', { chatId: 'c1', note: { ...NOTE, ...kept[0].body } });
    expect(edit().text).toBe('Mornings, not Mondays nor Fridays');
    page.answers['POST chats/c1/notes'] = saved;
    await page.noting.saveAsNew('n1');
    const [one, same, other] = page.asked('POST', 'chats/c1/notes').map(({ body }) => body);
    expect(same).toEqual(one);
    expect(other.id).not.toBe(one.id);
    expect(notes()).toContain('Mornings, not Mondays nor Fridays');
    expect(page.state.edits.size).toBe(0);
  });

  it('that are being changed again are not closed by the answer of the time before', async () => {
    await change('Afternoons');
    let answer = (_: Answer) => {};
    page.answers['POST chats/c1/notes/n1'] = () => new Promise((resolve) => (answer = resolve));
    const saving = page.noting.saveChange('n1', 1);
    // The event is faster than the answer.
    page.apply('note', { chatId: 'c1', note: changed('Afternoons') });
    expect(edit()).toBeUndefined();
    page.noting.begin('edit', 'c1', changed('Afternoons'));
    edit().text = 'Afternoons, from four';
    answer({ body: changed('Afternoons') });
    await saving;
    expect(edit()).toMatchObject({ text: 'Afternoons, from four', version: 2 });
  });

  it('and labels are as the last one left them, though the answer of the one before comes later', async () => {
    let answer = (_: Answer) => {};
    const later = () => new Promise<Answer>((resolve) => (answer = resolve));
    await change('Afternoons');
    page.answers['POST chats/c1/notes/n1'] = later;
    const saving = page.noting.saveChange('n1', 1);
    page.apply('note', { chatId: 'c1', note: changed('Afternoons') });
    page.apply('note', { chatId: 'c1', note: { id: 'n1', isDeleted: true, by: 'mia' } });
    answer({ body: changed('Afternoons') });
    await saving;
    expect(notes()).toEqual([]);

    page.answers['POST chats/c1/labels/l1'] = later;
    const putting = page.noting.setLabel('c1', 'l1', true);
    page.apply('chat', { ...ANA, labels: ['l1'] });
    page.apply('chat', { ...ANA, labels: [] });
    answer({ body: { labels: ['l1'] } });
    await putting;
    expect(page.state.chats.get('c1').labels).toEqual([]);
  });

  it('are told of the change before saving, by the event', async () => {
    await change('Mornings, not Mondays');
    page.apply('note', { chatId: 'c1', note: changed('Evenings') });
    expect(page.isClash(edit(), page.state.card.notes.get('n1'))).toBe(true);
    page.answers['POST chats/c1/notes/n1'] = ({ body }) => ({ body: changed(body.text, body.version + 1) });
    await page.noting.saveChange('n1', 2);
    expect(page.asked('POST', 'chats/c1/notes/n1')[0].body).toEqual({ text: 'Mornings, not Mondays', version: 2 });
    expect(notes()).toEqual(['Mornings, not Mondays']);
  });

  it('take what another person wrote if this one had not written anything yet', async () => {
    await change('Mornings');
    page.apply('note', { chatId: 'c1', note: changed('Evenings') });
    expect(edit()).toMatchObject({ text: 'Evenings', before: 'Evenings', version: 2 });
  });

  it('keep the text when another person deleted the note, also while there was no connection', async () => {
    await change('Mornings, not Mondays');
    page.answers['GET chats/c1/card'] = () => cardWith([]);
    await page.loadAll();
    expect(edit()).toMatchObject({ text: 'Mornings, not Mondays', isGone: true });
  });

  it('are not taken for deleted by an answer that is older than them', async () => {
    let answer = (_: Answer) => {};
    page.answers['GET chats/c1/card'] = () => new Promise((resolve) => (answer = resolve));
    const loading = page.loadAll();
    const newest = { ...NOTE, id: 'n9', text: 'She has a dog', at: 9_000 };
    page.apply('note', { chatId: 'c1', note: newest });
    page.noting.begin('edit', 'c1', newest);
    page.state.edits.get('n9').text = 'She has two dogs';
    answer(cardWith([NOTE]));
    await loading;
    expect(page.state.edits.get('n9')).toMatchObject({ text: 'She has two dogs' });
    expect(page.state.edits.get('n9').isGone).toBeUndefined();
  });

  it('are not asked for of a group, which has no card', async () => {
    page.apply('chat', { id: 'g1', isGroup: true, name: 'Neighbours', labels: [], unread: 0, at: 9_000 });
    page.answers['GET chats/g1/messages'] = () => ({ body: { messages: [], sends: [], next: null } });
    page.openConversation('g1');
    await pass(1);
    expect(page.asked('GET', 'chats/g1/messages')).toHaveLength(1);
    expect(page.asked('GET', 'chats/g1/card')).toEqual([]);
  });

  it('do not take for deleted one that is older than what was loaded', async () => {
    await change('Mornings, not Mondays');
    page.answers['GET chats/c1/card'] = () => cardWith([{ ...NOTE, id: 'n2', at: 9_000 }], '9000.n2');
    page.state.card.notes.clear();
    await page.loadAll();
    expect(edit()).toMatchObject({ text: 'Mornings, not Mondays' });
    expect(edit().isGone).toBeUndefined();
  });

  it('are not deleted if somebody changed them after the person asked for it', async () => {
    page.noting.begin('delete', 'c1', NOTE);
    page.apply('note', { chatId: 'c1', note: changed('Allergic to nuts') });
    expect(edit().kind).toBe('changed');
    expect(notes()).toEqual(['Allergic to nuts']);
  });

  it('wait for the same person when the session ends, and are nobody else’s', async () => {
    page.noting.writeNew('c1', 'She pays by card');
    await change('Mornings, not Mondays');
    page.hear({ isOut: true });
    await page.signIn('leo');
    expect(page.state.newNotes.get('c1').text).toBe('She pays by card');
    expect(edit().text).toBe('Mornings, not Mondays');
    page.hear({ isOut: true });
    await page.signIn('mia');
    expect([page.state.newNotes.size, page.state.edits.size]).toEqual([0, 0]);
  });

  it('go to the chat that the service has now for that person, or come back to who wrote them', async () => {
    page.noting.writeNew('c1', 'She pays by card');
    await change('Mornings, not Mondays');
    page.answers['GET chats/c1/messages'] = () => ({ status: 404, body: { error: 'noChat' } });
    page.answers['GET chats'] = () => ({ body: { chats: [BEA], next: null } });
    // She is not among the first chats, so she is looked for by her number.
    page.answers['POST search'] = ({ body: { query } }) => ({
      body: { chats: query === ANA.number ? [{ ...ANA, id: 'c5' }] : [], next: null },
    });
    await page.loadAll();
    expect(page.state.newNotes.get('c5').text).toBe('She pays by card');
    expect(edit().chatId).toBe('c5');

    page.state.names.clear();
    page.state.conversation.chat = undefined;
    page.answers['GET chats/c5/messages'] = page.answers['GET chats/c1/messages'];
    await page.loadAll();
    expect(page.state.lost.map(({ kind, text }: { kind: string; text: string }) => [kind, text])).toEqual([
      ['lostNote', 'She pays by card'],
      ['lostNote', 'Mornings, not Mondays'],
    ]);
  });
});

describe('the card that the web panel paints', () => {
  const NOTE = { id: 'n1', text: 'Mornings', version: 1, by: 'mia', at: 5_000 };
  const CLUB = { id: 'g1', isGroup: true, name: 'Neighbours', labels: [] as string[], unread: 0, at: 9_000 };
  const talk = (chat: unknown) => () => ({
    body: { chat, messages: [] as unknown[], sends: [] as unknown[], next: null },
  });
  const cardWith = (notes: unknown[], next: string | null = null) => ({ body: { isDoubtful: false, notes, next } });
  let card: Awaited<ReturnType<typeof page.showCard>>;

  async function look(id: string | null) {
    page.openConversation(id);
    await pass(1);
  }

  beforeEach(async () => {
    page.answers['GET chats/c1/messages'] = talk(ANA);
    page.answers['GET chats/g1/messages'] = talk(CLUB);
    page.answers['GET chats/c1/card'] = () => cardWith([NOTE]);
    page.apply('chat', CLUB);
    card = await page.showCard();
    await look('c1');
  });

  it('goes on when the note that somebody was going to delete is not among the first ones', async () => {
    await page.byKey('note-delete-n1').do('click');
    expect(page.byKey('remove-n1')).not.toBeNull();
    await look('g1');
    page.answers['GET chats/c1/card'] = () => cardWith([{ ...NOTE, id: 'n2', text: 'Newer', at: 9_000 }], '9000.n2');
    await look('c1');
    expect(card.textContent).toContain('Newer');
    page.answers['GET chats/c1/card?before=9000.n2'] = () => cardWith([NOTE]);
    await page.byKey('older-notes').do('click');
    await pass(1);
    // It is asked again, with the text in front.
    expect(card.textContent).toContain('Mornings');
    expect(page.byKey('remove-n1')).not.toBeNull();
  });

  it('answers to the card that is open, and not to the one of before', async () => {
    await look('g1');
    expect(card.textContent).not.toContain('Mornings');
    await look('c1');
    await page.byKey('add-label').do('click');
    expect(page.byKey('new-label')).not.toBeNull();
  });

  it('has nothing of anybody when the person goes out', async () => {
    expect(card.textContent).toContain('Mornings');
    page.hear({ isOut: true });
    await pass(1);
    expect(card.textContent).not.toContain('Mornings');
  });
});

describe('to look for somebody in the web panel', () => {
  const type = (query: string) => {
    page.state.query = query;
    page.searchSoon();
  };

  it('asks the service once for what was typed, and not for each letter', async () => {
    page.answers['POST search'] = () => ({ body: { chats: [BEA], next: null } });
    for (const query of ['b', 'be', 'bea']) type(query);
    await pass(1);
    expect([...page.state.found.chats.keys()]).toEqual(['c2']);
    // Not in the address, which a proxy writes in its log.
    expect(page.asked('POST', 'search').map(({ body }) => body)).toEqual([{ query: 'bea' }]);
    // The list of before is still there, and it is not mixed with what was found.
    expect([...page.state.chats.keys()]).toEqual(['c1']);
    type('');
    expect(page.state.found).toBeNull();
  });

  it('does not put the answer of what was typed before over the last one', async () => {
    let answerFirst = (_: Answer) => {};
    page.answers['POST search'] = ({ body: { query } }) =>
      query === 'a' ? new Promise((resolve) => (answerFirst = resolve)) : { body: { chats: [BEA], next: null } };
    type('a');
    await pass(1);
    type('bea');
    await pass(1);
    answerFirst({ body: { chats: [ANA], next: null } });
    await pass(1);
    expect([...page.state.found.chats.keys()]).toEqual(['c2']);
  });

  it('finds as many as there were when everything is loaded again', async () => {
    const all = Array.from({ length: 130 }, (_, i) => ({ ...BEA, id: `b${i}`, at: 9_000 - i }));
    page.answers['POST search'] = ({ body: { after } }) => {
      const start = Number(after ?? 0);
      return { body: { chats: all.slice(start, start + 50), next: start + 50 < all.length ? `${start + 50}` : null } };
    };
    type('bea');
    await pass(1);
    await page.loadMoreFound();
    expect(page.state.found.chats.size).toBe(100);
    await page.loadAll();
    expect(page.state.found).toMatchObject({ next: '100', isLoaded: true });
    expect(page.state.found.chats.size).toBe(100);
  });

  it('stops looking by a label that another person deleted', async () => {
    page.apply('labels', { labels: [{ id: 'l1', name: 'VIP', version: 1, people: 1 }] });
    page.state.label = 'l1';
    page.apply('labels', { labels: [] });
    expect(page.state.label).toBeNull();
  });

  it('does not put in the list an old chat of which only the labels changed', () => {
    page.state.nextChats = '1000.c1';
    page.apply('chat', { ...BEA, at: 10, labels: ['l1'] });
    expect([...page.state.chats.keys()]).toEqual(['c1']);
    page.apply('chat', { ...BEA, at: 2_000 });
    expect([...page.state.chats.keys()]).toEqual(['c1', 'c2']);
  });

  it('leaves a chat in its place when the service only knows its labels, as after it forgets the chats', () => {
    page.apply('chat', { id: 'c1', isGroup: false, unread: 0, labels: ['l1'] });
    expect(page.state.chats.get('c1')).toEqual({ ...ANA, labels: ['l1'] });
  });
});

describe('the logo of the web panel', () => {
  it('is a button with the name of the product, once, that takes to the chats', async () => {
    const { paintCrown } = await from('crown.js');
    page.register({ crown: paintCrown });
    page.openConversation('c1');
    Object.assign(page.state, { view: 'connection', pane: 'chat' });
    paintCrown();
    const brand = page.byKey('brand');
    expect(brand.textContent).toBe('YapYeti');
    const images = brand.children.filter(({ tag }) => tag === 'img');
    expect(images.map(({ attributes }) => attributes.get('alt'))).toEqual(['', '']);
    await brand.do('click');
    expect(page.state).toMatchObject({ view: 'inbox', pane: 'list' });
  });

  it('is also where one signs in, with the name of the product once', async () => {
    const { paintLogin } = await from('login.js');
    page.state.session = null;
    paintLogin();
    const title = page.document.getElementById('login').querySelector('.brand');
    expect([title.tag, title.textContent]).toEqual(['h1', 'YapYeti']);
    const images = title.children.filter(({ tag }) => tag === 'img');
    expect(images.map(({ attributes }) => ['src', 'alt'].map((name) => attributes.get(name)))).toEqual([
      ['/logo-light.svg', ''],
      ['/logo-dark.svg', ''],
    ]);
  });
});
