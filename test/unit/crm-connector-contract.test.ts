import { readdirSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { hubspot } from '../../tools/crm-connector/src/adapters/hubspot.mjs';
import { twenty } from '../../tools/crm-connector/src/adapters/twenty.mjs';
import { webhook } from '../../tools/crm-connector/src/adapters/webhook.mjs';
import type { Adapter, Call, Contact, Conversation } from '../../tools/crm-connector/src/contract.mjs';
import { CrmError } from '../../tools/crm-connector/src/contract.mjs';
import { startHubSpot } from '../fixtures/fake-hubspot';
import { startTwenty } from '../fixtures/fake-twenty';
import { startReceiver } from '../fixtures/notice-receiver';

/** What every adapter of the CRM connector has to do. A new one adds itself to `ADAPTERS`, and passes all of it. */

const SECRET = 'secret-of-the-crm-only-for-tests';
const PERSON = { phone: '34600100200', name: 'Ana', homeCode: '34' };
const at = Date.parse('2026-03-10T10:00:00Z');

const conversation = (ref: string): Conversation => ({
  ref,
  instance: 'support',
  title: 'WhatsApp conversation',
  lines: ['10 Mar 2026', '', '10:00 Ana: Hello', '', `Ref. ${ref}`],
  startedAt: at,
  endedAt: at + 60_000,
  received: 1,
  sent: 0,
});

const call = (ref: string): Call => ({
  ref,
  instance: 'support',
  title: 'WhatsApp call, incoming',
  lines: ['10 Mar 2026', 'Answered, 1 min 5 s', '', `Ref. ${ref}`],
  startedAt: at,
  endedAt: at + 65_000,
  direction: 'incoming',
  outcome: 'answered',
  durationMs: 65_000,
  ownNumber: '34600000001',
});

type Bench = {
  adapter: Adapter;
  /** The same adapter, that does not wait long for an answer. */
  hasty: Adapter;
  /** The same adapter without permission for the internal network. */
  outside: Adapter;
  /** The references that whoever looks at the CRM sees, with the repeated ones. */
  seen(): string[];
  /** No answer arrives to what is written from now on. */
  loseAnswer(isDone: boolean): void;
  answer(status: number): void;
  /** Whether the CRM still has the contact, or was never told to take it out. */
  has(contactId: string): boolean;
  /** How many times something was asked to be written, whatever it was. */
  writes(): number;
  stop(): Promise<void>;
};

const ADAPTERS: Record<string, () => Promise<Bench>> = {
  async hubspot() {
    const server = await startHubSpot(SECRET, { limits: false });
    const options = { token: SECRET, url: server.url, sleep: async () => undefined };
    const allowed = { ...options, allowedHosts: [server.host] };
    const isWrite = ({ method, path }) => method === 'POST' && /(communications|calls|contacts)$/.test(path);
    return {
      adapter: hubspot(allowed),
      hasty: hubspot({ ...allowed, timeoutMs: 300 }),
      outside: hubspot(options),
      seen: () =>
        [...server.logged.communications, ...server.logged.calls].map(
          ({ properties }) => /yy-\w+$/.exec(properties.hs_communication_body ?? properties.hs_call_body)[0],
        ),
      loseAnswer: (isDone) =>
        (server.trouble = (request) => (isWrite(request) ? (isDone ? 'lost' : 'ignored') : undefined)),
      answer: (status) =>
        (server.trouble = status
          ? () => ({ status, body: { message: SECRET, category: SECRET, correlationId: SECRET } })
          : undefined),
      has: (contactId) => server.contacts.has(contactId),
      writes: () => server.requests.filter(({ method, path }) => method !== 'GET' && !path.endsWith('/search')).length,
      stop: server.stop,
    };
  },

  async twenty() {
    const server = await startTwenty(SECRET, { limits: false });
    const options = { token: SECRET, url: server.url, sleep: async () => undefined };
    const allowed = { ...options, allowedHosts: [server.host] };
    return {
      adapter: twenty(allowed),
      hasty: twenty({ ...allowed, timeoutMs: 300 }),
      outside: twenty(options),
      // A note that is not linked to anybody is in Twenty, but nobody sees it in the person.
      seen: () =>
        server.notes().flatMap(({ text, people }) => {
          const ref = /yy-\w+$/.exec(text)[0];
          return people.length ? people.map(() => ref) : [`${ref}, of nobody`];
        }),
      loseAnswer: (isDone) =>
        (server.trouble = ({ method }) => (method === 'POST' ? (isDone ? 'lost' : 'ignored') : undefined)),
      answer: (status) =>
        (server.trouble = status
          ? () => ({ status, body: { messages: [SECRET], error: SECRET, code: SECRET } })
          : undefined),
      has: (contactId) => server.people().some(({ id }) => id === contactId),
      writes: () => server.requests.filter(({ method }) => method !== 'GET').length,
      stop: server.stop,
    };
  },

  async webhook() {
    const server = await startReceiver();
    const options = { url: server.url, secret: SECRET };
    const allowed = { ...options, allowedHosts: [server.host] };
    const isEntry = ({ type }) => type !== 'removed';
    const removed = () => [...server.notices.values()].map((notice) => notice.removed?.id);
    return {
      adapter: webhook(allowed),
      hasty: webhook({ ...allowed, timeoutMs: 300 }),
      outside: webhook(options),
      seen: () =>
        [...server.notices.values()]
          .filter(isEntry)
          .map(({ id }) => id)
          .filter((id) => !removed().includes(id)),
      loseAnswer: (isDone) => (server.trouble = () => (isDone ? 'lost' : 'ignored')),
      answer: (status) => (server.trouble = status ? () => ({ status }) : undefined),
      has: (contactId) => ![...server.notices.values()].some(({ removed }) => removed?.phone === contactId),
      writes: () => server.requests.length,
      stop: server.stop,
    };
  },
};

it('every adapter that there is passes the contract', () => {
  const files = readdirSync('tools/crm-connector/src/adapters').map((file) => file.replace(/\.mjs$/, ''));
  expect(Object.keys(ADAPTERS).sort()).toEqual(files.sort());
});

describe.each(Object.keys(ADAPTERS))('the contract of a CRM: %s', (name) => {
  let bench: Bench;
  let contact: Contact;

  beforeEach(async () => {
    bench = await ADAPTERS[name]();
    const found = await bench.adapter.findOrCreateContact(PERSON);
    if (!('contact' in found)) throw new Error('A new person has one contact');
    contact = { id: found.contact.id, person: PERSON };
  });
  afterEach(() => bench.stop());

  /** The two that write an entry. */
  const writes = {
    conversation: (ref: string, options?: object, adapter = bench.adapter) =>
      adapter.logConversation(contact, conversation(ref), options),
    call: (ref: string, options?: object, adapter = bench.adapter) => adapter.logCall(contact, call(ref), options),
  };

  it('finds again the contact that it created', async () => {
    const again = await bench.adapter.findOrCreateContact(PERSON);
    expect(again).toMatchObject({ contact: { id: contact.id } });
  });

  it('says its name and its account, without the secret', () => {
    expect(bench.adapter.name).toBe(name);
    expect(bench.adapter.account).toMatch(/^127\.0\.0\.1:\d+$/);
  });

  it('says which account it is, the same every time, or nothing', async () => {
    const account = await bench.adapter.accountId();
    expect(['string', 'undefined']).toContain(typeof account);
    await expect(bench.adapter.accountId()).resolves.toBe(account);
  });

  it('writes the call of somebody whose phone is not known any more', async () => {
    await bench.adapter.logCall({ id: contact.id, person: {} }, call('yy-one'));
    expect(bench.seen()).toEqual(['yy-one']);
  });

  it('gives the address of the record, or nothing', async () => {
    expect(['string', 'undefined']).toContain(typeof (await bench.adapter.recordUrl(contact)));
  });

  describe.each(['conversation', 'call'] as const)('a %s', (kind) => {
    it('is written once, and says its id', async () => {
      const { id } = await writes[kind]('yy-one');
      expect(id).toEqual(expect.any(String));
      expect(bench.seen()).toEqual(['yy-one']);
    });

    it.each([
      ['was written', true],
      ['was not written', false],
    ])('is there once when no answer arrived and it %s', async (_name, isDone) => {
      bench.loseAnswer(isDone);
      const lost = await writes[kind]('yy-one', {}, bench.hasty).catch((error) => error);
      expect(lost).toBeInstanceOf(CrmError);
      expect(lost).toMatchObject({ reason: 'wait', mayBeWritten: true });

      bench.answer(0);
      await expect(writes[kind]('yy-one', { mayExist: true })).resolves.toEqual({ id: expect.any(String) });
      expect(bench.seen()).toEqual(['yy-one']);
    });

    it('is written if the first try did not write it', async () => {
      await writes[kind]('yy-other');
      await writes[kind]('yy-one', { mayExist: true });
      expect(bench.seen().sort()).toEqual(['yy-one', 'yy-other']);
    });

    it.each([
      [401, { reason: 'key', mayBeWritten: false }],
      [403, { reason: 'key', mayBeWritten: false }],
      [429, { reason: 'wait', mayBeWritten: false }],
      [500, { reason: 'wait', mayBeWritten: true }],
      [503, { reason: 'wait', mayBeWritten: true }],
      [400, { reason: 'refused', mayBeWritten: false }],
    ])('says why it was not written with a %i', async (status, expected) => {
      bench.answer(status);
      const error = await writes[kind]('yy-one').catch((thrown) => thrown);
      expect(error).toBeInstanceOf(CrmError);
      expect(error).toMatchObject(expected);
      expect(error.message).toContain(String(status));
      expect(error.message).not.toMatch(/34600100200|Ana|secret-path/);
    });

    it('is taken out by its id, or by its reference if the id was never known', async () => {
      const { id } = await writes[kind]('yy-one');
      await writes[kind]('yy-two');
      await writes[kind]('yy-kept');
      await bench.adapter.removeEntry(contact, { kind, ref: 'yy-one', id });
      await bench.adapter.removeEntry(contact, { kind, ref: 'yy-two' });
      expect(bench.seen()).toEqual(['yy-kept']);
    });

    it('can be taken out when it is no longer there', async () => {
      const { id } = await writes[kind]('yy-one');
      await bench.adapter.removeEntry(contact, { kind, ref: 'yy-one', id });
      await bench.adapter.removeEntry(contact, { kind, ref: 'yy-one', id });
      await bench.adapter.removeEntry(contact, { kind, ref: 'yy-never' });
      expect(bench.seen()).toEqual([]);
    });

    it('does not go to the internal network', async () => {
      const write = kind === 'call' ? bench.outside.logCall : bench.outside.logConversation;
      const entry = kind === 'call' ? call('yy-one') : conversation('yy-one');
      const error = await write(contact, entry as never).catch((thrown) => thrown);
      expect(error).toMatchObject({ reason: 'key', mayBeWritten: false });
      expect(bench.seen()).toEqual([]);
    });
  });

  it('checks what it can do without writing anything', async () => {
    const before = bench.writes();
    const well = await bench.adapter.check();
    expect(well.length).toBeGreaterThan(0);
    for (const one of well) expect(one).toEqual({ what: expect.any(String), problem: undefined });

    bench.answer(401);
    await bench.adapter.check();
    expect(bench.writes()).toBe(before);
  });

  it('takes out the contact, also when it is no longer there', async () => {
    expect(bench.has(contact.id)).toBe(true);
    await bench.adapter.removeContact(contact, { ref: 'yy-one' });
    await bench.adapter.removeContact(contact, { ref: 'yy-one' });
    expect(bench.has(contact.id)).toBe(false);
  });
});
