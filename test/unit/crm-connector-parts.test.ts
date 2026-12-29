import { execFile } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { isInternalAddress as isInternalForTheApi } from '@utils/publicHttpAgents';
import { afterEach, describe, expect, it } from 'vitest';
import { bodyOf } from '../../tools/crm-connector/src/adapters/hubspot.mjs';
import { webhook } from '../../tools/crm-connector/src/adapters/webhook.mjs';
import { createControl } from '../../tools/crm-connector/src/control.mjs';
import { cleanName } from '../../tools/crm-connector/src/names.mjs';
import { ask, isInternalAddress } from '../../tools/crm-connector/src/outbound.mjs';
import { compareNumber, countryCodeOf, localNumbersOf } from '../../tools/crm-connector/src/phones.mjs';
import { paceOf } from '../../tools/crm-connector/src/rest.mjs';
import { readSettings } from '../../tools/crm-connector/src/settings.mjs';
import { CRM_KEY, MINUTE, settingsFor, START, startWorld, type World } from '../fixtures/crm-connector';
import { BAD_KEY, DOCUMENTED, type HubSpot, startHubSpot } from '../fixtures/fake-hubspot';
import { startReceiver } from '../fixtures/notice-receiver';

const SPAIN = '34600100200';
const BRAZIL = '5511987654321';

describe('the number of a person', () => {
  it.each([
    ['15550100200', '1'],
    ['79001002000', '7'],
    [SPAIN, '34'],
    ['351910100200', '351'],
    ['376312345', '376'],
    ['971501002000', '971'],
  ])('%s is of the country %s', (phone, code) => expect(countryCodeOf(phone)).toBe(code));

  it.each([
    // Written in full.
    ['+34 600 100 200', SPAIN, undefined, 'exact'],
    ['0034 600-100-200', SPAIN, undefined, 'exact'],
    ['34600100200', SPAIN, undefined, 'exact'],
    ['+44 (0)20 7946 0100', '442079460100', undefined, 'exact'],
    ['+34 600 100 200 ext. 12', SPAIN, undefined, 'exact'],
    // Without the country: of here, or it is not known.
    ['600 100 200', SPAIN, '34', 'exact'],
    ['600 100 200', SPAIN, '52', 'possible'],
    ['600 100 200', SPAIN, undefined, 'possible'],
    ['020 7946 0100', '442079460100', '44', 'exact'],
    // The same phone in the ways of each country.
    ['+55 11 8765-4321', BRAZIL, undefined, 'exact'],
    [`+${BRAZIL}`, '551187654321', undefined, 'exact'],
    ['+52 55 1234 5678', '5215512345678', undefined, 'exact'],
    ['+54 9 11 2345 6789', '541123456789', undefined, 'exact'],
    // The same end, and another person.
    ['+44 600100200', SPAIN, '34', 'no'],
    ['+1 555 010 0200', '5215550100200', undefined, 'no'],
    ['1 600 100 200', SPAIN, '34', 'possible'],
    // Without the +, a number of here can start like the code of another country.
    ['(479) 234-5678', '4792345678', '1', 'possible'],
    ['+47 923 45 678', '4792345678', '1', 'exact'],
    // In some countries the 0 is part of the number.
    ['06 1234 5678', '390612345678', '39', 'exact'],
    ['600 100 201', SPAIN, '34', 'no'],
    // Nothing that can be compared.
    ['', SPAIN, '34', 'no'],
    [null, SPAIN, '34', 'no'],
    ['000000000', SPAIN, '34', 'no'],
    ['0200', SPAIN, '34', 'no'],
    ['ask his wife', SPAIN, '34', 'no'],
  ])('%j compared with %s, from the country %s: %s', (written, phone, homeCode, expected) =>
    expect(compareNumber(written, phone, homeCode)).toBe(expected),
  );

  it('is looked for without the country, in all the ways that it can be written', () => {
    expect(localNumbersOf(SPAIN)).toEqual(['600100200']);
    expect(localNumbersOf(BRAZIL).sort()).toEqual(['1187654321', '11987654321']);
    expect(localNumbersOf('5215512345678').sort()).toEqual(['15512345678', '5512345678']);
    expect(localNumbersOf('5491123456789').sort()).toEqual(['1123456789', '91123456789']);
  });
});

