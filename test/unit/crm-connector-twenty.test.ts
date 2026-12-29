import { afterEach, describe, expect, it, vi } from 'vitest';
import { twenty } from '../../tools/crm-connector/src/adapters/twenty.mjs';
import { CrmError } from '../../tools/crm-connector/src/contract.mjs';
import { readCrm } from '../../tools/crm-connector/src/settings.mjs';
import {
  DAY,
  HOUR,
  MINUTE,
  START,
  startTwentyWorld,
  TWENTY_KEY,
  twentyKeyOf,
  type TwentyWorld,
  WORKSPACE,
} from '../fixtures/crm-connector';
import { ANSWERS, shownBy, startTwenty, type Type } from '../fixtures/fake-twenty';

/** The CRM connector from what YapYeti has to what a person sees in Twenty, with a clock that the test moves. */

const PHONE = '34600100200';
const LID = '111222333444555';
const SETTLE = 2 * MINUTE;

/** What a proxy answers while the server behind it is down. */
const NOT_OF_TWENTY = { status: 404, body: '404 page not found' };

let world: TwentyWorld | undefined;
const open = async (options: Parameters<typeof startTwentyWorld>[0] = {}) => (world = await startTwentyWorld(options));
const close = async () => {
  await world?.stop();
  world = undefined;
};
afterEach(close);

const people = () => world.twenty.people();
const notes = () => world.twenty.notes();
const conversations = () => notes().filter(({ title }) => title === 'WhatsApp conversation');
const calls = () => notes().filter(({ title }) => title.startsWith('WhatsApp call'));
const status = () => world.connector.status();
const isPost =
  (type: Type) =>
  ({ method, path }: { method: string; path: string }) =>
    method === 'POST' && path === `/rest/${type}`;
const receiveCall = (at = START, phone = PHONE) => world.yapyeti.addCall({ at, phone, lasts: 1000 });

describe('what is logged in Twenty', () => {
  it('is a note of the person for each conversation and each call, once', async () => {
    await open();
    world.yapyeti.add({ at: START, phone: PHONE, text: 'Do you have it in blue?' });
    world.yapyeti.add({ at: START + 2 * MINUTE, phone: PHONE, text: 'Yes, two left', fromMe: true });
    world.yapyeti.addCall({ at: START + 5 * MINUTE, phone: PHONE, lasts: 65_000 });
    await world.live(2 * HOUR);

    expect(people()).toMatchObject([
      {
        name: { firstName: 'Ana', lastName: '' },
        phones: { primaryPhoneNumber: '600100200', primaryPhoneCallingCode: '+34' },
      },
    ]);
    const [{ id }] = people();
    expect(conversations()).toEqual([{ ...conversations()[0], people: [id] }]);
    expect(conversations()[0].text.split('\n')).toEqual([
      '10 Mar 2026, 09:00 to 09:02 (UTC)',
      '1 received, 1 sent',
      '',
      '09:00 ← Ana: Do you have it in blue?',
      '09:02 → Us: Yes, two left',
      '',
      expect.stringMatching(/^Ref\. yy-\w{20}$/),
    ]);
    expect(calls()).toEqual([
      {
        id: expect.any(String),
        title: 'WhatsApp call, incoming',
        text: expect.stringMatching(/^10 Mar 2026, 09:05 \(UTC\)\nAnswered, 1 min 5 s\n\nRef\. yy-\w{20}$/),
        people: [id],
      },
    ]);
    expect(status()).toMatchObject({ logged: 2, waiting: 0, problems: { yapyeti: null, crm: null } });
  });

  it('does not repeat a message that arrives twice, nor anything after a restart', async () => {
    await open();
    const row = world.yapyeti.add({ at: START, phone: PHONE });
    world.yapyeti.rows.push({ ...row, id: 'row-repeated' });
    await world.live(HOUR);
    world.yapyeti.rows.push({ ...row, id: 'row-repeated-later' });
    await world.restart();
    await world.live(DAY, 20 * MINUTE);
    expect(conversations()).toHaveLength(1);
    expect(conversations()[0].text.match(/Hello/g)).toHaveLength(1);
    expect(world.twenty.creates('notes')).toBe(1);
  });

  it('shows the HTML and the Markdown of a name and of a message as they were written', async () => {
    await open();
    const text = [
      '<b>hi</b><script>alert("x")</script>',
      '[Ref]: https://example.com',
      '![](https://example.com/a.png) [pay here](https://example.com)',
      '---',
      '1. *one* \\ `two` ~~three~~ &amp; a|b',
      '    # not a title',
      'www.example.com ana@example.com',
    ].join('\n');
    world.yapyeti.add({ at: START, phone: PHONE, pushName: 'Ana *x* [y](z) <b>&amp;</b>', text });
    await world.live(HOUR);
    // The base takes the tags out of the names. Everything else is as it came.
    const name = 'Ana *x* [y](z) &amp;';
    expect(people()[0].name.firstName).toBe(name);
    const [first, ...others] = text.split('\n');
    expect(conversations()[0].text.split('\n').slice(3, -2)).toEqual([
      `09:00 ← ${name}: ${first}`,
      ...others.map((line) => `↳ ${line}`),
    ]);
  });

  it('is a stand-in that says when something was going to be read as Markdown', () => {
    expect(shownBy('a\\\nb\n\nc\\*')).toBe('a\nb\n\nc*');
    expect(shownBy('a\nb')).toBe('a{same line}b');
    expect(shownBy('*a*\\\n- b')).toBe('{*}a{*}\n{block}- b');
  });

  it('waits for the number of a person with only a LID, and creates nobody', async () => {
    await open();
    world.yapyeti.add({ at: START, lid: LID });
    await world.live(3 * HOUR, 5 * MINUTE);
    expect(world.twenty.requests).toEqual([]);
    expect(status()).toMatchObject({ waiting: 0, peopleWithoutPhone: 1 });

    world.yapyeti.add({ at: START + 3 * HOUR, lid: LID, phone: PHONE, text: 'Hello again' });
    await world.live(2 * HOUR, 5 * MINUTE);
    expect(people()).toHaveLength(1);
    expect(conversations()).toHaveLength(2);
  });
});

