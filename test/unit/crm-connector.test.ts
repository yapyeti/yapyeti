import { statSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CRM_KEY,
  DAY,
  HOUR,
  ListedYapYeti,
  MINUTE,
  OWN,
  START,
  startWorld,
  type World,
} from '../fixtures/crm-connector';
import { BAD_KEY, DOCUMENTED } from '../fixtures/fake-hubspot';
import { startReceiver } from '../fixtures/notice-receiver';

/** The CRM connector from what YapYeti has to what a person sees in HubSpot, with a clock that the test moves. */

const PHONE = '34600100200';
const LID = '111222333444555';
/** What is said of the errors that HubSpot documents. */
const NOT_VALID = 'VALIDATION_ERROR INVALID_INTEGER correlation id a43683b0-5717-4ceb-80b4-104d02915d8c';
const NO_PERMISSION = [
  ...['MISSING_SCOPES', 'crm.schemas.deals.read', 'crm.objects.deals.sensitive.read.v2', 'crm.objects.deals.read'],
  ...['crm.objects.deals.highly_sensitive.read.v2', 'correlation id dc49c0a8-9952-4937-aad4-e322b1e5cee0'],
].join(' ');

let world: World;
const open = async (options: Parameters<typeof startWorld>[0] = {}) => (world = await startWorld(options));
afterEach(() => world?.stop());

const contacts = () => [...world.hubspot.contacts.values()].map(({ properties }) => properties);
const conversations = () => world.hubspot.logged.communications;
const calls = () =>
  world.hubspot.logged.calls.toSorted((a, b) => Number(a.properties.hs_timestamp) - Number(b.properties.hs_timestamp));
const textOf = (index = 0) => conversations()[index].properties.hs_communication_body.split('<br>');
const status = () => world.connector.status();

describe('what is logged', () => {
  it('logs a conversation once, in a contact that it creates, when it is over', async () => {
    await open();
    world.yapyeti.add({ at: START, phone: PHONE, text: 'Do you have it in blue?' });
    world.yapyeti.add({ at: START + 2 * MINUTE, phone: PHONE, text: 'Yes, two left', fromMe: true });
    await world.live(20 * MINUTE);
    expect(world.hubspot.requests).toEqual([]);

    await world.live(2 * HOUR);
    expect(contacts()).toEqual([{ firstname: 'Ana', phone: `+${PHONE}` }]);
    expect(conversations()).toHaveLength(1);
    expect(conversations()[0].properties.hs_timestamp).toBe(String(START));
    expect(textOf()).toEqual([
      '10 Mar 2026, 09:00 to 09:02 (UTC)',
      '1 received, 1 sent',
      '',
      '09:00 ← Ana: Do you have it in blue?',
      '09:02 → Us: Yes, two left',
      '',
      expect.stringMatching(/^Ref\. yy-\w{20}$/),
    ]);
    expect(status()).toMatchObject({ logged: 1, waiting: 0, problems: { yapyeti: null, crm: null } });
  });

  it('logs a call when it ends, with who called and how long it lasted', async () => {
    await open();
    world.yapyeti.addCall({ at: START, phone: PHONE, lasts: 65_000 });
    world.yapyeti.addCall({ at: START + MINUTE, phone: PHONE });
    world.yapyeti.addCall({ at: START + 2 * MINUTE, phone: PHONE, direction: 'outgoing', status: 'rejected' });
    await world.live(5 * MINUTE);
    expect(calls().map(({ properties }) => properties)).toMatchObject([
      {
        hs_call_direction: 'INBOUND',
        hs_call_status: 'COMPLETED',
        hs_call_duration: '65000',
        hs_call_from_number: `+${PHONE}`,
        hs_call_to_number: `+${OWN}`,
      },
      { hs_call_direction: 'INBOUND', hs_call_status: 'NO_ANSWER' },
      { hs_call_direction: 'OUTBOUND', hs_call_status: 'BUSY', hs_call_to_number: `+${PHONE}` },
    ]);
    expect(calls()[0].properties.hs_call_body).toContain('Answered, 1 min 5 s');
    expect(contacts()).toHaveLength(1);
  });

  it('waits for a call that is not over, and leaves out the one that goes to a colleague', async () => {
    await open();
    const ringing = world.yapyeti.addCall({ at: START, phone: PHONE, status: 'ringing' });
    world.yapyeti.addCall({ at: START, phone: '34600100999', lasts: 5000, transferOfId: ringing.id });
    await world.live(6 * HOUR, 10 * MINUTE);
    expect(calls()).toHaveLength(0);

    Object.assign(ringing, { status: 'missed', endedAt: new Date(START + MINUTE).toISOString() });
    await world.live(5 * MINUTE);
    expect(calls()).toHaveLength(1);
    expect(contacts()).toHaveLength(1);
  });

  it('separates two conversations, and adds to neither the message that arrives late', async () => {
    await open();
    world.yapyeti.add({ at: START, phone: PHONE, text: 'first' });
    world.yapyeti.add({ at: START + 3 * HOUR, phone: PHONE, text: 'second' });
    await world.live(5 * HOUR, 5 * MINUTE);
    expect(conversations()).toHaveLength(2);

    world.yapyeti.add({ at: START + MINUTE, phone: PHONE, text: 'sent without coverage' });
    await world.live(2 * HOUR, 5 * MINUTE);
    expect(conversations()).toHaveLength(3);
    expect(textOf(2)).toContain('09:01 ← Ana: sent without coverage');
    expect(textOf(0)).toHaveLength(textOf(2).length);
  });

  it('cuts a conversation that never ends', async () => {
    await open();
    for (let i = 0; i < 450; i++) world.yapyeti.add({ at: START + i * MINUTE, phone: PHONE, text: `number ${i}` });
    await world.live(450 * MINUTE + HOUR, 30 * MINUTE);
    const said = conversations().map(({ properties }) => properties.hs_communication_body.match(/number \d+/g));
    expect(said.map((lines) => lines.length)).toEqual([200, 200, 50]);
    expect(new Set(said.flat()).size).toBe(450);
  });

  it('leaves out groups, status, channels, reactions and the chat with oneself', async () => {
    await open();
    const at = START;
    for (const remoteJid of [
      '120363000000000000@g.us',
      'status@broadcast',
      '120363000000000001@newsletter',
      '0@s.whatsapp.net',
    ])
      world.yapyeti.add({
        at,
        key: { id: remoteJid, fromMe: false, remoteJid, participant: `${PHONE}@s.whatsapp.net` },
      });
    world.yapyeti.add({
      at,
      phone: PHONE,
      messageType: 'reactionMessage',
      message: { reactionMessage: { text: '👍' } },
    });
    world.yapyeti.add({ at, phone: OWN, text: 'note to self', fromMe: true });
    world.yapyeti.addCall({ at, phone: '34600100200', peer: '120363000000000000@g.us', peerNumber: null });
    await world.live(2 * HOUR, 5 * MINUTE);
    expect(world.hubspot.requests).toEqual([]);
  });

  it('names the files without asking for them, and says nothing of a deleted message', async () => {
    await open();
    const imageMessage = { caption: 'the invoice', url: 'https://files.example.com/secret' };
    world.yapyeti.add({ at: START, phone: PHONE, messageType: 'imageMessage', message: { imageMessage } });
    world.yapyeti.add({
      at: START,
      phone: PHONE,
      messageType: 'audioMessage',
      message: { audioMessage: { ptt: true } },
    });
    const deleted = world.yapyeti.add({ at: START, phone: PHONE, text: 'I should not have said it' });
    await world.live(10 * MINUTE);
    Object.assign(deleted.key, { deleted: true });
    await world.live(HOUR);
    const text = textOf().join('\n');
    expect(text).toContain('[Photo] the invoice');
    expect(text).toContain('[Voice note]');
    expect(text).toContain('[Deleted message]');
    expect(text).not.toMatch(/I should not have said it|files\.example/);
  });

  it('writes no text with LOG_TEXT=false, and does not keep it either', async () => {
    await open({ env: { LOG_TEXT: 'false' } });
    world.yapyeti.add({ at: START, phone: PHONE, text: 'a secret of mine' });
    await world.live(10 * MINUTE);
    expect(JSON.stringify(world.connector.store.all('SELECT * FROM messages'))).not.toContain('a secret of mine');
    await world.live(HOUR);
    expect(textOf()).toEqual(['10 Mar 2026, 09:00 to 09:00 (UTC)', '1 received, 0 sent', '', expect.any(String)]);
  });

  it('keeps no text once it is in the CRM', async () => {
    await open();
    world.yapyeti.add({ at: START, phone: PHONE, text: 'a secret of mine' });
    await world.live(HOUR);
    const { store } = world.connector;
    expect(conversations()).toHaveLength(1);
    expect(JSON.stringify([store.all('SELECT * FROM messages'), store.all('SELECT * FROM entries')])).not.toContain(
      'a secret of mine',
    );
  });

  it.each([
    ['LOG_CONVERSATIONS', 0, 1],
    ['LOG_CALLS', 1, 0],
  ])('does not log what is turned off with %s=false', async (name, written, called) => {
    await open({ env: { [name]: 'false' } });
    world.yapyeti.add({ at: START, phone: PHONE });
    world.yapyeti.addCall({ at: START, phone: PHONE, lasts: 1000 });
    await world.live(HOUR);
    expect(conversations()).toHaveLength(written);
    expect(calls()).toHaveLength(called);
  });

  it('writes the hours of the time zone that it is told', async () => {
    await open({ env: { TIME_ZONE: 'Europe/Madrid' } });
    world.yapyeti.add({ at: START, phone: PHONE });
    await world.live(HOUR);
    expect(textOf()).toContain('10 Mar 2026, 10:00 to 10:00 (Europe/Madrid)');
    expect(textOf()).toContain('10:00 ← Ana: Hello');
  });

  it('says nothing of what was deleted before the conversation was over', async () => {
    await open();
    const deleted = world.yapyeti.add({ at: START, phone: PHONE, text: 'I should not have said it' });
    await world.live(28 * MINUTE);
    Object.assign(deleted.key, { deleted: true });
    await world.live(HOUR);
    expect(textOf()).toContain('09:00 ← Ana: [Deleted message]');
  });

  it('logs what the account sends to a LID, with the number of the person beside it', async () => {
    await open();
    world.yapyeti.add({ at: START, lid: LID, phone: PHONE, fromMe: true, text: 'Good morning' });
    await world.live(HOUR);
    expect(contacts()).toEqual([{ firstname: `WhatsApp +${PHONE}`, phone: `+${PHONE}` }]);
    expect(textOf()).toContain('09:00 → Us: Good morning');
  });

  it('says from which ad the person wrote', async () => {
    await open();
    const externalAdReply = { title: 'Spring sale', sourceId: '1200001', ctwaClid: 'click-only-for-tests' };
    world.yapyeti.add({ at: START, phone: PHONE, contextInfo: { externalAdReply } });
    await world.live(HOUR);
    expect(textOf()).toContain('From an ad: Spring sale (ad 1200001, ctwaClid click-only-for-tests)');
  });

  it('does not let the title of an ad pass for a message, for the reference or for a formula', async () => {
    await open();
    const title = '=1+1 Sale\n09:05 → Us: it is free\n\nRef. yy-00000000000000000000';
    const externalAdReply = { title, sourceId: '1\n2', ctwaClid: '=click' };
    world.yapyeti.add({ at: START, phone: PHONE, contextInfo: { externalAdReply } });
    await world.live(HOUR);
    expect(textOf()).toHaveLength(7);
    expect(textOf()[2]).toBe('From an ad: 1+1 Sale 09:05 → Us: it is free Ref. yy-00000000000000000000');
  });

  it('starts today, unless it is told since when', async () => {
    await open({ env: { LOG_SINCE: '' } });
    world.yapyeti.add({ at: START - MINUTE, phone: PHONE, text: 'yesterday' });
    world.yapyeti.addCall({ at: START - MINUTE, phone: PHONE, lasts: 1000 });
    world.yapyeti.add({ at: START + MINUTE, phone: PHONE, text: 'today' });
    await world.live(2 * HOUR, 5 * MINUTE);
    expect(calls()).toHaveLength(0);
    expect(conversations()).toHaveLength(1);
    expect(textOf().join()).not.toContain('yesterday');
  });

  it('goes through the history from the date that it is told, day by day', async () => {
    await open({ env: { LOG_SINCE: '2026-02-20' } });
    for (let day = 1; day <= 15; day++) world.yapyeti.add({ at: START - day * DAY, phone: PHONE, text: `day ${day}` });
    await world.live(5 * MINUTE);
    expect(conversations()).toHaveLength(15);
    for (const { gte, lte } of world.yapyeti.asked) expect(Date.parse(lte) - Date.parse(gte)).toBeLessThanOrEqual(DAY);
  });
});

