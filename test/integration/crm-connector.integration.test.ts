import { type ChildProcess, execFile, execFileSync, spawn } from 'child_process';
import { once } from 'events';
import { cpSync, mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { promisify } from 'util';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { YapYeti } from '../../sdk/typescript/src';
import { TWENTY_KEY } from '../fixtures/crm-connector';
import { type HubSpot, startHubSpot } from '../fixtures/fake-hubspot';
import { startTwenty, type Twenty } from '../fixtures/fake-twenty';
import { API_PORT, DATABASE_URI as SHARED_URI, databaseClient, GLOBAL_API_KEY } from './env';
import { apiEnv, waitForHttp } from './global-setup';

// The CRM connector as it is installed, in its own process and with the package of the SDK, between a YapYeti with
// simulated WhatsApp and calls and a HubSpot that answers as its documentation says, or a Twenty that does it as its code.
// It is killed at the worst moments.
const PORT = API_PORT + 5;
const WHATSAPP_PORT = API_PORT + 6;
const VOIP_PORT = API_PORT + 7;
const API = `http://127.0.0.1:${PORT}`;
const databaseName = `crm_${Date.now().toString(36)}`;
const DATABASE_URI = Object.assign(new URL(SHARED_URI), { pathname: `/${databaseName}` }).href;
const CRM_KEY = 'pat-eu1-key-only-for-tests';
const TOKEN = 'connector-token-only-for-tests';
const INSTANCE = 'support';

const folder = mkdtempSync(join(tmpdir(), 'crm-connector-'));
const output: string[] = [];
let api: ChildProcess;
let connector: ChildProcess | undefined;
let hubspot: HubSpot;
/** What tells the connector which CRM it has, and since when. */
let crmEnv: Record<string, string>;
let yapyeti: YapYeti;
let instanceKey: string;
let controlPort: string;
let lastMessage = 0;

/** What the Dockerfile leaves: the files of the connector, and the client of YapYeti as a package. */
function install() {
  execFileSync(process.execPath, ['tools/crm-connector/build-sdk.mjs'], { stdio: 'pipe' });
  cpSync('tools/crm-connector', folder, { recursive: true, filter: (path) => !/\.env$|\/data$/.test(path) });
}

async function startConnector() {
  const env = {
    PATH: process.env.PATH,
    YAPYETI_URL: API,
    YAPYETI_INSTANCE: INSTANCE,
    YAPYETI_API_KEY: instanceKey,
    CONNECTOR_TOKEN: TOKEN,
    ...crmEnv,
    // A conversation is over in three seconds, and not in half an hour.
    QUIET_MINUTES: '0.05',
    POLL_SECONDS: '0.3',
    CRM_SETTLE_SECONDS: '3',
    PORT: '0',
  };
  const child = spawn('npm', ['start', '--silent'], { cwd: folder, env, detached: true, stdio: 'pipe' });
  connector = child;
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => output.push(String(chunk)));
  const before = output.length;
  controlPort = await vi.waitFor(() => /listening on (\d+)/.exec(output.slice(before).join(''))[1], 30_000);
}

/** `npm` and its child, all at once and without a word. */
async function endConnector(signal: NodeJS.Signals = 'SIGKILL') {
  const exit = once(connector, 'exit');
  process.kill(-connector.pid, signal);
  await exit;
  connector = undefined;
}

const control = async (port: number, path: string, body: unknown = {}) =>
  void (await fetch(`http://127.0.0.1:${port}/${path}`, { method: 'POST', body: JSON.stringify(body) }));

const seconds = (ago = 0) => Math.floor(Date.now() / 1000) - ago;
const messageOf = (phone: string, conversation: string, { ago = 0, ...key }: Record<string, any> = {}) => ({
  key: {
    id: `3EB0CRM${String(++lastMessage).padStart(12, '0')}`,
    remoteJid: `${phone}@s.whatsapp.net`,
    fromMe: false,
    ...key,
  },
  pushName: 'Ana',
  message: { conversation },
  messageTimestamp: seconds(ago),
});
const arrive = (...messages: object[]) =>
  control(WHATSAPP_PORT, 'emit', { event: 'messages.upsert', data: { type: 'notify', messages } });