describe('a cut', () => {
  it.each(['people', 'notes', 'noteTargets'] as const)(
    'right after Twenty writes in %s leaves each thing once, although it takes a while to be found',
    async (type) => {
      await open({ readLagMs: 30_000 });
      world.yapyeti.add({ at: START, phone: PHONE });
      receiveCall();
      let cuts = 0;
      // Twenty did it, and what comes back is the error of something in between.
      world.twenty.trouble = (request) =>
        isPost(type)(request) && !cuts++ ? { status: 504, isDone: true } : undefined;
      for (let i = 0; i < 90 && !cuts; i++) await world.live(MINUTE);
      expect(cuts).toBe(1);
      await world.restart();
      await world.live(2 * HOUR);

      expect(people()).toHaveLength(1);
      const [{ id }] = people();
      expect(conversations()).toMatchObject([{ people: [id] }]);
      expect(calls()).toMatchObject([{ people: [id] }]);
      expect(status()).toMatchObject({ logged: 2, waiting: 0 });
    },
  );

  describe('between the note and its link', () => {
    /** The note is in Twenty, and the link gets this answer. */
    const cutBetween = async (answer: object) => {
      await open();
      receiveCall();
      world.twenty.trouble = (request) => (isPost('noteTargets')(request) ? (answer as any) : undefined);
      world.pass(MINUTE);
      await world.work();
      world.twenty.trouble = undefined;
      expect(calls()).toMatchObject([{ people: [] }]);
      expect(status()).toMatchObject({ logged: 0, waiting: 1 });
    };

    it.each([
      ['an error of something in between', { status: 504 }],
      ['the limit of requests', { status: 429, headers: { 'retry-after': '5' } }],
      ['a key that stopped being valid', ANSWERS.expiredKey],
      ['something that it does not want', { status: 400 }],
      ['its database down', ANSWERS.databaseDown],
    ])('waits until Twenty can find the note, and then links that one, with %s', async (_name, answer) => {
      await cutBetween(answer);
      const cutAt = world.now();
      await world.restart();
      const before = world.twenty.requests.length;
      await world.live(HOUR);

      const [next] = world.twenty.requests.slice(before);
      expect(next.at - cutAt).toBeGreaterThanOrEqual(SETTLE);
      expect(calls()).toMatchObject([{ people: [people()[0].id] }]);
      expect(status()).toMatchObject({ logged: 1, waiting: 0 });
    });

    it('takes out the note if the person asks to be erased then', async () => {
      await cutBetween({ status: 429 });
      const erased = await world.connector.erase({ phone: PHONE, contact: true });
      expect(erased).toMatchObject({ toRemove: 2, mayRemain: true });
      await world.live(10 * MINUTE);
      expect(notes()).toEqual([]);
      expect(people()).toEqual([]);
    });

    it('takes out the note if they ask when their person was deleted too, and nobody has chosen another', async () => {
      await cutBetween({ status: 504 });
      world.twenty.tables.people.delete(people()[0].id);
      for (const name of ['Ana', 'Ana again']) world.twenty.addPerson(name, `+${PHONE}`);
      await world.live(HOUR);
      expect(world.connector.waiting()).toHaveLength(1);
      expect(calls()).toMatchObject([{ people: [] }]);

      const erased = await world.connector.erase({ phone: PHONE });
      expect(erased).toMatchObject({ toRemove: 1, mayRemain: false });
      await world.live(5 * MINUTE);
      expect(notes()).toEqual([]);
      expect(people()).toHaveLength(2);
    });

    it.each(['trash', 'delete'] as const)(
      'links the note to the next person when somebody takes out the first one (%s)',
      async (how) => {
        await cutBetween({ status: 504 });
        const [first] = people();
        if (how === 'trash') world.twenty.trash('people', first.id);
        else world.twenty.tables.people.delete(first.id);
        await world.live(HOUR);
        expect(people()).toHaveLength(1);
        expect(people()[0].id).not.toBe(first.id);
        expect(calls()).toMatchObject([{ people: [people()[0].id] }]);
        expect(status()).toMatchObject({ logged: 1, waiting: 0 });
      },
    );

    it('says that the person is gone, and that something was written, if they are deleted right then', async () => {
      await open();
      receiveCall();
      world.twenty.onWrite = ({ path }) => path === '/rest/notes' && world.twenty.tables.people.clear();
      world.pass(MINUTE);
      await world.work();
      world.twenty.onWrite = undefined;
      expect(status()).toMatchObject({ logged: 0, waiting: 1 });
      await world.live(HOUR);
      expect(calls()).toMatchObject([{ people: [people()[0].id] }]);
    });
  });

  it('waits before it takes out what can still be on its way', async () => {
    await open();
    receiveCall();
    // The answer does not wait for Twenty, that writes the note a minute later.
    world.twenty.trouble = (request) => (isPost('notes')(request) ? { status: 504, lateMs: MINUTE } : undefined);
    world.pass(MINUTE);
    await world.work();
    world.twenty.trouble = undefined;
    expect(notes()).toEqual([]);
    await world.connector.erase({ phone: PHONE });
    await world.live(10 * MINUTE);
    expect(notes()).toEqual([]);
    expect(status()).toMatchObject({ toRemove: 0 });
  });

  it('does not repeat what was written in a person that somebody joined with another one', async () => {
    await open();
    receiveCall();
    world.twenty.trouble = (request) => (isPost('noteTargets')(request) ? { status: 504, isDone: true } : undefined);
    world.pass(MINUTE);
    await world.work();
    world.twenty.trouble = undefined;
    const other = world.twenty.addPerson('Ana at work', '+34600100999');
    world.twenty.merge(people().find(({ id }) => id !== other.id).id, other.id);

    await world.live(HOUR);
    expect(people()).toHaveLength(1);
    expect(calls()).toMatchObject([{ people: [other.id] }]);
    expect(status()).toMatchObject({ logged: 1, waiting: 0 });
  });
});