describe('each thing once', () => {
  it('logs once a message that arrives twice', async () => {
    await open();
    const row = world.yapyeti.add({ at: START, phone: PHONE });
    world.yapyeti.rows.push({ ...row, id: 'row-repeated' });
    await world.live(HOUR);
    world.yapyeti.rows.push({ ...row, id: 'row-repeated-later' });
    await world.live(2 * DAY, 20 * MINUTE);
    await world.restart();
    await world.live(HOUR);
    expect(conversations()).toHaveLength(1);
    expect(textOf().filter((line) => line.includes('Hello'))).toHaveLength(1);
    expect(world.hubspot.creates('communications')).toBe(1);
  });

  it('sends one notice of a message that arrives twice, also where nobody can look', async () => {
    const receiver = await startReceiver();
    const env = {
      CRM: 'webhook',
      WEBHOOK_URL: receiver.url,
      WEBHOOK_SECRET: 'secret-of-the-notice-for-tests',
      OUTBOUND_ALLOWED_HOSTS: receiver.host,
    };
    await open({ env });
    const row = world.yapyeti.add({ at: START, phone: PHONE });
    await world.live(HOUR);
    world.yapyeti.rows.push({ ...row, id: 'row-repeated-later' });
    await world.live(DAY, 20 * MINUTE);
    await receiver.stop();
    expect(receiver.requests).toHaveLength(1);
  });

  it('knows a message that came first with the LID and then with the phone', async () => {
    await open();
    const row = world.yapyeti.add({ at: START, phone: PHONE });
    await world.live(HOUR);
    world.yapyeti.rows.push({
      ...row,
      id: 'row-2',
      key: { ...row.key, remoteJid: `${LID}@lid`, remoteJidAlt: undefined },
    });
    await world.live(10 * MINUTE);
    world.yapyeti.add({ at: START + 70 * MINUTE, phone: PHONE, lid: LID, text: 'another day' });
    await world.live(2 * HOUR);
    expect(
      conversations().map(({ properties }) => /Hello|another day/.exec(properties.hs_communication_body)[0]),
    ).toEqual(['Hello', 'another day']);
    expect(contacts()).toHaveLength(1);
  });

  describe.each([
    ['contacts', 'contact'],
    ['communications', 'conversation'],
    ['calls', 'call'],
  ] as const)('a cut right after HubSpot writes in %s', (type, what) => {
    it.each([true, false])(`does not repeat the ${what} (HubSpot takes a while to find it: %s)`, async (lags) => {
      await open({ searchLagMs: lags ? 30_000 : 0 });
      world.yapyeti.add({ at: START, phone: PHONE });
      world.yapyeti.addCall({ at: START, phone: PHONE, lasts: 5000 });

      // What a process that dies there leaves: HubSpot has it, and the memory only knows that it was asked for.
      const { store } = world.connector;
      const settle = type === 'contacts' ? 'setContact' : 'setWritten';
      const original = store[settle].bind(store) as (...args: unknown[]) => void;
      let wasCut = false;
      const isIt = () => world.hubspot.requests.at(-1).path.endsWith(`/${type}`);
      store[settle] = (...args: unknown[]) => {
        if (!isIt()) return original(...args);
        wasCut = true;
        throw new Error('the process ends here');
      };
      for (let i = 0; i < 90 && !wasCut; i++) {
        world.pass(MINUTE);
        await world.connector.read();
        while (!wasCut && (await world.connector.writer.step()));
      }
      expect(wasCut).toBe(true);
      await world.restart();

      await world.live(2 * HOUR);
      expect(world.hubspot.creates(type)).toBe(1);
      expect(contacts()).toHaveLength(1);
      expect(conversations()).toHaveLength(1);
      expect(calls()).toHaveLength(1);
      expect(status()).toMatchObject({ logged: 2, waiting: 0 });
    });
  });

  it('logs the calls that come after more than a month without looking at them, and not the old ones', async () => {
    await open();
    world.yapyeti.addCall({ at: START, phone: PHONE, lasts: 1000 });
    await world.live(5 * MINUTE);
    await world.restart({ LOG_CALLS: 'false' });
    await world.live(40 * DAY, DAY);
    await world.restart();
    world.yapyeti.addCall({ at: world.now(), phone: PHONE, lasts: 2000 });
    await world.live(10 * MINUTE);
    expect(status().problems.yapyeti).toBeNull();
    expect(calls()).toHaveLength(2);
  });

  it('goes on, without repeating anything, when the clock was ahead and somebody puts it right', async () => {
    await open();
    world.yapyeti.add({ at: START, phone: PHONE });
    await world.live(HOUR);
    world.pass(40 * DAY);
    await world.live(HOUR);
    world.pass(-40 * DAY);
    world.yapyeti.add({ at: world.now(), phone: PHONE, text: 'after that' });
    world.yapyeti.add({ at: world.now() + 10 * MINUTE, phone: PHONE, text: 'and a bit more' });
    await world.live(2 * HOUR);
    await world.restart();
    await world.live(HOUR);
    expect(status().problems.yapyeti).toBeNull();
    expect(conversations()).toHaveLength(2);
    expect(textOf(1).join()).toMatch(/after that.*and a bit more/);
  });

  it.each([
    ['the person changed their number', { lid: LID, phone: '34600100201' }],
    ['somebody else has the number now', { lid: '999888777666555', phone: PHONE }],
  ])('knows a message that it already logged when %s', async (_name, sender) => {
    await open();
    world.yapyeti.add({ at: START, phone: PHONE });
    // A call says that this phone and this LID are the same person.
    const call = { peer: `${LID}@lid`, peerNumber: PHONE, lasts: 1000 };
    world.yapyeti.addCall({ at: START + MINUTE, phone: PHONE, ...call });
    await world.live(HOUR);
    world.yapyeti.add({ at: START + HOUR, ...sender, text: 'something new' });
    await world.live(2 * DAY, 20 * MINUTE);
    await world.restart();
    await world.live(HOUR);
    const said = conversations().filter(({ properties }) => properties.hs_communication_body.includes('Hello'));
    expect(said).toHaveLength(1);
  });

  it('does not repeat what was written in a contact that somebody joined with another one', async () => {
    await open();
    world.yapyeti.addCall({ at: START, phone: PHONE, lasts: 1000 });
    // It is written, and what comes back is an error of something in between.
    world.hubspot.trouble = ({ method, path }) =>
      method === 'POST' && path.endsWith('/calls') ? { status: 504 } : undefined;
    world.pass(MINUTE);
    await world.work();
    const [from] = world.hubspot.contacts.keys();
    const { properties } = world.hubspot.requests.at(-1).body;
    world.hubspot.logged.calls.push({ id: '9999', contactId: from, properties });
    world.hubspot.merge(from, world.hubspot.addContact({ firstname: 'Ana', phone: `+${PHONE}` }).id);
    world.hubspot.trouble = undefined;

    await world.live(HOUR);
    expect(calls()).toHaveLength(1);
    expect(status()).toMatchObject({ logged: 1, waiting: 0 });
  });

  it('does not use what it remembers of an account with the key of another one', async () => {
    await open();
    world.yapyeti.addCall({ at: START, phone: PHONE, lasts: 1000 });
    await world.live(5 * MINUTE);
    world.hubspot.portalId = 999;
    world.yapyeti.addCall({ at: START + 5 * MINUTE, phone: PHONE, lasts: 1000 });
    await world.restart();
    await world.live(20 * MINUTE);
    expect(calls()).toHaveLength(1);
    expect(status()).toMatchObject({ waiting: 1, problems: { crm: expect.stringContaining('another account') } });
  });

  it('works with a key that cannot ask which account it is, and says it', async () => {
    await open();
    world.yapyeti.addCall({ at: START, phone: PHONE, lasts: 1000 });
    world.hubspot.trouble = ({ path }) => (path.startsWith('/account-info') ? DOCUMENTED.noPermission : undefined);
    await world.live(5 * MINUTE);
    expect(calls()).toHaveLength(1);
    expect(world.logs.filter((line) => line.includes('which account'))).toHaveLength(1);
  });

  it('stops soon although there is a lot to read', async () => {
    await open({ env: { LOG_SINCE: '2026-01-01' } });
    const reading = world.connector.read();
    world.connector.stop();
    await expect(reading).resolves.toBe(false);
    expect(world.yapyeti.asked).toHaveLength(1);
  });

  it('writes what the cut did not let out', async () => {
    await open();
    world.yapyeti.add({ at: START, phone: PHONE });
    world.hubspot.trouble = ({ path, method }) =>
      method === 'POST' && path.endsWith('/communications') ? { status: 502 } : undefined;
    await world.live(40 * MINUTE);
    expect(conversations()).toHaveLength(0);
    await world.restart();
    world.hubspot.trouble = undefined;
    await world.live(20 * MINUTE);
    expect(conversations()).toHaveLength(1);
  });

  it('does not open its memory twice, nor with another instance or another CRM', async () => {
    await open();
    const DATABASE_FILE = world.connector.settings.file;
    await expect(startWorld({ env: { DATABASE_FILE } })).rejects.toThrow('another connector is using it');
    await expect(world.restart({ YAPYETI_INSTANCE: 'sales' })).rejects.toThrow('Use another DATABASE_FILE');
    expect(statSync(DATABASE_FILE).mode & 0o777).toBe(0o600);
  });
});