async function receiveCall(phone: string, id: string) {
  await control(VOIP_PORT, 'ring', { manager: 0, id, from: `${phone}@s.whatsapp.net` });
  await control(VOIP_PORT, 'miss', { manager: 0, id, from: `${phone}@s.whatsapp.net` });
}

const contactOf = (phone: string) =>
  [...hubspot.contacts.values()].filter(({ properties }) => properties.phone === `+${phone}`);
function loggedOf(phone: string) {
  const ids = contactOf(phone).map(({ id }) => id);
  const own = (type: 'communications' | 'calls') =>
    hubspot.logged[type].filter(({ contactId }) => ids.includes(contactId)).map(({ properties }) => properties);
  return { conversations: own('communications').map((one) => one.hs_communication_body), calls: own('calls') };
}
const eventually = (check: () => void, timeout = 30_000) => vi.waitFor(check, { timeout, interval: 100 });
const status = async (): Promise<any> => {
  const headers = { authorization: `Bearer ${TOKEN}` };
  return (await fetch(`http://127.0.0.1:${controlPort}/status`, { headers })).json();
};
/** What whoever runs it types. Without stopping this process, which is also HubSpot. */
const ctl = async (...args: string[]) => {
  const env = { PORT: controlPort, CONNECTOR_TOKEN: TOKEN };
  const { stdout } = await promisify(execFile)(process.execPath, ['ctl.mjs', ...args], { cwd: folder, env });
  return JSON.parse(stdout);
};
type Type = 'contacts' | 'communications' | 'calls';
/** Whether HubSpot is asked to create something of this person. */
function isCreate(phone: string, type: Type, { method, path, body }: HubSpot['requests'][number]) {
  if (method !== 'POST' || !path.endsWith(`/${type}`)) return false;
  if (type === 'contacts') return body.properties.phone === `+${phone}`;
  return contactOf(phone).some(({ id }) => id === body.associations[0].to.id);
}
/** What is asked twice and written once also counts as two. */
const createsOf = (phone: string, type: Type) =>
  hubspot.requests.filter((request) => isCreate(phone, type, request)).length;

beforeAll(async () => {
  hubspot = await startHubSpot(CRM_KEY, { searchLagMs: 1000 });
  crmEnv = {
    HUBSPOT_ACCESS_TOKEN: CRM_KEY,
    HUBSPOT_URL: hubspot.url,
    OUTBOUND_ALLOWED_HOSTS: hubspot.host,
    LOG_SINCE: new Date(Date.now() - 60 * 60_000).toISOString(),
  };
  const env = {
    ...apiEnv(),
    DATABASE_CONNECTION_URI: DATABASE_URI,
    SERVER_PORT: String(PORT),
    SERVER_URL: API,
    SIMULATED_WHATSAPP_PORT: String(WHATSAPP_PORT),
    SIMULATED_VOIP_PORT: String(VOIP_PORT),
    CACHE_REDIS_ENABLED: 'false',
    CACHE_LOCAL_ENABLED: 'true',
  };
  execFileSync('npx', ['prisma', 'migrate', 'deploy', '--schema', 'prisma/postgresql-schema.prisma'], { env });
  const hooks = ['whatsapp', 'voip'].flatMap((name) => ['--import', `./test/support/simulated-${name}.mjs`]);
  api = spawn(process.execPath, [...hooks, 'dist/main.js'], { env, stdio: ['ignore', 'ignore', 'inherit'] });
  install();
  await waitForHttp(`${API}/`, api, 120_000);

  const admin = new YapYeti({ url: API, apiKey: GLOBAL_API_KEY });
  const created = await admin.instances.create({
    instanceName: INSTANCE,
    integration: 'WHATSAPP-BAILEYS',
    qrcode: true,
  });
  instanceKey = (created as any).hash;
  yapyeti = new YapYeti({ url: API, apiKey: instanceKey });
  await vi.waitFor(async () => expect((await yapyeti.calls.status(INSTANCE)).connected).toBe(true), {
    timeout: 30_000,
    interval: 250,
  });
});