describe('when Twenty fails', () => {
  it('writes everything, once, after an hour without it', async () => {
    await open();
    world.twenty.trouble = () => ({ status: 503 });
    for (let i = 0; i < 5; i++) {
      const phone = `3460010020${i}`;
      world.yapyeti.add({ at: START + i * MINUTE, phone, text: `from ${i}` });
      receiveCall(START + i * MINUTE, phone);
    }
    await world.live(100 * MINUTE);
    expect(status()).toMatchObject({ logged: 0, waiting: 10, problems: { crm: 'Twenty answered 503' } });
    expect(world.twenty.requests.length).toBeLessThan(60);

    world.twenty.trouble = undefined;
    await world.live(30 * MINUTE);
    expect(status()).toMatchObject({ logged: 10, waiting: 0, problems: { crm: null } });
    expect(people()).toHaveLength(5);
    expect(conversations()).toHaveLength(5);
    expect(calls()).toHaveLength(5);
  });

  it('writes a lot at once, and leaves requests for the others', async () => {
    await open();
    for (let i = 0; i < 60; i++) world.yapyeti.add({ at: START, phone: String(34600100200 + i) });
    await world.live(HOUR);
    expect(status()).toMatchObject({ logged: 60, waiting: 0 });
    const times = world.twenty.requests.map(({ at }) => at);
    for (const at of times)
      expect(times.filter((one) => one > at - MINUTE && one <= at).length).toBeLessThanOrEqual(60);
  });

  it('goes on alone when the others used all the requests', async () => {
    await open();
    for (let i = 0; i < 5; i++) receiveCall(START, String(34600100200 + i));
    let left = 7;
    world.twenty.trouble = () => (left-- > 0 ? undefined : { status: 429, headers: { 'retry-after': '40' } });
    await world.live(10 * MINUTE);
    expect(status().problems.crm).toBe('Twenty answered 429');
    world.twenty.trouble = undefined;
    await world.live(HOUR);
    expect(people()).toHaveLength(5);
    expect(calls()).toHaveLength(5);
    for (const call of calls()) expect(call.people).toHaveLength(1);
  });

  it('does not leave YapYeti without reading for longer because Twenty goes slowly', async () => {
    await open();
    const { connector } = world;
    // A clock that only moves here: what this computer takes does not count.
    let at = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => at);
    try {
      const pauses: number[] = [];
      // It also rests after each page that it reads, which here is nothing, and then goes on.
      connector.sleep = async (ms: number) => {
        if (ms) pauses.push(ms);
        if (ms >= connector.settings.pollMs) connector.stop();
      };
      const asked = vi.spyOn(connector.reader.lock, 'run');
      // Twenty takes a minute to answer what is being written, and what was read waits for it.
      const written = connector.lock.run(async () => {
        await vi.waitFor(() => expect(asked).toHaveBeenCalled());
        at += MINUTE;
      });
      await Promise.all([written, connector.keepReading()]);
      expect(pauses).toEqual([connector.settings.pollMs]);
    } finally {
      clock.mockRestore();
    }
  });

  it.each([
    ['the limit of requests, with its time', { status: 429, headers: { 'retry-after': '40' } }, 40_000],
    ['the limit of requests, without it', { status: 429 }, MINUTE],
    ['a plan that is used up', ANSWERS.usedUp, HOUR],
  ])('waits what it has to with %s', async (_name, answer, expected) => {
    await open();
    receiveCall();
    world.twenty.trouble = () => answer;
    world.pass(MINUTE);
    await world.work();
    expect(world.twenty.requests).toHaveLength(1);
    expect(world.connector.writer.pausedUntil - world.now()).toBe(expected);
  });

  it('says why, with the codes of Twenty and never with its message', async () => {
    await open();
    receiveCall();
    world.twenty.trouble = ({ method }) =>
      method === 'POST'
        ? {
            status: 400,
            body: { error: 'BadRequestException', messages: [`Invalid ${PHONE} of Ana`], code: 'SOME_CODE' },
          }
        : undefined;
    await world.live(10 * MINUTE);
    expect(status().errors).toMatchObject([{ error: 'Twenty answered 400 SOME_CODE BadRequestException' }]);
    expect(world.logs.join('\n')).not.toMatch(/600100200|Ana/);
  });

  it.each([
    ['a key that expired', ANSWERS.expiredKey, 'Twenty answered 401 UNAUTHENTICATED'],
    ['a key without permission', ANSWERS.noPermission, 'Twenty answered 403 PERMISSION_DENIED PermissionsException'],
  ])('waits with %s, and says so', async (_name, answer, said) => {
    await open();
    receiveCall();
    world.twenty.trouble = () => answer;
    await world.live(20 * MINUTE);
    expect(world.twenty.requests.length).toBeLessThanOrEqual(5);
    expect(status().problems.crm).toBe(said);
    world.twenty.trouble = undefined;
    await world.live(10 * MINUTE);
    expect(calls()).toHaveLength(1);
  });

  it.each([
    ['its own page', { status: 200, body: '<!doctype html>' }],
    ['an answer without the people', { status: 200, body: { data: {} } }],
  ])('does not take %s for a person who is not there', async (_name, answer) => {
    await open();
    world.twenty.addPerson('Ana', `+${PHONE}`);
    receiveCall();
    world.twenty.trouble = ({ method }) => (method === 'GET' ? answer : undefined);
    await world.live(20 * MINUTE);
    expect(world.twenty.creates('people')).toBe(0);
    world.twenty.trouble = undefined;
    await world.live(20 * MINUTE);
    expect(people()).toHaveLength(1);
    expect(calls()).toHaveLength(1);
  });

  it('looks for the person again if somebody sent them to the bin', async () => {
    await open();
    receiveCall();
    await world.live(5 * MINUTE);
    const [first] = people();
    world.twenty.trash('people', first.id);
    receiveCall(START + 5 * MINUTE);
    await world.live(20 * MINUTE);
    expect(people()).toHaveLength(1);
    expect(calls().map(({ people: [id] }) => id)).toEqual([first.id, people()[0].id]);
  });

  it('does not create the person again for a call that comes before Twenty can find them', async () => {
    await open({ readLagMs: 20_000 });
    for (const phone of [PHONE, '34600100300', PHONE]) receiveCall(START, phone);
    await world.live(30 * MINUTE);
    expect(people()).toHaveLength(2);
    expect(calls()).toHaveLength(3);
  });
});