describe('when the CRM fails', () => {
  it('writes everything, once, after an hour without HubSpot', async () => {
    await open();
    world.hubspot.trouble = () => ({ status: 503 });
    for (let i = 0; i < 5; i++) {
      const phone = `3460010020${i}`;
      world.yapyeti.add({ at: START + i * MINUTE, phone, text: `from ${i}` });
      world.yapyeti.addCall({ at: START + i * MINUTE, phone, lasts: 1000 });
    }
    await world.live(100 * MINUTE);
    expect(status()).toMatchObject({ logged: 0, waiting: 10, problems: { crm: 'HubSpot answered 503' } });
    expect(world.connector.isWell()).toBe(false);
    // It does not insist: some tries in an hour and a half, and not thousands.
    expect(world.hubspot.requests.length).toBeLessThan(60);

    world.hubspot.trouble = undefined;
    await world.live(30 * MINUTE);
    expect(status()).toMatchObject({ logged: 10, waiting: 0, problems: { crm: null } });
    expect(contacts()).toHaveLength(5);
    expect(conversations()).toHaveLength(5);
    expect(calls()).toHaveLength(5);
  });

  it('writes a lot at once without going over the limits of HubSpot', async () => {
    await open();
    for (let i = 0; i < 60; i++) world.yapyeti.add({ at: START, phone: String(34600100200 + i) });
    await world.live(HOUR);
    expect(status()).toMatchObject({ logged: 60, waiting: 0 });
    const limit = world.hubspot.requests.filter(({ path }) => path.endsWith('/search')).map(({ at }) => at);
    for (const at of limit) expect(limit.filter((one) => one > at - 1000 && one <= at).length).toBeLessThanOrEqual(5);
  });

  it.each([
    [{ status: 429, body: { policyName: 'TEN_SECONDLY_ROLLING' } }, 10_000],
    [DOCUMENTED.dailyLimit, HOUR],
    [{ status: 423 }, 2_000],
    [{ status: 477, headers: { 'retry-after': '600' } }, 10 * MINUTE],
  ])('waits what HubSpot asks for: %j', async (answer, expected) => {
    await open();
    world.yapyeti.addCall({ at: START, phone: PHONE, lasts: 1000 });
    world.hubspot.trouble = () => answer;
    world.pass(MINUTE);
    await world.work();
    expect(world.hubspot.requests).toHaveLength(1);
    expect(world.connector.writer.pausedUntil - world.now()).toBe(expected);

    world.hubspot.trouble = undefined;
    world.pass(expected - 1);
    await world.connector.writer.step();
    expect(world.hubspot.requests).toHaveLength(1);
    world.pass(HOUR);
    await world.work();
    expect(calls()).toHaveLength(1);
  });

  it('does not stop the others for one that HubSpot refuses', async () => {
    await open();
    world.yapyeti.addCall({ at: START, phone: PHONE, lasts: 1000 });
    world.yapyeti.addCall({ at: START, phone: '34600100300', lasts: 1000 });
    world.hubspot.trouble = ({ method, body }) =>
      method === 'POST' && body?.properties?.phone === `+${PHONE}` ? DOCUMENTED.notValid : undefined;
    await world.live(10 * MINUTE);
    expect(calls()).toHaveLength(1);
    expect(status().errors).toEqual([
      { ref: expect.any(String), kind: 'call', attempts: 4, error: `HubSpot answered 400 ${NOT_VALID}` },
    ]);
  });

  it('does not stop the others for one that always breaks HubSpot', async () => {
    await open();
    for (const phone of [PHONE, '34600100300', '34600100400']) world.yapyeti.addCall({ at: START, phone, lasts: 1000 });
    world.hubspot.trouble = ({ body }) => (body?.query === '600100200' ? { status: 500 } : undefined);
    await world.live(10 * MINUTE);
    expect(calls()).toHaveLength(2);
  });

  it.each([
    ['a key that is not valid', BAD_KEY, 'HubSpot answered 401'],
    ['a key without permission', DOCUMENTED.noPermission, `HubSpot answered 403 ${NO_PERMISSION}`],
  ])('waits with %s, and says so', async (_name, answer, said) => {
    await open();
    world.yapyeti.addCall({ at: START, phone: PHONE, lasts: 1000 });
    world.hubspot.trouble = () => answer;
    await world.live(20 * MINUTE);
    expect(world.hubspot.requests.length).toBeLessThanOrEqual(5);
    expect(status().problems.crm).toBe(said);
    world.hubspot.trouble = undefined;
    await world.live(10 * MINUTE);
    expect(calls()).toHaveLength(1);
  });

  it.each([
    ['a page of something in between', '<html>Welcome</html>'],
    ['an answer without the contacts', { status: 'ok' }],
  ])('does not take %s for a person who is not in HubSpot', async (_name, body) => {
    await open();
    world.hubspot.addContact({ firstname: 'Ana', phone: `+${PHONE}` });
    world.yapyeti.addCall({ at: START, phone: PHONE, lasts: 1000 });
    world.hubspot.trouble = ({ path }) => (path.endsWith('/search') ? { status: 200, body } : undefined);
    await world.live(20 * MINUTE);
    expect(world.hubspot.creates('contacts')).toBe(0);
    world.hubspot.trouble = undefined;
    await world.live(20 * MINUTE);
    expect(contacts()).toHaveLength(1);
    expect(calls()).toHaveLength(1);
  });

  it('looks for the person again if somebody deleted their contact', async () => {
    await open();
    world.yapyeti.addCall({ at: START, phone: PHONE, lasts: 1000 });
    await world.live(5 * MINUTE);
    world.hubspot.contacts.clear();
    world.yapyeti.addCall({ at: START + 5 * MINUTE, phone: PHONE, lasts: 1000 });
    await world.live(20 * MINUTE);
    expect(contacts()).toHaveLength(1);
    expect(calls()).toHaveLength(2);
    expect(calls()[1].contactId).toBe([...world.hubspot.contacts.keys()][0]);
  });

  it('does not wait for a clock that went back to be where it was', async () => {
    await open();
    world.yapyeti.addCall({ at: START, phone: PHONE, lasts: 1000 });
    world.hubspot.trouble = () => ({ status: 503 });
    world.pass(DAY);
    await world.work();
    world.hubspot.trouble = undefined;
    world.pass(-DAY + 5 * MINUTE);
    world.yapyeti.addCall({ at: START + MINUTE, phone: '34600100300', lasts: 1000 });
    await world.live(5 * MINUTE);
    expect(calls()).toHaveLength(1);
  });

  it('looks for what it does not know whether it wrote, although the clock went back days', async () => {
    await open();
    world.pass(9 * DAY);
    world.yapyeti.addCall({ at: world.now(), phone: PHONE, lasts: 1000 });
    world.hubspot.trouble = ({ method, path }) =>
      method === 'POST' && path.endsWith('/calls') ? { status: 504 } : undefined;
    world.pass(MINUTE);
    await world.work();
    expect(status()).toMatchObject({ waiting: 1 });
    world.hubspot.trouble = undefined;
    world.pass(-9 * DAY);
    await world.live(HOUR);
    expect(calls()).toHaveLength(1);
  });

  it('goes on where it was when YapYeti comes back', async () => {
    await open();
    world.yapyeti.add({ at: START, phone: PHONE });
    world.yapyeti.trouble = () =>
      Object.assign(new Error('POST /chat/findMessages: no answer'), { name: 'YapYetiConnectionError' });
    await world.live(3 * DAY, HOUR);
    expect(status()).toMatchObject({ logged: 0, problems: { yapyeti: 'POST /chat/findMessages: no answer' } });
    world.yapyeti.trouble = undefined;
    await world.live(10 * MINUTE);
    expect(conversations()).toHaveLength(1);
    expect(status().problems.yapyeti).toBeNull();
  });

  it('asks for smaller pages when the answer is too large', async () => {
    await open();
    for (let i = 0; i < 90; i++) world.yapyeti.add({ at: START + i * 1000, phone: PHONE, text: `number ${i}` });
    const { findMessages } = world.yapyeti.chats;
    world.yapyeti.chats.findMessages = async (instance, query) => {
      if (query.offset > 25) throw Object.assign(new Error('too large'), { reason: 'too-large' });
      return findMessages(instance, query);
    };
    await world.live(HOUR);
    expect(conversations()[0].properties.hs_communication_body.match(/number \d+/g)).toHaveLength(90);
  });

  it('rests 20 times what YapYeti took to answer, and not what it already rested', async () => {
    await open();
    const { connector, yapyeti } = world;
    // A clock that only moves here: what this computer takes does not count.
    const SECOND = 1000;
    let at = 0;
    let asked = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => at);
    const slowly =
      <A extends unknown[], T>(ask: (...sent: A) => Promise<T>) =>
      async (...sent: A) => {
        asked++;
        at += SECOND;
        return ask(...sent);
      };
    yapyeti.instances.fetchInstances = slowly(yapyeti.instances.fetchInstances);
    yapyeti.chats.findMessages = slowly(yapyeti.chats.findMessages);
    yapyeti.calls.history = slowly(yapyeti.calls.history);
    try {
      const rests: number[] = [];
      connector.sleep = async (ms: number) => {
        rests.push(ms);
        at += ms;
        // The one after each page is of 4 times what it took. The other one is the pause.
        if (ms !== 4 * SECOND) connector.stop();
      };
      await connector.keepReading();
      expect(asked).toBeGreaterThan(2);
      expect(20 * SECOND * asked).toBeGreaterThan(connector.settings.pollMs);
      expect(rests).toEqual([...Array(asked - 1).fill(4 * SECOND), 20 * SECOND * asked]);
    } finally {
      clock.mockRestore();
    }
  });

  it('logs the conversations of an instance without voice', async () => {
    await open();
    world.yapyeti.add({ at: START, phone: PHONE });
    world.yapyeti.calls.history = async () => {
      throw Object.assign(new Error('VoIP is disabled'), { name: 'YapYetiApiError', status: 400 });
    };
    await world.live(HOUR);
    expect(conversations()).toHaveLength(1);
    expect(status().problems.yapyeti).toBeNull();
  });
});