describe('the internal network', () => {
  it.each([
    ...['0.0.0.0', '10.1.2.3', '100.64.0.1', '127.0.0.1', '169.254.169.254', '172.16.0.1', '172.32.0.1', '192.0.0.1'],
    ...['192.168.1.1', '198.18.0.1', '198.51.100.1', '224.0.0.1', '255.255.255.255', '8.8.8.8', '104.16.0.1'],
    ...['::', '::1', '::ffff:10.0.0.1', '::ffff:8.8.8.8', '64:ff9b::a00:1', '64:ff9b:1::1', '2002:a00:1::', 'fc00::1'],
    ...['fe80::1', 'fec0::1', 'ff02::1', '2606:4700::1', 'not an address'],
  ])('is the same one as for the API: %s', (address) =>
    expect(isInternalAddress(address)).toBe(isInternalForTheApi(address)),
  );

  it('has the same ranges as the one of the API', () => {
    const rangesOf = (file: string) => {
      const [, v4] = /pv4\w*[^=]*= \[([\s\S]*?)\n\];/i.exec(file);
      const [, v6] = /pv6\w*[^=]*= \[([\s\S]*?)\n\];/i.exec(file);
      return [...`${v4}${v6}`.matchAll(/\['([^']+)', (\d+)\]/g)].map(([, network, prefix]) => `${network}/${prefix}`);
    };
    const [own, api] = ['tools/crm-connector/src/outbound.mjs', 'src/utils/publicHttpAgents.ts'].map((file) =>
      rangesOf(readFileSync(file, 'utf8')),
    );
    expect(own).toHaveLength(19);
    expect(own).toEqual(api);
  });

  it.each([
    'https://127.0.0.1/',
    'https://[::1]/',
    'https://[::ffff:127.0.0.1]/',
    'https://2130706433/',
    'https://0x7f.1/',
    'https://localhost/',
    'https://169.254.169.254/latest/meta-data',
    'http://api.hubapi.com/',
    'ftp://api.hubapi.com/',
    'https://user:password@api.hubapi.com/',
    'nothing',
  ])('is not asked for anything: %s', async (address) => {
    await expect(ask(address)).rejects.toMatchObject({ name: 'OutboundError', sent: false, blocked: true });
  });

  it('is reached only at the host and port that were allowed', async () => {
    const server = http.createServer((_req, res) => res.end('ok')).listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    const { port } = server.address() as AddressInfo;
    const address = `http://127.0.0.1:${port}/`;
    await expect(ask(address, { allowedHosts: [`127.0.0.1:${port}`] })).resolves.toMatchObject({ text: 'ok' });
    await expect(ask(address, { allowedHosts: ['127.0.0.1:1'] })).rejects.toMatchObject({ blocked: true });
    server.close();
  });
});

describe('an answer', () => {
  const serve = async (listener: http.RequestListener) => {
    const server = http.createServer(listener).listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    const host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
    const close = () => {
      server.closeAllConnections();
      server.close();
    };
    return { address: `http://${host}/`, allowedHosts: [host], close, server };
  };

  it('is not followed to another address, which would take the key there', async () => {
    let asked = 0;
    const server = await serve((_req, res) => (asked++, res.writeHead(302, { location: '/other' }).end()));
    await expect(ask(server.address, server)).resolves.toMatchObject({ status: 302 });
    expect(asked).toBe(1);
    server.close();
  });

  it.each([
    ['too large', (_req, res) => res.end('x'.repeat(2000)), 'too large'],
    ['too slow', () => undefined, 'no answer in time'],
    ['cut', (req) => req.socket.destroy(), 'cut the connection'],
  ] as [string, http.RequestListener, string][])('that is %s leaves the result unknown', async (_, listener, said) => {
    const server = await serve(listener);
    const options = { ...server, method: 'POST', body: '{}', timeoutMs: 200, maxBytes: 1000 };
    await expect(ask(server.address, options)).rejects.toMatchObject({
      sent: true,
      message: expect.stringContaining(said),
    });
    server.close();
  });

  it('that changes to another protocol does not leave it waiting', async () => {
    const server = await serve(() => undefined);
    const upgrade = (req, socket) => {
      void req;
      socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: other\r\nConnection: Upgrade\r\n\r\n');
    };
    server.server.on('request', (req) => upgrade(req, req.socket));
    await expect(ask(server.address, { ...server, method: 'POST', body: '{}' })).rejects.toMatchObject({
      sent: true,
      message: 'it ended without an answer',
    });
    server.close();
  });

  it('that nobody could give says that nothing was sent', async () => {
    const server = await serve(() => undefined);
    server.close();
    await expect(ask(server.address, server)).rejects.toMatchObject({ sent: false, blocked: false });
  });
});

describe('the pace of the requests', () => {
  it('leaves the same time between them, and never waits more when the clock goes back', async () => {
    let now = START;
    const waited: number[] = [];
    const turn = paceOf(600, { now: () => now, sleep: async (ms) => void waited.push(ms) });
    await turn();
    await turn();
    now -= 60 * MINUTE;
    await turn();
    now += 2 * MINUTE;
    await turn();
    expect(waited).toEqual([600, 600]);
  });
});

describe('a name', () => {
  it('of any length is cleaned at once', () => {
    const startedAt = performance.now();
    expect(cleanName(`Ana ${'<'.repeat(200_000)}`)).toBe('Ana');
    // It took 12 seconds before it was cut first.
    expect(performance.now() - startedAt).toBeLessThan(1000);
  });
});

describe('the text for HubSpot', () => {
  it('is never larger than what HubSpot takes, and keeps the reference', () => {
    const lines = ['10 Mar 2026', ...Array.from({ length: 200 }, () => '&'.repeat(400)), '', 'Ref. yy-1'];
    const body = bodyOf(lines);
    expect(body.length).toBeLessThanOrEqual(65_536);
    expect(body).toMatch(/^10 Mar 2026<br>.*<br>\[There is more in WhatsApp\]<br>Ref\. yy-1$/);
  });
});

describe('the signed notice', () => {
  const secret = 'secret-of-the-notice-for-tests';
  const contact = { id: SPAIN, person: { phone: SPAIN, name: 'Ana' } };
  const call = {
    ref: 'yy-1',
    instance: 'support',
    title: 'WhatsApp call, incoming',
    lines: ['Answered', '', 'Ref. yy-1'],
    startedAt: START,
    endedAt: START + 5000,
    direction: 'incoming' as const,
    outcome: 'answered' as const,
    durationMs: 5000,
  };

  it('has a signature that whoever receives it can check, with the hour inside', async () => {
    const receiver = await startReceiver();
    await webhook({ url: receiver.url, secret, allowedHosts: [receiver.host], now: () => START }).logCall(
      contact,
      call,
    );
    const [{ headers, text, body }] = receiver.requests;
    const timestamp = headers['x-yapyeti-timestamp'];
    expect(timestamp).toBe(String(START / 1000));
    const expected = createHmac('sha256', secret).update(`${timestamp}.${text}`).digest('hex');
    expect(headers['x-yapyeti-signature']).toBe(`sha256=${expected}`);
    expect(headers['x-yapyeti-id']).toBe('yy-1');
    expect(body).toEqual({
      id: 'yy-1',
      type: 'call',
      instance: 'support',
      contact: { phone: SPAIN, name: 'Ana' },
      startedAt: '2026-03-10T09:00:00.000Z',
      endedAt: '2026-03-10T09:00:05.000Z',
      title: 'WhatsApp call, incoming',
      text: 'Answered\n\nRef. yy-1',
      call: { direction: 'incoming', outcome: 'answered', durationMs: 5000, ownNumber: null },
    });
    await receiver.stop();
  });

  it('has only the fields that were asked for, with their names', async () => {
    const receiver = await startReceiver();
    const fields = { phone: 'contact.phone', seconds: 'call.durationMs', nothing: 'contact.constructor.name' };
    const adapter = webhook({ url: receiver.url, secret, fields, allowedHosts: [receiver.host] });
    await adapter.logCall(contact, call);
    expect(receiver.requests[0].body).toEqual({ id: 'yy-1', type: 'call', phone: SPAIN, seconds: 5000, nothing: null });

    await adapter.removeEntry(contact, { kind: 'call', ref: 'yy-1' });
    expect(receiver.requests[1].body).toMatchObject({ type: 'removed', removed: { type: 'call', id: 'yy-1' } });
    await receiver.stop();
  });

  it('goes to the address as it was written, with its last slash', async () => {
    const receiver = await startReceiver();
    const url = `${receiver.url}/?key=a/`;
    await webhook({ url, secret, allowedHosts: [receiver.host] }).logCall(contact, call);
    expect(receiver.requests[0].path).toBe('/hook/secret-path-only-for-tests/?key=a/');
    await receiver.stop();
  });

  it('gives the address of the record in the way that it was told', async () => {
    const options = { url: 'https://hooks.example.com/x', secret, recordUrl: 'https://crm.example.com/?tel={phone}' };
    await expect(webhook(options).recordUrl(contact)).resolves.toBe(`https://crm.example.com/?tel=${SPAIN}`);
  });
});

describe('the settings', () => {
  const read = (more: Record<string, string>) => readSettings(settingsFor(more));

  it.each([
    [{ CRM: 'other' }, 'CRM must be one of: hubspot, twenty, webhook'],
    [{ CRM: 'constructor' }, 'CRM must be one of'],
    [{ HUBSPOT_ACCESS_TOKEN: '' }, 'HUBSPOT_ACCESS_TOKEN is missing'],
    [{ HUBSPOT_URL: 'https://10.0.0.1' }, 'OUTBOUND_ALLOWED_HOSTS'],
    [{ HUBSPOT_URL: 'http://api.hubapi.com' }, 'https://'],
    [{ CONNECTOR_TOKEN: 'short' }, 'CONNECTOR_TOKEN must have at least 16 characters'],
    [{ LOG_SINCE: 'yesterday' }, 'LOG_SINCE must be a date'],
    [{ LOG_TEXT: 'no' }, 'LOG_TEXT must be true or false'],
    [{ QUIET_MINUTES: '-1' }, 'QUIET_MINUTES must be a number'],
    [{ TIME_ZONE: 'Mars/Olympus' }, 'TIME_ZONE must be a time zone'],
    [{ HOME_COUNTRY_CODE: '0034' }, 'HOME_COUNTRY_CODE must be a country code'],
    [
      {
        CRM: 'webhook',
        WEBHOOK_URL: 'https://hooks.example.com',
        WEBHOOK_SECRET: 'x'.repeat(16),
        WEBHOOK_FIELDS: '[1]',
      },
      'WEBHOOK_FIELDS must be a JSON object',
    ],
  ])('that are wrong say which one and how: %j', (more, said) => expect(read(more)).rejects.toThrow(said));

  it('do not repeat the value, which can be a key written in the wrong place', async () => {
    for (const name of ['CONNECTOR_TOKEN', 'LOG_SINCE', 'LOG_TEXT', 'TIME_ZONE', 'QUIET_MINUTES'])
      await expect(read({ [name]: 'pat-a-key' })).rejects.toThrow(
        expect.objectContaining({ message: expect.not.stringContaining('pat-a-key') }),
      );
  });

  it('log conversations and calls with text, from now on, if nobody says anything else', async () => {
    expect(await read({})).toMatchObject({
      ...{ since: undefined, conversations: true, calls: true, text: true, host: '127.0.0.1' },
      ...{ quietMs: 30 * MINUTE, pollMs: 30_000, settleMs: 2 * MINUTE },
    });
  });
});

describe('the check of the key, before anything is logged', () => {
  let hubspot: HubSpot;
  afterEach(() => hubspot?.stop());

  /** Only with what it needs: whoever checks a key has not set up the rest yet. */
  async function check() {
    hubspot = await startHubSpot(CRM_KEY);
    hubspot.addContact({ firstname: 'Ana', phone: `+${SPAIN}` });
    return (trouble?: HubSpot['trouble'], key = CRM_KEY) => {
      hubspot.trouble = trouble;
      const own = { HUBSPOT_ACCESS_TOKEN: key, HUBSPOT_URL: hubspot.url, OUTBOUND_ALLOWED_HOSTS: hubspot.host };
      const env = { PATH: process.env.PATH, ...own };
      return new Promise<{ code: number; said: string }>((resolve) =>
        execFile(process.execPath, ['tools/crm-connector/check.mjs'], { env }, (error, stdout, stderr) =>
          resolve({ code: Number(error?.code ?? 0), said: stdout + stderr }),
        ),
      );
    };
  }

  it('says what can be read, writes nothing, and does not show what it reads', async () => {
    const run = await check();
    const { code, said } = await run();
    expect(said.split('\n')).toEqual([
      `hubspot (${hubspot.host}, account 123456), only reading:`,
      '  ok  read the contacts',
      '  ok  read the logged messages',
      '  ok  read the logged calls',
      'Nothing was written, so it is not known whether this key can write.',
      '',
    ]);
    expect(code).toBe(0);
    expect(hubspot.requests.map(({ method }) => method)).toEqual(['GET', 'GET', 'GET', 'GET']);
  });

  it('says what the key cannot do', async () => {
    const run = await check();
    const { code, said } = await run(({ path }) => (path.endsWith('/calls') ? DOCUMENTED.noPermission : undefined));
    expect(said).toContain('  ok  read the logged messages');
    expect(said).toContain('  NO  read the logged calls: HubSpot answered 403 MISSING_SCOPES');
    expect(code).toBe(1);
  });

  it('says that the key is not valid, or that it is missing, without showing it', async () => {
    const run = await check();
    const wrong = await run(() => BAD_KEY, 'another-key-only-for-tests');
    expect(wrong.said).toContain('  NO  read the contacts: HubSpot answered 401');
    expect(wrong.said).not.toContain('another-key');
    expect(wrong.code).toBe(1);
    const repeated = await run(() => ({ status: 400, body: { category: CRM_KEY } }));
    expect(repeated.said).toContain('HubSpot answered 400 [hidden]');
    expect(repeated.said).not.toContain(CRM_KEY);
    await expect(run(undefined, '')).resolves.toEqual({
      code: 1,
      said: 'It cannot be checked: HUBSPOT_ACCESS_TOKEN is missing\n',
    });
  });
});

describe('what a person can ask the connector', () => {
  const token = 'connector-token-only-for-tests';
  let world: World;
  let server: http.Server;
  let base: string;
  const open = async () => {
    world = await startWorld();
    server = createControl(world.connector, { token }).listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  };
  afterEach(async () => {
    server?.close();
    await world?.stop();
  });
  const send = async (path: string, body?: unknown, authorization = `Bearer ${token}`) => {
    const init = { method: body ? 'POST' : 'GET', headers: { authorization }, body: body && JSON.stringify(body) };
    const answer = await fetch(base + path, init as RequestInit);
    return { status: answer.status, body: (await answer.json()) as any };
  };

  it('needs the token, except to know whether it is well', async () => {
    await open();
    await expect(send('/health', undefined, '')).resolves.toEqual({ status: 200, body: { ok: true } });
    for (const path of ['/status', '/waiting', '/other'])
      for (const wrong of ['', 'Bearer ', `Bearer ${token}x`, token])
        expect((await send(path, undefined, wrong)).status).toBe(401);
    expect((await send('/erase', { phone: SPAIN }, 'Bearer no')).status).toBe(401);
    expect((await send('/other')).status).toBe(404);
    expect((await send('/constructor')).status).toBe(404);
  });

  it('decides, opens and erases', async () => {
    await open();
    for (const firstname of ['Ana', 'Ana at work']) world.hubspot.addContact({ firstname, phone: `+${SPAIN}` });
    world.yapyeti.addCall({ at: START, phone: SPAIN, lasts: 1000 });
    await world.live(2 * MINUTE);
    const { people } = (await send('/waiting')).body;
    expect(people).toMatchObject([{ phone: SPAIN, candidates: [{ name: 'Ana' }, { name: 'Ana at work' }] }]);

    const contactId = people[0].candidates[1].id;
    expect(await send('/decide', { phone: `+${SPAIN}`, contactId })).toEqual({ status: 200, body: { ok: true } });
    await world.live(2 * MINUTE);
    expect((await send('/record', { phone: SPAIN })).body.url).toMatch(new RegExp(`/${contactId}$`));
    expect((await send('/erase', { phone: SPAIN })).body).toMatchObject({ known: true, toRemove: 1 });
    await world.live(2 * MINUTE);
    expect((await send('/status')).body).toMatchObject({ waiting: 0, toRemove: 0, toDecide: 0 });
  });

  it('takes from the command the phone or the id of the person', async () => {
    await open();
    world.yapyeti.addCall({ at: START, phone: SPAIN, lasts: 1000 });
    await world.live(2 * MINUTE);
    const run = (...args: string[]) =>
      new Promise<any>((resolve) => {
        const env = { PORT: new URL(base).port, CONNECTOR_TOKEN: token };
        const file = 'tools/crm-connector/ctl.mjs';
        execFile(process.execPath, [file, ...args], { env }, (_, stdout) => resolve(JSON.parse(stdout)));
      });
    const [{ id: contactId }] = world.hubspot.contacts.values();
    for (const who of [`+${SPAIN}`, 'person:1'])
      expect((await run('record', who)).url).toMatch(new RegExp(`/${contactId}$`));
    expect(await run('erase', '1')).toEqual({ error: expect.stringContaining('phone must be a full number') });
    expect(await run('erase', 'person:1', '--contact')).toEqual({ known: true, toRemove: 2, mayRemain: false });
  });

  it.each([
    ['/decide', { phone: SPAIN, contactId: '1' }, 'Nothing of this phone'],
    ['/record', { phone: '12' }, 'phone must be a full number'],
    ['/record', { person: 12 }, 'Nothing of this phone or person'],
    ['/erase', { person: '12' }, 'person must be the number'],
    ['/erase', {}, 'phone must be a full number'],
    ['/erase', [SPAIN], 'The body must be a JSON object'],
    ['/erase', { phone: 'x'.repeat(20_000) }, 'The request is too large'],
  ])('says what is wrong: %s', async (path, body, said) => {
    await open();
    expect(await send(path, body)).toEqual({ status: 400, body: { error: expect.stringContaining(said) } });
  });
});