describe('whose it is in Twenty', () => {
  it.each([
    ['in the main number', ['+34600100200']],
    ['in another of their numbers', ['+34600100999', '+34910000000', '+34600100200']],
  ])('uses the person who has it %s', async (_name, numbers) => {
    await open();
    const { id } = world.twenty.addPerson('Ana', ...numbers);
    receiveCall();
    await world.live(5 * MINUTE);
    expect(calls()).toMatchObject([{ people: [id] }]);
    expect(world.twenty.creates('people')).toBe(0);
  });

  it('does not take the same number of another country for theirs', async () => {
    await open();
    const { id } = world.twenty.addPerson('Someone else', '+1600100200');
    receiveCall();
    await world.live(5 * MINUTE);
    expect(people()).toHaveLength(2);
    expect(calls()[0].people).not.toContain(id);
  });

  it.each([
    ['5215512345678', '+525512345678'],
    ['5511987654321', '+551187654321'],
  ])('finds and creates %s, which can be written in two ways', async (phone, other) => {
    await open();
    receiveCall(START, phone);
    await world.live(5 * MINUTE);
    expect(calls()).toHaveLength(1);
    await close();

    await open();
    const { id } = world.twenty.addPerson('Ana', other);
    receiveCall(START, phone);
    await world.live(5 * MINUTE);
    expect(calls()).toMatchObject([{ people: [id] }]);
  });

  it('leaves two people with the same number for somebody to choose, and then goes on', async () => {
    await open();
    world.twenty.addPerson('Ana', `+${PHONE}`);
    const second = world.twenty.addPerson('Ana at work', '+34600100999', `+${PHONE}`);
    receiveCall();
    await world.live(3 * HOUR, 5 * MINUTE);
    expect(calls()).toEqual([]);
    expect(people()).toHaveLength(2);
    expect(world.connector.waiting()).toMatchObject([
      { phone: PHONE, waiting: 1, candidates: [{ name: 'Ana' }, { id: second.id, name: 'Ana at work' }] },
    ]);
    expect(world.logs.join('\n')).not.toContain(PHONE);

    await world.connector.decide({ phone: PHONE, contactId: second.id });
    await world.live(5 * MINUTE);
    expect(calls()).toMatchObject([{ people: [second.id] }]);
  });

  it('reads all the pages of the people who are found', async () => {
    await open();
    // The digits are inside numbers of other people, which are not theirs.
    for (let i = 0; i < 250; i++) world.twenty.addPerson(`Other ${i}`, `+1${PHONE.slice(2)}${i % 10}`);
    const { id } = world.twenty.addPerson('Ana', `+${PHONE}`);
    receiveCall();
    await world.live(5 * MINUTE);
    expect(calls()).toMatchObject([{ people: [id] }]);
  });
});

describe('a role that cannot do everything', () => {
  it('goes on with the others if it cannot destroy, and says so', async () => {
    await open();
    receiveCall();
    await world.live(5 * MINUTE);
    world.twenty.trouble = ({ method }) => (method === 'DELETE' ? ANSWERS.noPermission : undefined);
    await world.connector.erase({ phone: PHONE });
    receiveCall(world.now(), '34600100300');
    await world.live(10 * MINUTE);
    expect(calls()).toHaveLength(2);
    expect(status()).toMatchObject({ waiting: 0, toRemove: 1 });
    expect(world.logs.join('\n')).toContain('the role of this key cannot destroy notes');

    world.twenty.trouble = undefined;
    await world.live(DAY, 10 * MINUTE);
    expect(calls()).toHaveLength(1);
    expect(status()).toMatchObject({ toRemove: 0 });
  });

  it('does not create the same person again and again if it cannot read them', async () => {
    await open();
    receiveCall();
    world.twenty.trouble = (request) => {
      if (isPost('people')(request)) return { ...ANSWERS.unread, isDone: true };
      return request.path === '/rest/people' ? { status: 200, body: { data: { people: [] } } } : undefined;
    };
    await world.live(DAY, 10 * MINUTE);
    expect(world.twenty.creates('people')).toBe(1);
    expect(status().problems.crm).toContain('cannot read the people that it creates');
    await expect(world.connector.erase({ phone: PHONE })).resolves.toMatchObject({ mayRemain: true });
  });

  it('links a note that it cannot read', async () => {
    await open();
    receiveCall();
    world.twenty.trouble = (request) => (isPost('notes')(request) ? { ...ANSWERS.unread, isDone: true } : undefined);
    await world.live(5 * MINUTE);
    expect(calls()).toMatchObject([{ people: [people()[0].id] }]);
    expect(status()).toMatchObject({ logged: 1, waiting: 0 });
  });

  it('says that a person can remain if Twenty failed right after it created them', async () => {
    await open();
    receiveCall();
    let failures = 0;
    world.twenty.trouble = (request) =>
      isPost('people')(request) && !failures++
        ? {
            status: 400,
            isDone: true,
            body: { statusCode: 400, error: 'TypeError', messages: ['x is not a function'] },
          }
        : undefined;
    await world.live(HOUR);
    expect(people()).toHaveLength(1);
    expect(calls()).toHaveLength(1);
    await expect(world.connector.erase({ phone: PHONE, contact: true })).resolves.toMatchObject({ mayRemain: true });
  });
});