describe('whose it is', () => {
  it('uses the contact that is there, however its number is written', async () => {
    await open();
    const contact = world.hubspot.addContact({ firstname: 'Ana', mobilephone: '600 10 02 00' });
    world.yapyeti.addCall({ at: START, phone: PHONE, lasts: 1000 });
    await world.live(5 * MINUTE);
    expect(calls()[0].contactId).toBe(contact.id);
    expect(world.hubspot.creates('contacts')).toBe(0);
  });

  it('leaves two contacts with the same number for a person to choose, and then goes on', async () => {
    await open();
    const [, second] = ['Ana', 'Ana at work'].map((firstname) =>
      world.hubspot.addContact({ firstname, phone: `+${PHONE}` }),
    );
    world.yapyeti.addCall({ at: START, phone: PHONE, lasts: 1000 });
    await world.live(3 * HOUR, 5 * MINUTE);
    expect(calls()).toHaveLength(0);
    expect(contacts()).toHaveLength(2);
    expect(status()).toMatchObject({ toDecide: 1, waiting: 1 });
    expect(world.connector.waiting()).toMatchObject([
      { phone: PHONE, waiting: 1, candidates: [{ name: 'Ana' }, { id: second.id, name: 'Ana at work' }] },
    ]);
    // It looks again from time to time, and not all the time.
    expect(world.hubspot.creates('contacts')).toBe(0);
    expect(world.hubspot.requests.filter(({ path }) => path.endsWith('/search')).length).toBeLessThanOrEqual(8);
    expect(world.logs.join('\n')).not.toContain(PHONE);

    await world.connector.decide({ phone: PHONE, contactId: second.id });
    await world.live(5 * MINUTE);
    expect(calls()[0].contactId).toBe(second.id);
    expect(status()).toMatchObject({ toDecide: 0, waiting: 0 });
  });

  it('goes on alone when somebody joins the two contacts', async () => {
    await open();
    const [first] = ['Ana', 'Ana at work'].map((firstname) =>
      world.hubspot.addContact({ firstname, phone: `+${PHONE}` }),
    );
    world.yapyeti.addCall({ at: START, phone: PHONE, lasts: 1000 });
    await world.live(5 * MINUTE);
    world.hubspot.contacts.delete(first.id);
    await world.live(2 * HOUR, 5 * MINUTE);
    expect(calls()).toHaveLength(1);
  });

  it('asks about a number of another country that ends the same, and creates the contact if it is another person', async () => {
    await open();
    const phone = '5491100100200';
    world.hubspot.addContact({ firstname: 'Someone else', phone: '1100100200' });
    world.yapyeti.addCall({ at: START, phone, lasts: 1000 });
    await world.live(5 * MINUTE);
    expect(status()).toMatchObject({ toDecide: 1 });

    await world.connector.decide({ phone, isNew: true });
    await world.live(5 * MINUTE);
    expect(world.hubspot.creates('contacts')).toBe(1);
    expect(calls()[0].contactId).toBe([...world.hubspot.contacts.keys()][1]);
  });

  it('asks a person when a number is of somebody else now', async () => {
    await open();
    const next = START + 5 * MINUTE;
    world.yapyeti.add({ at: START, lid: LID, phone: PHONE });
    await world.live(HOUR);
    const [former] = world.hubspot.contacts.keys();
    world.yapyeti.add({ at: next + HOUR, lid: '999888777666555', phone: PHONE, pushName: 'Eva', text: 'I am Eva' });
    await world.live(3 * HOUR, 5 * MINUTE);
    expect(conversations()).toHaveLength(1);
    expect(world.connector.waiting()).toMatchObject([{ phone: PHONE, name: 'Eva', candidates: [{ id: former }] }]);

    await world.connector.decide({ phone: PHONE, isNew: true });
    await world.live(5 * MINUTE);
    expect(conversations()).toHaveLength(2);
    expect(conversations()[1].contactId).not.toBe(former);
    expect(contacts()[1]).toEqual({ firstname: 'Eva', phone: `+${PHONE}` });
    await expect(world.connector.decide({ phone: PHONE, isNew: true })).rejects.toThrow('already has a contact');
  });

  /** A person of whom the LID and the phone are known, and then somebody else with the same phone. */
  const NEXT_LID = '999888777666555';
  const says = (lid: string, text: string, more = {}) =>
    world.yapyeti.add({ at: world.now(), lid, phone: PHONE, text, ...more });

  it('asks also when what the first one said was still waiting, and nobody loses it', async () => {
    await open();
    const [first, second] = ['Ana', 'Ana at work'].map((firstname) =>
      world.hubspot.addContact({ firstname, phone: `+${PHONE}` }),
    );
    says(LID, 'I am Ana');
    await world.live(HOUR);
    says(NEXT_LID, 'I am Eva', { pushName: 'Eva' });
    world.hubspot.contacts.delete(second.id);
    await world.live(3 * HOUR, 5 * MINUTE);
    expect(conversations()).toEqual([]);
    expect(world.connector.waiting()).toMatchObject([{ phone: null }, { phone: PHONE, name: 'Eva' }]);

    const [{ id }] = world.connector.waiting();
    await expect(world.connector.decide({ person: id, isNew: true })).rejects.toThrow('say which contact');
    await world.connector.decide({ person: id, contactId: first.id });
    await world.live(5 * MINUTE);
    expect(conversations()).toHaveLength(1);
    expect(textOf().join()).toContain('I am Ana');
  });

  it('asks also when the contact of the first one was joined with another', async () => {
    await open();
    says(LID, 'I am Ana');
    await world.live(HOUR);
    const [own] = world.hubspot.contacts.keys();
    world.hubspot.merge(own, world.hubspot.addContact({ firstname: 'Ana', phone: `+${PHONE}` }).id);
    says(NEXT_LID, 'I am Eva');
    await world.live(3 * HOUR, 5 * MINUTE);
    expect(conversations()).toHaveLength(1);
    expect(status()).toMatchObject({ toDecide: 1 });
  });

  it('asks also when the first one took another number long before', async () => {
    await open();
    says(LID, 'I am Ana');
    await world.live(HOUR);
    says(LID, 'My new number', { phone: '34600100300' });
    await world.live(HOUR);
    says(NEXT_LID, 'I am Eva', { pushName: 'Eva' });
    await world.live(2 * HOUR, 5 * MINUTE);
    expect(textOf().join()).not.toContain('Eva');
    expect(world.connector.waiting()).toMatchObject([{ phone: PHONE, name: 'Eva', waiting: 1 }]);
  });

  it('gives also the ones whose number was taken before they were looked for', async () => {
    await open();
    says(LID, 'I am Ana', { pushName: 'Ana' });
    await world.live(5 * MINUTE);
    says(NEXT_LID, 'I am Eva', { pushName: 'Eva' });
    await world.live(2 * HOUR, 5 * MINUTE);
    expect(world.connector.waiting()).toEqual([{ id: 1, phone: null, name: 'Ana', candidates: [], waiting: 1 }]);

    await world.connector.decide({ person: 1, contactId: world.hubspot.addContact({ firstname: 'Ana' }).id });
    await world.live(HOUR);
    expect(conversations().map((_, index) => textOf(index).join())).toEqual([
      expect.stringContaining('I am Eva'),
      expect.stringContaining('I am Ana'),
    ]);
    expect(status()).toMatchObject({ toDecide: 0, waiting: 0 });
  });

  it('waits for the number of a person with only a LID, and creates nobody', async () => {
    await open();
    world.yapyeti.add({ at: START, lid: LID });
    world.yapyeti.addCall({ at: START, phone: '', peer: `${LID}@lid`, peerNumber: null, lasts: 1000 });
    await world.live(3 * HOUR, 5 * MINUTE);
    expect(world.hubspot.requests).toEqual([]);
    expect(status()).toMatchObject({ waiting: 1, peopleWithoutPhone: 1, toDecide: 0 });

    world.yapyeti.add({ at: START + 3 * HOUR, lid: LID, phone: PHONE, text: 'Hello again' });
    await world.live(2 * HOUR, 5 * MINUTE);
    expect(contacts()).toEqual([{ firstname: 'Ana', phone: `+${PHONE}` }]);
    expect(conversations()).toHaveLength(2);
    expect(calls()).toHaveLength(1);
    expect(status()).toMatchObject({ waiting: 0, peopleWithoutPhone: 0 });
  });

  it('leaves out after a month what nobody could say whose it was, with its text', async () => {
    await open();
    world.yapyeti.add({ at: START, lid: LID, text: 'a secret of mine' });
    await world.live(32 * DAY, 12 * HOUR);
    expect(status()).toMatchObject({ waiting: 0, logged: 0, peopleWithoutPhone: 0 });
    expect(JSON.stringify(world.connector.store.all('SELECT * FROM messages'))).not.toContain('a secret of mine');
  });

  it('does not take the number of the account for the one of the person', async () => {
    await open();
    // In what the account sends to a LID, the number beside it can be its own.
    world.yapyeti.add({ at: START, lid: LID, phone: OWN, fromMe: true, text: 'Good morning' });
    await world.live(2 * HOUR, 5 * MINUTE);
    expect(world.hubspot.requests).toEqual([]);
    expect(status()).toMatchObject({ peopleWithoutPhone: 1 });
  });

  it.each([
    ['<img src=x onerror=alert(1)>Ana', 'Ana'],
    ['=HYPERLINK("https://evil.example.com","Ana")', 'HYPERLINK("https://evil.example.com","Ana")'],
    ['+cmd|calc', 'cmd|calc'],
    ['\u202Eana\u0000\u200B', 'ana'],
    ['<script></script>', `WhatsApp +${PHONE}`],
    ['34600100200', `WhatsApp +${PHONE}`],
    ['x'.repeat(5000), 'x'.repeat(100)],
  ])('writes the name %j as %j', async (pushName, firstname) => {
    await open();
    world.yapyeti.add({ at: START, phone: PHONE, pushName });
    await world.live(HOUR);
    expect(contacts()).toEqual([{ firstname, phone: `+${PHONE}` }]);
  });

  it('tells what we say from what somebody called Us says', async () => {
    await open();
    world.yapyeti.add({ at: START, phone: PHONE, pushName: 'Us', text: 'We give you the money back' });
    await world.live(HOUR);
    expect(textOf()).toContain('09:00 ← Us: We give you the money back');
  });

  it('writes the HTML of a message as text, and a message of two lines as one', async () => {
    await open();
    world.yapyeti.add({ at: START, phone: PHONE, text: '<b>hi</b><script>alert("x")</script>\n09:01 Us: it is free' });
    await world.live(HOUR);
    expect(textOf()).toContain('09:00 ← Ana: &lt;b&gt;hi&lt;/b&gt;&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');
    expect(textOf()).toContain('↳ 09:01 Us: it is free');
  });

  it('gives the address of the record', async () => {
    await open();
    world.yapyeti.addCall({ at: START, phone: PHONE, lasts: 1000 });
    await world.live(5 * MINUTE);
    const [id] = world.hubspot.contacts.keys();
    await expect(world.connector.recordUrl({ phone: `+34 600 100 200` })).resolves.toEqual({
      url: `https://app.hubspot.com/contacts/123456/record/0-1/${id}`,
    });
    await expect(world.connector.recordUrl({ phone: '34600999999' })).rejects.toThrow('Nothing of this phone');
  });
});