afterAll(async () => {
  if (connector) await endConnector();
  if (api.exitCode === null) {
    api.kill('SIGTERM');
    await once(api, 'exit');
  }
  await hubspot.stop();
  rmSync(folder, { recursive: true, force: true });
  const admin = databaseClient(SHARED_URI);
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`);
  await admin.end();
});

describe('the CRM connector, from WhatsApp to HubSpot', () => {
  const ANA = '34600100200';

  it('logs a conversation and a call in the contact that it creates', async () => {
    const sent = await yapyeti.messages.sendText(INSTANCE, { number: ANA, text: 'Yes, two left' });
    const question = messageOf(ANA, 'Do you have it in blue?');
    // However long the send took on this machine, they are of the same conversation.
    await arrive({ ...question, messageTimestamp: Number((sent as any).messageTimestamp) - 1 });
    await control(VOIP_PORT, 'ring', { manager: 0, id: 'ANSWERED', from: `${ANA}@s.whatsapp.net` });
    await vi.waitFor(() => yapyeti.calls.accept(INSTANCE, { callId: 'ANSWERED' }), 10_000);
    await vi.waitFor(async () => {
      const { calls } = await yapyeti.calls.history(INSTANCE, {});
      expect(calls).toMatchObject([{ status: 'active' }]);
    }, 10_000);
    await new Promise((resolve) => setTimeout(resolve, 1100));
    await control(VOIP_PORT, 'hangup', { id: 'ANSWERED' });
    await startConnector();

    await eventually(() => {
      expect(loggedOf(ANA).conversations).toHaveLength(1);
      expect(loggedOf(ANA).calls).toHaveLength(1);
    });
    expect(contactOf(ANA)).toMatchObject([{ properties: { firstname: 'Ana', phone: `+${ANA}` } }]);
    const [text] = loggedOf(ANA).conversations;
    expect(text).toMatch(/1 received, 1 sent.*Ana: Do you have it in blue\?.*Us: Yes, two left.*Ref\. yy-\w{20}$/);
    const [{ hs_call_status, hs_call_direction, hs_call_duration }] = loggedOf(ANA).calls;
    expect({ hs_call_status, hs_call_direction }).toEqual({
      hs_call_status: 'COMPLETED',
      hs_call_direction: 'INBOUND',
    });
    expect(Number(hs_call_duration)).toBeGreaterThan(1000);
  });

  describe('does not log again', () => {
    const phone = '34600100201';
    let message: object;
    const expectOnce = () => {
      expect(loggedOf(phone).conversations).toHaveLength(1);
      expect(loggedOf(phone).conversations[0].match(/only once/g)).toHaveLength(1);
      expect(createsOf(phone, 'communications')).toBe(1);
    };

    it('a message that arrives twice', async () => {
      message = messageOf(phone, 'only once');
      await arrive(message);
      await arrive(message);
      await eventually(() => expect(loggedOf(phone).conversations).toHaveLength(1));
      expectOnce();
    });

    it('anything after a restart', async () => {
      await arrive(message);
      await endConnector('SIGTERM');
      await startConnector();
      await vi.waitFor(async () => expect((await status()).readAt).not.toBeNull(), 10_000);
      // The last thing in is logged: everything before it was read again too.
      await arrive(messageOf('34600100202', 'the next one'));
      await eventually(() => expect(loggedOf('34600100202').conversations).toHaveLength(1));
      expectOnce();
    });
  });

  it('logs apart what arrives late', async () => {
    await arrive(messageOf(ANA, 'sent without coverage', { ago: 10 * 60 }));
    await eventually(() => expect(loggedOf(ANA).conversations).toHaveLength(2));
    expect(loggedOf(ANA).conversations.filter((text) => text.includes('Ana: sent without coverage'))).toHaveLength(1);
  });

  it.each([
    ['contacts', '34600100203'],
    ['communications', '34600100204'],
    ['calls', '34600100205'],
  ] as const)('writes once in %s when it is killed right after HubSpot did it', async (type, phone) => {
    // HubSpot keeps it and never answers, and the process is dead before it knows.
    const killed = new Promise<void>((resolve) => {
      hubspot.trouble = (request) => (isCreate(phone, type, request) ? 'lost' : undefined);
      hubspot.onWrite = (request) => isCreate(phone, type, request) && resolve(endConnector());
    });
    if (type === 'calls') await receiveCall(phone, `CUT-${type}`);
    else await arrive(messageOf(phone, 'at the worst moment'));
    await killed;
    hubspot.trouble = hubspot.onWrite = undefined;
    expect(createsOf(phone, type)).toBe(1);

    await startConnector();
    const kind = type === 'calls' ? 'calls' : 'conversations';
    await eventually(() => expect(loggedOf(phone)[kind]).toHaveLength(1));
    await vi.waitFor(async () => expect(await status()).toMatchObject({ waiting: 0 }), {
      timeout: 30_000,
      interval: 200,
    });
    expect(contactOf(phone)).toHaveLength(1);
    expect(loggedOf(phone)[kind]).toHaveLength(1);
    expect(createsOf(phone, type)).toBe(1);
  });

  it('logs everything once when HubSpot comes back', async () => {
    const people = ['34600100210', '34600100211', '34600100212'];
    hubspot.trouble = () => ({ status: 503 });
    try {
      for (const phone of people) await arrive(messageOf(phone, `I am ${phone.slice(-1)}`));
      await vi.waitFor(
        async () => expect(await status()).toMatchObject({ waiting: 3, problems: { crm: 'HubSpot answered 503' } }),
        { timeout: 30_000, interval: 200 },
      );
    } finally {
      // The next ones need HubSpot, also if this one fails.
      hubspot.trouble = undefined;
    }
    await eventually(() => people.forEach((phone) => expect(loggedOf(phone).conversations).toHaveLength(1)), 60_000);
    people.forEach((phone) => expect(contactOf(phone)).toHaveLength(1));
  });

  it('erases a person when it is asked to, and does not bring them back', async () => {
    expect((await ctl('record', ANA)).url).toMatch(/^https:\/\/app\.hubspot\.com\/contacts\/123456\/record\/0-1\/\d+$/);
    expect(await ctl('erase', ANA, '--contact')).toEqual({ known: true, toRemove: 4, mayRemain: false });
    await eventually(() => expect(contactOf(ANA)).toEqual([]));
    await endConnector('SIGTERM');
    await startConnector();
    await arrive(messageOf('34600100220', 'after the erasure'));
    await eventually(() => expect(loggedOf('34600100220').conversations).toHaveLength(1));
    expect(contactOf(ANA)).toEqual([]);
    expect(await status()).toMatchObject({ toRemove: 0, waiting: 0 });
  });

  it('writes no key, phone or message in its output', () => {
    const all = output.join('');
    expect(all).toContain('CRM connector of "support" with hubspot');
    expect(all).toContain('The CRM does not take anything now: HubSpot answered 503');
    for (const secret of [CRM_KEY, TOKEN, instanceKey, '346001002', 'only once', 'in blue', 'ExperimentalWarning'])
      expect(all).not.toContain(secret);
  });
});

describe('the CRM connector, from WhatsApp to Twenty', () => {
  const ANA = '34600100300';
  let twenty: Twenty;

  const peopleOf = (phone: string) =>
    twenty.people().filter(({ phones }) => phones.primaryPhoneNumber === phone.replace(/^34/, ''));
  const notesOf = (phone: string) => {
    const ids = peopleOf(phone).map(({ id }) => id);
    return twenty.notes().filter(({ people }) => people.some((id) => ids.includes(id)));
  };
  const isPost = (path: string, request: Twenty['requests'][number]) =>
    request.method === 'POST' && request.path === path;

  beforeAll(async () => {
    if (connector) await endConnector();
    output.length = 0;
    twenty = await startTwenty(TWENTY_KEY, { readLagMs: 500 });
    crmEnv = {
      CRM: 'twenty',
      TWENTY_API_KEY: TWENTY_KEY,
      TWENTY_URL: twenty.url,
      OUTBOUND_ALLOWED_HOSTS: twenty.host,
      // From now on, with a memory of its own: what comes before is of the other one.
      LOG_SINCE: new Date(Math.floor(Date.now() / 1000) * 1000).toISOString(),
      DATABASE_FILE: join(folder, 'twenty.db'),
    };
  });

  afterAll(async () => {
    if (connector) await endConnector();
    await twenty.stop();
  });

  it('logs a conversation and a call in the person that it creates', async () => {
    await arrive(messageOf(ANA, 'Do you have it in <b>blue</b>?'));
    await receiveCall(ANA, 'TWENTY-MISSED');
    await startConnector();
    await eventually(() => expect(notesOf(ANA)).toHaveLength(2));
    expect(peopleOf(ANA)).toMatchObject([{ name: { firstName: 'Ana' }, phones: { primaryPhoneCallingCode: '+34' } }]);
    const byTitle = Object.fromEntries(notesOf(ANA).map(({ title, text }) => [title, text]));
    expect(byTitle).toEqual({
      'WhatsApp conversation': expect.stringMatching(/Ana: Do you have it in <b>blue<\/b>\?\n\nRef\. yy-\w{20}$/),
      'WhatsApp call, incoming': expect.stringMatching(/Not answered.*\n\nRef\. yy-\w{20}$/s),
    });
  });

  it.each([
    ['/rest/people', '34600100303'],
    ['/rest/notes', '34600100304'],
    ['/rest/noteTargets', '34600100305'],
  ])('leaves it once, and in its person, when it is killed right after Twenty did %s', async (path, phone) => {
    const before = twenty.requests.length;
    // Twenty keeps it and never answers, and the process is dead before it knows.
    const killed = new Promise<void>((resolve) => {
      twenty.trouble = (request) => (isPost(path, request) ? 'lost' : undefined);
      twenty.onWrite = (request) => isPost(path, request) && resolve(endConnector());
    });
    await arrive(messageOf(phone, 'at the worst moment'));
    await killed;
    twenty.trouble = twenty.onWrite = undefined;
    if (path === '/rest/notes') expect(twenty.notes().filter(({ people }) => !people.length)).toHaveLength(1);

    await startConnector();
    await vi.waitFor(async () => expect(await status()).toMatchObject({ waiting: 0 }), {
      timeout: 60_000,
      interval: 200,
    });
    await eventually(() => expect(notesOf(phone)).toHaveLength(1));
    expect(peopleOf(phone)).toHaveLength(1);
    expect(twenty.notes().filter(({ people }) => people.length !== 1)).toEqual([]);
    expect(twenty.requests.slice(before).filter((request) => isPost('/rest/people', request))).toHaveLength(1);
  });

  it('erases a person when it is asked to, and does not bring them back', async () => {
    expect(await ctl('erase', ANA, '--contact')).toEqual({ known: true, toRemove: 3, mayRemain: true });
    await eventually(() => expect(peopleOf(ANA)).toEqual([]));
    await endConnector('SIGTERM');
    await startConnector();
    await arrive(messageOf('34600100310', 'after the erasure'));
    await eventually(() => expect(notesOf('34600100310')).toHaveLength(1));
    expect(peopleOf(ANA)).toEqual([]);
    expect(twenty.tables.notes.size).toBe(4);
  });

  it('writes no key, phone or message in its output', () => {
    const all = output.join('');
    expect(all).toContain('CRM connector of "support" with twenty');
    for (const secret of [TWENTY_KEY, TOKEN, instanceKey, '346001003', 'worst moment', 'blue'])
      expect(all).not.toContain(secret);
  });
});