describe('to erase a person of Twenty', () => {
  const logSome = async () => {
    await open();
    world.yapyeti.add({ at: START, phone: PHONE, text: 'a secret of mine' });
    receiveCall();
    receiveCall(START, '34600100300');
    await world.live(HOUR);
  };

  it('deletes what was logged for ever, and not to the bin, and does not log it again', async () => {
    await logSome();
    await world.connector.erase({ phone: PHONE });
    await world.live(5 * MINUTE);
    expect(world.twenty.tables.notes.size).toBe(1);
    expect(people()).toHaveLength(2);
    await world.restart();
    await world.live(2 * DAY, HOUR);
    expect(conversations()).toEqual([]);
    expect(calls()).toHaveLength(1);
  });

  it('deletes also what somebody sent to the bin', async () => {
    await logSome();
    for (const { id } of notes()) world.twenty.trash('notes', id);
    await world.connector.erase({ phone: PHONE });
    await world.live(5 * MINUTE);
    expect(world.twenty.tables.notes.size).toBe(1);
  });

  it('deletes what the timeline kept of a note that somebody edited, and nothing of the others', async () => {
    await logSome();
    const [who] = conversations()[0].people;
    const own = notes().filter(({ people: [of] }) => of === who);
    expect(own).toHaveLength(2);
    // A title that is the same for everybody is all that the connector leaves in it.
    const titles = world.twenty.lines().map(({ linkedRecordCachedName }) => linkedRecordCachedName);
    expect(new Set(titles)).toEqual(new Set(['', 'WhatsApp conversation', 'WhatsApp call, incoming']));
    for (const { id, title } of own) {
      world.twenty.edit(id, { bodyV2: { markdown: 'without it' } });
      world.twenty.edit(id, { title: `${title}, a secret`, bodyV2: { markdown: 'without it' } });
    }
    expect(JSON.stringify(world.twenty.lines())).toContain('a secret of mine');

    await world.connector.erase({ phone: PHONE });
    await world.live(5 * MINUTE);
    expect(status()).toMatchObject({ toRemove: 0 });
    // The two that are of somebody who was created, and the ones of the call of the other one.
    const [other] = notes();
    expect(world.twenty.lines()).toHaveLength(4);
    expect(JSON.stringify(world.twenty.lines())).not.toMatch(/secret|without it/);
    expect(world.twenty.lines().filter(({ linkedRecordId }) => linkedRecordId)).toMatchObject([
      { linkedRecordId: other.id },
    ]);
  });

  it('says that Twenty can keep what a note said, if somebody edited it and deleted it for ever before', async () => {
    await logSome();
    const [{ id }] = conversations();
    world.twenty.edit(id, { bodyV2: { markdown: 'without it' } });
    world.twenty.destroy('notes', id);
    await world.connector.erase({ phone: PHONE });
    await world.live(5 * MINUTE);
    expect(status()).toMatchObject({ toRemove: 0, textMayRemain: 1 });
    expect(JSON.stringify(world.twenty.lines())).toContain('a secret of mine');
    // Of the call, which was still there, it says nothing.
    expect(world.logs.filter((line) => line.includes('A note was already gone from Twenty'))).toHaveLength(1);
  });

  it('does not stop what is to be written if what is to be removed fails again and again', async () => {
    await logSome();
    world.twenty.trouble = ({ method, path }) =>
      method === 'DELETE' && path === '/rest/timelineActivities' ? { status: 500 } : undefined;
    await world.connector.erase({ phone: PHONE });
    await world.live(HOUR);
    receiveCall(world.now(), '34600100400');
    receiveCall(world.now(), '34600100500');
    await world.live(HOUR);
    expect(calls()).toHaveLength(4);
    expect(status()).toMatchObject({ toRemove: 2 });

    world.twenty.trouble = undefined;
    await world.live(HOUR);
    expect(status()).toMatchObject({ toRemove: 0 });
  });

  it('goes on with the others if the role cannot read the links of a note that seems gone', async () => {
    await logSome();
    for (const { id } of notes()) world.twenty.hidden.add(id);
    world.twenty.roles.set(TWENTY_KEY, (method, type) => method !== 'GET' || type !== 'noteTargets');
    await world.connector.erase({ phone: PHONE });
    await world.live(HOUR);
    expect(status()).toMatchObject({ toRemove: 2, problems: { crm: null } });
    expect(world.logs.join('\n')).toContain('the role of this key cannot read the links of the notes');
  });

  it('deletes also the line that Twenty writes when the note is already gone', async () => {
    await logSome();
    const [{ id }] = conversations();
    world.twenty.trouble = ({ method, path }) => {
      if (method === 'DELETE' && path === `/rest/notes/${id}`)
        world.twenty.tables.timelineActivities.set('late', {
          ...{ id: 'late', createdAt: world.now(), deletedAt: null },
          ...{ linkedRecordId: id, linkedRecordCachedName: 'a secret' },
        });
      return undefined;
    };
    await world.connector.erase({ phone: PHONE });
    await world.live(5 * MINUTE);
    expect(world.twenty.tables.timelineActivities.has('late')).toBe(false);
  });

  it('does not believe that the timeline is deleted if Twenty does not say so', async () => {
    await logSome();
    world.twenty.trouble = ({ method, path }) =>
      method === 'DELETE' && path === '/rest/timelineActivities' ? { status: 200, body: { data: {} } } : undefined;
    await world.connector.erase({ phone: PHONE });
    await world.live(HOUR);
    expect(status()).toMatchObject({ toRemove: 2 });
    expect(world.twenty.tables.notes.size).toBe(3);
    expect(world.logs.join('\n')).toContain('Twenty did not say what it deleted of the timeline of a note');
  });

  it.each([
    ['only the timeline was left', '/rest/timelineActivities', { status: 503 }, 0],
    ['it is not known who destroyed the note', '/rest/notes/', { status: 504, isDone: true }, 1],
  ] as const)(
    'goes on after a cut, and in doubt says that something can remain: %s',
    async (...[, where, trouble, left]) => {
      await logSome();
      let isCut = false;
      world.twenty.trouble = ({ method, path, query }) => {
        const isLinked = query.get('filter')?.includes('linkedRecordId') ?? true;
        if (method !== 'DELETE' || !path.startsWith(where) || !isLinked || isCut) return undefined;
        isCut = true;
        return trouble;
      };
      await world.connector.erase({ phone: PHONE });
      await world.live(HOUR);
      expect(isCut).toBe(true);
      expect(status()).toMatchObject({ toRemove: 0, textMayRemain: left });
      expect(world.twenty.lines()).toHaveLength(4);
      expect(world.logs.filter((line) => line.includes('already gone from Twenty'))).toHaveLength(left);
    },
  );

  it('says it also of a note that Twenty never confirmed', async () => {
    await open();
    world.twenty.trouble = ({ method, path }) =>
      method === 'POST' && path === '/rest/noteTargets' ? { status: 400, body: {} } : undefined;
    receiveCall();
    await world.live(HOUR);
    const [{ id }] = calls();
    world.twenty.edit(id, { bodyV2: { markdown: 'without it' } });
    world.twenty.destroy('notes', id);
    await world.connector.erase({ phone: PHONE });
    await world.live(HOUR);
    expect(status()).toMatchObject({ toRemove: 0 });
    expect(world.logs.filter((line) => line.includes('A note was already gone from Twenty'))).toHaveLength(1);
  });

  it('erases a person also while what is to be written fails again and again', async () => {
    await logSome();
    let isRefused = false;
    world.twenty.trouble = ({ method, path }) => {
      if (method === 'POST') return { status: 503 };
      if (method !== 'DELETE' || path !== '/rest/timelineActivities' || isRefused) return undefined;
      isRefused = true;
      return { status: 503 };
    };
    for (let i = 0; i < 30; i++) receiveCall(world.now(), `346001004${String(i).padStart(2, '0')}`);
    await world.live(20 * MINUTE);
    await world.connector.erase({ phone: PHONE });
    await world.live(HOUR);
    expect(status()).toMatchObject({ toRemove: 0 });
    expect(status().waiting).toBeGreaterThan(0);
  });

  it.each([
    ['cannot see the notes', (_method: string, type: Type) => type !== 'notes', 'destroy notes'],
    [
      'cannot destroy the timeline',
      (method: string, type: Type) => method !== 'DELETE' || type !== 'timelineActivities',
      'destroy notes with their timeline (timelineActivities), and what it keeps is still in Twenty',
    ],
  ])('leaves the notes and says so if the role %s, and goes on when it can', async (_name, can, said) => {
    await logSome();
    world.twenty.roles.set(TWENTY_KEY, can);
    await world.connector.erase({ phone: PHONE });
    await world.live(HOUR);
    expect(world.twenty.tables.notes.size).toBe(3);
    expect(status()).toMatchObject({ toRemove: 2 });
    expect(world.logs.join('\n')).toContain(`the role of this key cannot ${said}`);

    world.twenty.roles.set(TWENTY_KEY, () => true);
    await world.live(DAY, 10 * MINUTE);
    expect(status()).toMatchObject({ toRemove: 0 });
    expect(world.twenty.tables.notes.size).toBe(1);
  });

  it('says that something can remain of a hidden note that has no links', async () => {
    await logSome();
    for (const { id } of notes()) world.twenty.hidden.add(id);
    world.twenty.tables.noteTargets.clear();
    await world.connector.erase({ phone: PHONE });
    await world.live(HOUR);
    expect(world.twenty.tables.notes.size).toBe(3);
    expect(status()).toMatchObject({ toRemove: 0, textMayRemain: 2 });
    expect(world.logs.filter((line) => line.includes('already gone from Twenty'))).toHaveLength(2);
  });

  it('counts once a note whose removal could not be written down and is tried again', async () => {
    await logSome();
    for (const { id } of notes()) world.twenty.hidden.add(id);
    world.twenty.tables.noteTargets.clear();
    const { db } = world.connector.store;
    db.exec(`CREATE TRIGGER full BEFORE DELETE ON removals BEGIN SELECT RAISE(ABORT, 'full'); END`);
    await world.connector.erase({ phone: PHONE });
    await world.live(HOUR);
    expect(status()).toMatchObject({ toRemove: 2, textMayRemain: 0 });

    db.exec('DROP TRIGGER full');
    await world.live(DAY, 10 * MINUTE);
    expect(status()).toMatchObject({ toRemove: 0, textMayRemain: 2 });
  });

  it('does not take for deleted a note that a rule hides from the key', async () => {
    await logSome();
    for (const { id } of notes()) world.twenty.hidden.add(id);
    await world.connector.erase({ phone: PHONE });
    await world.live(HOUR);
    expect(world.twenty.tables.notes.size).toBe(3);
    expect(status()).toMatchObject({ toRemove: 2 });
    expect(world.logs.join('\n')).toContain('A note is still in Twenty, and the role of this key cannot see it');

    world.twenty.hidden.clear();
    await world.live(DAY, 10 * MINUTE);
    expect(status()).toMatchObject({ toRemove: 0 });
    expect(world.twenty.tables.notes.size).toBe(1);
  });

  it('deletes the person if it is asked for and the connector created them, and never another', async () => {
    await logSome();
    await world.connector.erase({ phone: PHONE, contact: true });
    await world.live(5 * MINUTE);
    expect(people().map(({ name }) => name.firstName)).toEqual(['WhatsApp +34600100300']);
    expect(status()).toMatchObject({ toRemove: 0 });
    await close();

    await open();
    world.twenty.addPerson('Ana', `+${PHONE}`);
    receiveCall();
    await world.live(5 * MINUTE);
    // Nothing remains that is of the connector.
    await expect(world.connector.erase({ phone: PHONE, contact: true })).resolves.toMatchObject({ mayRemain: false });
    await world.live(5 * MINUTE);
    expect(notes()).toEqual([]);
    expect(people()).toHaveLength(1);
  });

  it('keeps the person who wrote again before they were taken out, and takes them out the next time', async () => {
    await open();
    receiveCall();
    await world.live(5 * MINUTE);
    const [own] = people();
    world.twenty.trouble = ({ method }) => (method === 'DELETE' ? ANSWERS.noPermission : undefined);
    await world.connector.erase({ phone: PHONE, contact: true });
    await world.live(5 * MINUTE);
    receiveCall(world.now());
    await world.live(5 * MINUTE);
    world.twenty.trouble = undefined;
    await world.live(DAY, 10 * MINUTE);
    expect(status()).toMatchObject({ toRemove: 0 });
    expect(people()).toMatchObject([{ id: own.id }]);
    expect(calls()).toMatchObject([{ people: [own.id] }]);

    await world.connector.erase({ phone: PHONE, contact: true });
    await world.live(5 * MINUTE);
    expect([notes(), people()]).toEqual([[], []]);
  });
});