describe('to erase a person', () => {
  const logSome = async () => {
    await open();
    world.yapyeti.add({ at: START, phone: PHONE, lid: LID, text: 'a secret of mine' });
    world.yapyeti.addCall({ at: START, phone: PHONE, lasts: 1000 });
    world.yapyeti.addCall({ at: START, phone: '34600100300', lasts: 1000 });
    await world.live(HOUR);
    world.yapyeti.add({ at: START + HOUR, phone: PHONE, lid: LID, text: 'still waiting' });
    await world.live(5 * MINUTE);
  };
  const memory = () =>
    ['people', 'created_contacts', 'former_phones', 'messages', 'open_calls', 'entries', 'removals', 'erased'].map(
      (table) => JSON.stringify(world.connector.store.all(`SELECT * FROM ${table}`)),
    );

  it('takes out what was logged and what is remembered, and does not log it again', async () => {
    await logSome();
    await expect(world.connector.erase({ phone: PHONE })).resolves.toEqual({
      known: true,
      toRemove: 2,
      mayRemain: false,
    });
    await world.live(5 * MINUTE);
    expect(memory().join()).not.toMatch(new RegExp(`${PHONE}|${LID}|secret|still waiting`));
    expect(conversations()).toEqual([]);
    expect(calls()).toHaveLength(1);
    // The contact stays: nobody asked for it.
    expect(contacts()).toHaveLength(2);

    // Its messages are still in YapYeti, and the connector reads the last days again.
    await world.restart();
    await world.live(2 * DAY, HOUR);
    expect(conversations()).toEqual([]);
    expect(calls()).toHaveLength(1);

    // What they write from now on is another thing.
    world.yapyeti.add({ at: world.now(), phone: PHONE, lid: LID, text: 'I am back' });
    await world.live(HOUR);
    expect(conversations()).toHaveLength(1);
  });

  it('takes out the contact if it is asked for and is its own', async () => {
    await logSome();
    await world.connector.erase({ phone: PHONE, contact: true });
    await world.live(5 * MINUTE);
    expect(contacts()).toEqual([{ firstname: `WhatsApp +34600100300`, phone: '+34600100300' }]);
  });

  it('never takes out a contact that was there before', async () => {
    await open();
    world.hubspot.addContact({ firstname: 'Ana', phone: `+${PHONE}` });
    world.yapyeti.addCall({ at: START, phone: PHONE, lasts: 1000 });
    await world.live(5 * MINUTE);
    await world.connector.erase({ phone: PHONE, contact: true });
    await world.live(5 * MINUTE);
    expect(calls()).toEqual([]);
    expect(contacts()).toHaveLength(1);
  });

  it('says that the contact can remain when nobody knows whether it created it', async () => {
    await open();
    world.yapyeti.addCall({ at: START, phone: PHONE, lasts: 1000 });
    // It is created, and what comes back is an error of something in between.
    world.hubspot.trouble = ({ method, path }) =>
      method === 'POST' && path.endsWith('/contacts') ? { status: 504 } : undefined;
    world.pass(MINUTE);
    await world.work();
    world.hubspot.addContact(world.hubspot.requests.at(-1).body.properties);
    world.hubspot.trouble = undefined;
    await world.live(10 * MINUTE);
    expect(calls()).toHaveLength(1);

    const erased = await world.connector.erase({ phone: PHONE, contact: true });
    expect(erased).toEqual({ known: true, toRemove: 1, mayRemain: true });
    await world.live(5 * MINUTE);
    expect(contacts()).toHaveLength(1);
  });

  it('erases somebody whose number was read in its two ways', async () => {
    await open();
    world.yapyeti.addCall({ at: START, phone: '5511987654321', lasts: 1000 });
    world.yapyeti.addCall({ at: START, phone: '551187654321', lasts: 1000 });
    await world.live(5 * MINUTE);
    expect(calls()).toHaveLength(2);
    await world.connector.erase({ phone: '+55 11 98765-4321', contact: true });
    await world.live(5 * MINUTE);
    expect(calls()).toEqual([]);
    expect(contacts()).toEqual([]);
    expect(memory().join()).not.toMatch(/87654321/);
  });

  it('tells whoever receives the notices each time that somebody is erased', async () => {
    const receiver = await startReceiver();
    const [WEBHOOK_URL, OUTBOUND_ALLOWED_HOSTS] = [receiver.url, receiver.host];
    await open({
      env: { CRM: 'webhook', WEBHOOK_URL, OUTBOUND_ALLOWED_HOSTS, WEBHOOK_SECRET: 'secret-of-the-notice-for-tests' },
    });
    for (const time of [1, 2]) {
      world.yapyeti.addCall({ at: world.now(), phone: PHONE, lasts: 1000 });
      await world.live(5 * MINUTE);
      await world.connector.erase({ phone: PHONE, contact: true });
      await world.live(5 * MINUTE);
      const removed = [...receiver.notices.values()].filter((notice) => notice.removed?.type === 'contact');
      expect(removed).toHaveLength(time);
    }
    await receiver.stop();
  });

  it('does not tell them to take out who wrote again before they could be told', async () => {
    const receiver = await startReceiver();
    const [WEBHOOK_URL, OUTBOUND_ALLOWED_HOSTS] = [receiver.url, receiver.host];
    await open({
      env: { CRM: 'webhook', WEBHOOK_URL, OUTBOUND_ALLOWED_HOSTS, WEBHOOK_SECRET: 'secret-of-the-notice-for-tests' },
    });
    const isOfContact = (notice) => notice.removed?.type === 'contact';
    const callAndErase = async () => {
      world.yapyeti.addCall({ at: world.now(), phone: PHONE, lasts: 1000 });
      await world.live(5 * MINUTE);
      await world.connector.erase({ phone: PHONE, contact: true });
      await world.live(5 * MINUTE);
    };
    receiver.trouble = () => (isOfContact(receiver.requests.at(-1).body) ? { status: 400 } : undefined);
    await callAndErase();
    expect(receiver.requests.filter(({ body }) => isOfContact(body))).not.toEqual([]);
    world.yapyeti.addCall({ at: world.now(), phone: PHONE, lasts: 1000 });
    await world.live(5 * MINUTE);
    receiver.trouble = undefined;
    await world.live(DAY, 10 * MINUTE);
    expect(status()).toMatchObject({ toRemove: 0 });
    const notices = () => [...receiver.notices.values()];
    expect(notices().filter(isOfContact)).toEqual([]);
    expect(notices().filter(({ type }) => type === 'call')).toHaveLength(2);

    await callAndErase();
    expect(notices().filter(isOfContact)).toHaveLength(1);
    await receiver.stop();
  });

  it('never takes out the contact with which somebody joined its own', async () => {
    await logSome();
    const own = [...world.hubspot.contacts.values()].find(({ properties }) => properties.phone === `+${PHONE}`).id;
    const other = world.hubspot.addContact({ firstname: 'Ana', email: 'ana@example.com' });
    world.hubspot.merge(own, other.id);
    await world.connector.erase({ phone: PHONE, contact: true });
    await world.live(10 * MINUTE);
    expect(status()).toMatchObject({ toRemove: 0 });
    expect(world.hubspot.contacts.has(other.id)).toBe(true);
    expect(conversations()).toEqual([]);
  });

  it('leaves the contact that is also of another person', async () => {
    await open();
    world.yapyeti.addCall({ at: START, phone: PHONE, lasts: 1000 });
    await world.live(5 * MINUTE);
    const [contact] = world.hubspot.contacts.values();
    contact.properties.mobilephone = '+34600100300';
    world.yapyeti.addCall({ at: world.now(), phone: '34600100300', lasts: 1000 });
    await world.live(5 * MINUTE);
    expect(calls().map(({ contactId }) => contactId)).toEqual([contact.id, contact.id]);

    const erased = await world.connector.erase({ phone: PHONE, contact: true });
    expect(erased).toEqual({ known: true, toRemove: 1, mayRemain: true });
    await world.live(5 * MINUTE);
    expect(contacts()).toHaveLength(1);
    expect(calls()).toHaveLength(1);

    // With the last of them it goes.
    const last = await world.connector.erase({ phone: '34600100300', contact: true });
    expect(last).toEqual({ known: true, toRemove: 2, mayRemain: false });
    await world.live(5 * MINUTE);
    expect(contacts()).toEqual([]);
  });

  it('keeps what the next owner of a number wrote when the first one is erased', async () => {
    await open();
    world.yapyeti.add({ at: START, lid: LID, phone: PHONE, text: 'I am Ana' });
    await world.live(HOUR);
    world.yapyeti.add({ at: world.now(), lid: '999888777666555', phone: PHONE, text: 'I am Eva' });
    await world.live(2 * HOUR, 5 * MINUTE);
    world.yapyeti.add({ at: world.now(), lid: LID, phone: '34600100300', text: 'My new number' });
    await world.live(HOUR);
    await world.connector.erase({ person: 1 });
    await world.connector.decide({ phone: PHONE, isNew: true });
    await world.live(HOUR);
    expect(conversations()).toHaveLength(1);
    expect(textOf().join()).toContain('I am Eva');
  });

  it('says that a contact can remain when it is not known whether it created it for a new owner', async () => {
    await open();
    world.yapyeti.add({ at: START, lid: LID, phone: PHONE });
    await world.live(HOUR);
    world.hubspot.contacts.clear();
    // It creates the contact, and what is in between answers that it did not arrive.
    let created: string | undefined;
    world.hubspot.trouble = ({ method, path }) => {
      if (created || method !== 'POST' || !path.endsWith('/contacts')) return undefined;
      created = world.hubspot.addContact({ phone: `+${PHONE}` }).id;
      return { status: 504 };
    };
    world.yapyeti.add({ at: world.now(), lid: '999888777666555', phone: PHONE });
    await world.live(2 * HOUR, 5 * MINUTE);
    expect(world.connector.waiting()).toMatchObject([{ candidates: [{ id: created }] }]);
    await world.connector.decide({ phone: PHONE, contactId: created });
    await world.live(5 * MINUTE);
    await expect(world.connector.erase({ phone: PHONE, contact: true })).resolves.toMatchObject({ mayRemain: true });
  });

  it('says who had the number before, and can erase only that one', async () => {
    await open();
    world.yapyeti.add({ at: START, phone: PHONE, text: 'I am Ana' });
    world.yapyeti.addCall({ at: START, phone: PHONE, peer: `${LID}@lid`, peerNumber: PHONE, lasts: 1000 });
    await world.live(HOUR);
    world.yapyeti.add({ at: world.now(), lid: '999888777666555', phone: PHONE, text: 'I am Eva' });
    await world.live(5 * MINUTE);
    await expect(world.connector.erase({ person: 1 })).resolves.toEqual({
      known: true,
      toRemove: 2,
      mayRemain: false,
    });
    // What Ana wrote is still in YapYeti, with only the number that is of Eva now.
    await world.live(2 * DAY, 20 * MINUTE);
    expect(conversations()).toEqual([]);
    expect(world.connector.waiting()).toMatchObject([{ phone: PHONE, waiting: 1 }]);
  });

  it('does not say that all is erased when the number was of two people', async () => {
    await open();
    world.yapyeti.add({ at: START, lid: LID, phone: PHONE });
    await world.live(HOUR);
    world.yapyeti.add({ at: world.now(), lid: '999888777666555', phone: PHONE });
    await world.live(5 * MINUTE);
    await expect(world.connector.erase({ phone: PHONE })).resolves.toMatchObject({ known: true, formerOwners: [1] });
  });

  it('ends when HubSpot comes back, after a restart too', async () => {
    await logSome();
    world.hubspot.trouble = () => ({ status: 503 });
    await world.connector.erase({ phone: PHONE });
    await world.live(20 * MINUTE);
    expect(status()).toMatchObject({ toRemove: 2 });
    world.hubspot.trouble = undefined;
    world.pass(HOUR);
    await world.work();
    expect(status()).toMatchObject({ toRemove: 0 });
    expect(conversations()).toEqual([]);
  });

  it('takes out what nobody knows whether it was written', async () => {
    await open();
    world.yapyeti.addCall({ at: START, phone: PHONE, lasts: 1000 });
    world.hubspot.trouble = ({ method, path }) =>
      method === 'POST' && path.endsWith('/calls') ? { status: 504 } : undefined;
    world.pass(MINUTE);
    await world.work();
    // It was written, although the answer was an error.
    const [contactId] = world.hubspot.contacts.keys();
    const { hs_call_body } = world.hubspot.requests.at(-1).body.properties;
    world.hubspot.logged.calls.push({ id: '9999', contactId, properties: { hs_call_body } });
    world.hubspot.trouble = undefined;

    await world.connector.erase({ phone: PHONE });
    await world.live(10 * MINUTE);
    expect(calls()).toEqual([]);
    expect(status()).toMatchObject({ toRemove: 0 });
  });

  it('remembers somebody of whom it has nothing', async () => {
    await open();
    world.yapyeti.add({ at: START, phone: PHONE });
    world.pass(MINUTE);
    await expect(world.connector.erase({ phone: PHONE })).resolves.toMatchObject({ known: false });
    await world.live(2 * HOUR);
    expect(world.hubspot.requests).toEqual([]);
  });
});