describe('what must not be lost, or said to be gone, in Twenty', () => {
  it('a person that somebody joined with the one of the connector can come back from the bin', async () => {
    await open();
    receiveCall();
    await world.live(5 * MINUTE);
    const [own] = people();
    const other = world.twenty.addPerson('Ana', '+34600100999');
    world.twenty.merge(other.id, own.id);
    // Their notes are gone for ever. The person is not, and whoever asked has to know.
    const erased = await world.connector.erase({ phone: PHONE, contact: true });
    expect(erased).toEqual({ known: true, toRemove: 2, mayRemain: true });
    await world.live(5 * MINUTE);
    expect(people()).toEqual([]);
    expect(world.twenty.tables.people.get(own.id)).toMatchObject({ deletedAt: expect.any(Number) });
  });

  it('a person that was created without an answer, and is now one of several', async () => {
    await open();
    receiveCall();
    world.twenty.trouble = (request) => (isPost('people')(request) ? { status: 504, isDone: true } : undefined);
    await world.live(MINUTE + 30_000);
    expect(people()).toHaveLength(1);
    world.twenty.trouble = undefined;
    world.twenty.addPerson('Ana', `+${PHONE}`);
    await world.live(10 * MINUTE);
    expect(world.connector.waiting()).toHaveLength(1);
    await expect(world.connector.erase({ phone: PHONE, contact: true })).resolves.toMatchObject({ mayRemain: true });
  });

  it('a person that may have been created before somebody chose another one', async () => {
    await open();
    receiveCall();
    world.twenty.trouble = (request) => (isPost('people')(request) ? { status: 504, isDone: true } : undefined);
    await world.live(MINUTE + 30_000);
    expect(people()).toHaveLength(1);
    world.twenty.trouble = undefined;
    const ana = world.twenty.addPerson('Ana', '+34600100999');
    await world.connector.decide({ phone: PHONE, contactId: ana.id });
    await world.live(5 * MINUTE);
    expect(calls()).toMatchObject([{ people: [ana.id] }]);
    await expect(world.connector.erase({ phone: PHONE, contact: true })).resolves.toMatchObject({ mayRemain: true });
  });

  it('what is to be erased, when the 404 is of a proxy and not of Twenty', async () => {
    await open();
    receiveCall();
    await world.live(5 * MINUTE);
    world.twenty.trouble = () => NOT_OF_TWENTY;
    await world.connector.erase({ phone: PHONE, contact: true });
    await world.live(HOUR);
    expect(status()).toMatchObject({ toRemove: 2, problems: { crm: 'Twenty answered 404' } });

    world.twenty.trouble = undefined;
    await world.live(HOUR);
    expect(status()).toMatchObject({ toRemove: 0 });
    expect([notes(), people()]).toEqual([[], []]);
  });

  it('who somebody chose, when the 404 is of a proxy and not of Twenty', async () => {
    await open();
    world.twenty.trouble = () => NOT_OF_TWENTY;
    receiveCall();
    await world.live(5 * MINUTE);
    const ana = world.twenty.addPerson('Ana', '+34600100999');
    await world.connector.decide({ phone: PHONE, contactId: ana.id });
    world.twenty.trouble = ({ path }) => (path.startsWith('/rest/people/') ? NOT_OF_TWENTY : undefined);
    await world.live(HOUR);
    expect(notes()).toEqual([]);

    world.twenty.trouble = undefined;
    await world.live(HOUR);
    expect(calls()).toMatchObject([{ people: [ana.id] }]);
    expect(people()).toHaveLength(1);
  });

  it('nobody is created if the list of the people with a number does not end', async () => {
    await open();
    const body = { data: { people: [] }, pageInfo: { hasNextPage: true, endCursor: 'again' } };
    world.twenty.trouble = ({ method, path }) =>
      method === 'GET' && path === '/rest/people' ? { status: 200, body } : undefined;
    receiveCall();
    await world.live(HOUR);
    expect(people()).toEqual([]);
    expect(status()).toMatchObject({ waiting: 1 });
  });

  it('nothing is written in an old one, which links the notes in another way', async () => {
    await open();
    world.twenty.trouble = ({ path }) =>
      path === '/rest/noteTargets' ? { status: 400, body: { error: 'BadRequestException' } } : undefined;
    receiveCall();
    await world.live(HOUR);
    expect([notes(), people()]).toEqual([[], []]);
    expect(status()).toMatchObject({ waiting: 1 });

    world.twenty.trouble = undefined;
    await world.live(DAY, 10 * MINUTE);
    expect(calls()).toMatchObject([{ people: [people()[0].id] }]);
  });

  it('nothing is written in an old one either when somebody chose the person', async () => {
    await open();
    world.twenty.trouble = ({ path }) =>
      path === '/rest/noteTargets' ? { status: 400, body: { error: 'BadRequestException' } } : undefined;
    receiveCall();
    await world.live(5 * MINUTE);
    const ana = world.twenty.addPerson('Ana', '+34600100999');
    await world.connector.decide({ phone: PHONE, contactId: ana.id });
    await world.live(HOUR);
    expect(notes()).toEqual([]);

    world.twenty.trouble = undefined;
    await world.live(DAY, 10 * MINUTE);
    expect(calls()).toMatchObject([{ people: [ana.id] }]);
  });
});