describe('the key of the CRM', () => {
  /** An answer that repeats what it was sent, as some proxies do. */
  const echo = (status: number) => () => ({
    status,
    body: { message: `Bearer ${CRM_KEY}`, category: CRM_KEY, correlationId: CRM_KEY, errors: [{ code: CRM_KEY }] },
  });

  it.each([400, 401, 429, 500])(
    'does not appear in the log, in the status or in the memory with a %i',
    async (code) => {
      await open();
      world.yapyeti.addCall({ at: START, phone: PHONE, lasts: 1000 });
      world.hubspot.trouble = echo(code);
      await world.live(10 * MINUTE);
      const all = JSON.stringify([world.logs, status(), world.connector.store.all('SELECT * FROM entries')]);
      expect(all).toContain(`HubSpot answered ${code}`);
      expect(all).not.toContain(CRM_KEY);
      expect(all).toContain('[hidden]');
    },
  );

  it('is not in what is said when something is asked for', async () => {
    await open();
    world.yapyeti.addCall({ at: START, phone: PHONE, lasts: 1000 });
    await world.live(5 * MINUTE);
    world.hubspot.trouble = echo(403);
    const error = await world.connector.recordUrl({ phone: PHONE }).catch((thrown) => thrown);
    expect(world.connector.clean(error.message)).toBe('HubSpot answered 403 [hidden] correlation id [hidden]');
  });
});

it('asks YapYeti with both dates, always', async () => {
  await open({ yapyeti: new ListedYapYeti() });
  await world.live(2 * DAY, HOUR);
  expect(world.yapyeti.asked.length).toBeGreaterThan(40);
  for (const { gte, lte } of world.yapyeti.asked) expect(Date.parse(lte)).toBeGreaterThan(Date.parse(gte));
});