describe('the key and the address of Twenty', () => {
  it.each([400, 401, 429, 500])('the key does not appear anywhere with a %i', async (code) => {
    await open();
    receiveCall();
    const body = { error: TWENTY_KEY, code: 'x', messages: [`Bearer ${TWENTY_KEY}`] };
    world.twenty.trouble = () => ({ status: code, body });
    await world.live(10 * MINUTE);
    const tables = ['entries', 'people', 'meta'].map((table) => world.connector.store.all(`SELECT * FROM ${table}`));
    const all = JSON.stringify([world.logs, status(), tables]);
    expect(all).toContain(`Twenty answered ${code}`);
    expect(all).not.toContain(TWENTY_KEY);
    expect(all).not.toContain(TWENTY_KEY.split('.')[1]);
  });

  it('does not use what it remembers of a workspace with the key of another one', async () => {
    await open();
    receiveCall();
    await world.live(5 * MINUTE);
    expect(world.connector.store.meta('account')).toBe(WORKSPACE);
    const before = world.twenty.requests.length;
    await world.restart({ TWENTY_API_KEY: twentyKeyOf('30303030-1c25-4d02-bf25-6aeccf7ea419') });
    receiveCall(START + 5 * MINUTE);
    await world.live(5 * MINUTE);
    expect(world.twenty.requests).toHaveLength(before);
    expect(status().problems.crm).toMatch(/another account/);
  });

  it('works with a key that is not a JWT, without knowing its workspace', async () => {
    const adapter = twenty({ token: 'not-a-jwt', url: 'https://twenty.example.com' });
    await expect(adapter.accountId()).resolves.toBeUndefined();
  });

  const read = (more: Record<string, string>) => readCrm({ CRM: 'twenty', TWENTY_API_KEY: TWENTY_KEY, ...more });

  it.each([
    [{ TWENTY_API_KEY: '' }, 'TWENTY_API_KEY is missing'],
    [{ TWENTY_URL: 'https://10.0.0.5:3000' }, 'OUTBOUND_ALLOWED_HOSTS'],
    [{ TWENTY_URL: 'http://twenty.example.com' }, 'https://'],
    [{ TWENTY_URL: 'http://twenty:3000', OUTBOUND_ALLOWED_HOSTS: 'other:3000' }, 'https://'],
    [{ TWENTY_APP_URL: 'javascript:alert(1)' }, 'TWENTY_APP_URL'],
  ])('the settings that are wrong say which one: %j', (more, said) => expect(read(more)).rejects.toThrow(said));

  it('goes to a Twenty of the internal network only if its host and port are allowed', async () => {
    const server = await startTwenty(TWENTY_KEY);
    try {
      const person = { phone: PHONE };
      const closed = twenty({ token: TWENTY_KEY, url: server.url });
      const error = await closed.findOrCreateContact(person).catch((thrown) => thrown);
      expect(error).toBeInstanceOf(CrmError);
      expect(error).toMatchObject({ reason: 'key', message: 'Twenty: The address has to be https://' });
      expect(server.requests).toEqual([]);

      const { create } = await read({ TWENTY_URL: server.url, OUTBOUND_ALLOWED_HOSTS: server.host });
      await expect(create().findOrCreateContact(person)).resolves.toMatchObject({ contact: { created: true } });
    } finally {
      await server.stop();
    }
  });

  it.each([
    ['the one that it was told', { TWENTY_APP_URL: 'https://crm.example.com/' }, 'https://crm.example.com'],
    ['nothing, if it only knows an address of the internal network', {}, null],
  ])('gives the address of the record with %s', async (_name, env, address) => {
    await open({ env });
    receiveCall();
    await world.live(5 * MINUTE);
    const [{ id }] = people();
    const url = address && `${address}/object/person/${id}`;
    await expect(world.connector.recordUrl({ phone: PHONE })).resolves.toEqual({ url });
  });

  it('checks what it can read, and says that an old Twenty has other links', async () => {
    await open();
    world.twenty.trouble = ({ path }) =>
      path === '/rest/noteTargets' ? { status: 400, body: { error: 'BadRequestException' } } : undefined;
    const { create } = await read({ TWENTY_URL: world.twenty.url, OUTBOUND_ALLOWED_HOSTS: world.twenty.host });
    await expect(create({ sleep: async () => undefined }).check()).resolves.toEqual([
      { what: 'read the people', problem: undefined },
      { what: 'read the notes', problem: undefined },
      { what: 'read the links between notes and people', problem: 'Twenty answered 400 BadRequestException' },
    ]);
    expect(world.twenty.requests.every(({ method }) => method === 'GET')).toBe(true);
  });
});
