import { ChildProcess, execFileSync, spawn } from 'child_process';
import { once } from 'events';
import { createServer, Server } from 'http';
import { json } from 'stream/consumers';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { API_PORT, DATABASE_URI as SHARED_URI, databaseClient, GLOBAL_API_KEY } from './env';
import { apiEnv, waitForHttp } from './global-setup';

// Somebody asks to join a group, as whoever uses the API lives it: the notification of WhatsApp enters by the socket, the
// notice reaches a webhook, and the order to admit them leaves. Real API, Baileys, Postgres and Redis; simulated WhatsApp.
const PORT = API_PORT + 1;
const CONTROL_PORT = API_PORT + 2;
const HOOK_PORT = API_PORT + 3;
const API = `http://127.0.0.1:${PORT}`;
const instance = `join-${Date.now().toString(36)}`;
const databaseName = instance.replace('-', '_');
const DATABASE_URI = Object.assign(new URL(SHARED_URI), { pathname: `/${databaseName}` }).href;

type Json = Record<string, any>;
type Node = { tag: string; attrs?: Record<string, string>; content?: Node[] };

const group = '120363000000000002@g.us';
const community = '120363000000000001@g.us';
/** Made up, and another in each test: what is learned of one does not help the next. */
let last = 10;
const somebody = () => {
  last += 1;
  return { lid: `2000000000000${last}@lid`, pn: `346000000${last}@s.whatsapp.net` };
};

const children: ChildProcess[] = [];
let hook: Server;
let heard: Json[] = [];
let notifications = 0;

async function call(method: string, path: string, data?: Json) {
  const inQuery = method === 'GET' && data ? `?${new URLSearchParams(data)}` : '';
  const res = await fetch(`${API}/${path.replace('*', instance)}${inQuery}`, {
    method,
    headers: { apikey: GLOBAL_API_KEY, 'content-type': 'application/json' },
    body: method === 'GET' ? undefined : JSON.stringify(data ?? {}),
  });
  return { status: res.status, body: (await res.json()) as any };
}

async function control(path: string, data?: Json) {
  const res = await fetch(`http://127.0.0.1:${CONTROL_PORT}/${path}`, {
    method: data ? 'POST' : 'GET',
    body: data && JSON.stringify(data),
  });
  return res.json() as any;
}

/** A notification of the group, as WhatsApp Web reads it. Each one has its own id. */
async function notify(request: Node, attrs: Record<string, string> = {}) {
  notifications += 1;
  const node = {
    tag: 'notification',
    attrs: { from: group, type: 'w:gp2', id: `N${notifications}`, t: '1700000000', ...attrs },
    content: [request],
  };
  await control('receive', node);
  return node;
}
const created = (attrs: Record<string, string> = { request_method: 'invite_link' }, content?: Node[]): Node => ({
  tag: 'created_membership_requests',
  attrs,
  content,
});
const revoked = (...jids: string[]): Node => ({
  tag: 'revoked_membership_requests',
  content: jids.map((jid) => ({ tag: 'participant', attrs: { jid } })),
});
/** Somebody asks by the link: the notification comes from them. */
const asks = ({ lid, pn }: { lid: string; pn?: string }, attrs: Record<string, string> = {}) =>
  notify(created(), { participant: lid, ...(pn ? { participant_pn: pn } : {}), ...attrs });

/** All the notices of the test, once the one of somebody who asks after them has arrived. */
async function notices(): Promise<Json[]> {
  const marker = somebody();
  await asks(marker);
  await vi.waitFor(() => expect(heard.at(-1)?.data.participant).toBe(marker.lid), { timeout: 10_000, interval: 50 });
  return heard
    .slice(0, -1)
    .filter(({ event }) => event === 'group.join.request')
    .map(({ data }) => data);
}

/** Waits until the API has gone through all that came before, with something else that goes through the same queue. */
async function settled() {
  const { pn } = somebody();
  await control('receive', { tag: 'presence', attrs: { from: pn, type: 'available' } });
  await vi.waitFor(() => expect(heard.at(-1)?.data.id).toBe(pn), { timeout: 10_000, interval: 50 });
}

const answers = (action: string, ...people: Record<string, string>[]) =>
  control('reply', {
    match: 'membership_requests_action',
    node: {
      tag: 'iq',
      attrs: { type: 'result' },
      content: [
        {
          tag: 'membership_requests_action',
          content: [{ tag: action, content: people.map((attrs) => ({ tag: 'participant', attrs })) }],
        },
      ],
    },
  });
const approve = (...participants: string[]) =>
  call('POST', 'group/updateJoinRequests/*', { groupJid: group, action: 'approve', participants });

/** Everything asked to WhatsApp, except what goes on its own: the pings, and the picture of who brings their name. */
const asked = async () =>
  ((await control('sent')) as Json[]).filter(
    ({ tag, attrs }) => tag === 'iq' && !['w:p', 'w:profile:picture'].includes(attrs.xmlns),
  );
const order = (to: string, action: string, ...people: Record<string, string>[]) => ({
  tag: 'iq',
  attrs: { to, type: 'set', xmlns: 'w:g2', id: expect.any(String) },
  content: [
    {
      tag: 'membership_requests_action',
      attrs: {},
      content: [{ tag: action, attrs: {}, content: people.map((attrs) => ({ tag: 'participant', attrs })) }],
    },
  ],
});

const listenTo = (...events: string[]) =>
  call('POST', 'webhook/set/*', {
    webhook: { enabled: true, url: `http://127.0.0.1:${HOOK_PORT}/`, events },
  });

beforeAll(async () => {
  hook = createServer(async (req, res) => {
    heard.push((await json(req)) as Json);
    res.end();
  }).listen(HOOK_PORT, '127.0.0.1');

  const env = {
    ...apiEnv(),
    DATABASE_CONNECTION_URI: DATABASE_URI,
    SERVER_PORT: String(PORT),
    SERVER_URL: API,
    SIMULATED_WHATSAPP_PORT: String(CONTROL_PORT),
    CACHE_REDIS_PREFIX_KEY: instance,
    VOIP_ENABLED: 'false',
    // The webhook of the test is in this machine.
    OUTBOUND_ALLOW_PRIVATE_NETWORK: 'true',
  };
  execFileSync('npx', ['prisma', 'migrate', 'deploy', '--schema', 'prisma/postgresql-schema.prisma'], { env });
  const api = spawn(process.execPath, ['--import', './test/support/simulated-whatsapp.mjs', 'dist/main.js'], {
    env,
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  children.push(api);
  await waitForHttp(`${API}/`, api, 120_000);
  await call('POST', 'instance/create', { instanceName: instance, integration: 'WHATSAPP-BAILEYS', qrcode: true });
  await vi.waitFor(
    async () => expect((await call('GET', 'instance/connectionState/*')).body.instance?.state).toBe('open'),
    { timeout: 20_000, interval: 250 },
  );
  expect((await listenTo('GROUP_JOIN_REQUEST')).status).toBe(201);
});

afterAll(async () => {
  for (const child of children) {
    if (child.exitCode !== null) continue;
    child.kill('SIGTERM');
    await once(child, 'exit');
  }
  hook?.close();
  const admin = databaseClient(SHARED_URI);
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`);
  await admin.end();
});

beforeEach(async () => {
  await control('reset', {});
  heard = [];
});

describe('the notice of who asks to join', () => {
  it('reaches the webhook with the group, the person, their phone and how they came, and the order admits them', async () => {
    const ana = somebody();
    const { attrs } = await asks(ana, { notify: 'Ana' });

    await vi.waitFor(() => expect(heard).toHaveLength(1), { timeout: 10_000 });
    expect(heard[0]).toMatchObject({ event: 'group.join.request', instance });
    expect(heard[0].data).toEqual({
      id: group,
      action: 'created',
      participant: ana.lid,
      participantPn: ana.pn,
      name: 'Ana',
      method: 'invite_link',
      author: ana.lid,
      authorPn: ana.pn,
      communityJid: null,
      timestamp: 1700000000,
      notificationId: attrs.id,
      reason: null,
    });

    await answers('approve', { jid: ana.lid });
    const { status, body } = await approve(heard[0].data.participant);
    expect(status).toBe(201);
    expect(body).toEqual({
      allDone: true,
      participants: [{ jid: ana.lid, lid: ana.lid, phoneNumber: ana.pn, status: '200', done: true, reason: null }],
    });
    // The same as WhatsApp Web, and nothing else is asked.
    expect(await asked()).toEqual([order(group, 'approve', { jid: ana.lid, phone_number: ana.pn })]);
  });

  it('says that the phone is not known, and the order goes with the LID alone', async () => {
    const { lid } = somebody();
    await asks({ lid });
    expect(await notices()).toMatchObject([
      { action: 'created', participant: lid, participantPn: null, authorPn: null },
    ]);

    await answers('approve', { jid: lid });
    expect((await approve(lid)).body).toMatchObject({ allDone: true, participants: [{ jid: lid, phoneNumber: null }] });
    expect(await asked()).toEqual([order(group, 'approve', { jid: lid })]);
  });

  it('tells who withdraws, and who asks again after it', async () => {
    const ana = somebody();
    await asks(ana);
    await notify(revoked(ana.lid), { participant: ana.lid, participant_pn: ana.pn });
    await asks(ana);

    const about = { id: group, participant: ana.lid, participantPn: ana.pn };
    expect(await notices()).toMatchObject([
      { ...about, action: 'created' },
      { ...about, action: 'revoked', method: null },
      { ...about, action: 'created' },
    ]);
  });

  it('is sent once when WhatsApp repeats it', async () => {
    const ana = somebody();
    const first = await asks(ana);
    await control('receive', first);
    await control('receive', first);
    expect(await notices()).toHaveLength(1);
  });

  it('names each person when a member adds several, not the member', async () => {
    const [member, ana, hugo] = [somebody(), somebody(), somebody()];
    const people = [
      { tag: 'requested_user', attrs: { jid: ana.lid, phone_number: ana.pn } },
      { tag: 'requested_user', attrs: { jid: hugo.lid } },
    ];
    const by = { participant: member.lid, participant_pn: member.pn, notify: 'Member' };
    await notify(created({ request_method: 'non_admin_add' }, people), by);

    const about = { action: 'created', method: 'non_admin_add', author: member.lid, authorPn: member.pn, name: null };
    expect(await notices()).toMatchObject([
      { ...about, participant: ana.lid, participantPn: ana.pn },
      { ...about, participant: hugo.lid, participantPn: null },
    ]);
  });

  it('tells apart who is rejected, each one, and never gives the phone of the administrator as theirs', async () => {
    const [admin, ana, hugo] = [somebody(), somebody(), somebody()];
    await notify(revoked(ana.lid, hugo.lid), { participant: admin.lid, participant_pn: admin.pn });

    const about = { action: 'rejected', author: admin.lid, authorPn: admin.pn, participantPn: null };
    expect(await notices()).toMatchObject([
      { ...about, participant: ana.lid },
      { ...about, participant: hugo.lid },
    ]);
  });

  it('comes from a community in the same way, and from a group that is asked for through its community', async () => {
    const [ana, hugo] = [somebody(), somebody()];
    await asks(ana, { from: community });
    await notify(created({ request_method: 'linked_group_join', parent_group_jid: community }), {
      participant: hugo.lid,
    });
    // The order of the webhooks is by chat, and these are two.
    await notices();
    await vi.waitFor(() => expect(heard).toHaveLength(3));

    const about = (person: string) => heard.find(({ data }) => data.participant === person)?.data;
    expect(about(ana.lid)).toMatchObject({ id: community, communityJid: null });
    expect(about(hugo.lid)).toMatchObject({ id: group, communityJid: community, method: 'linked_group_join' });

    await answers('reject', { jid: ana.lid });
    const data = { communityJid: community, action: 'reject', participants: [ana.lid] };
    expect((await call('POST', 'community/updateJoinRequests/*', data)).body).toMatchObject({ allDone: true });
    expect(await asked()).toEqual([order(community, 'reject', { jid: ana.lid, phone_number: ana.pn })]);
  });

  it('does not reach whoever chose other events before, nor whoever ignores the groups', async () => {
    await listenTo('GROUP_PARTICIPANTS_UPDATE', 'PRESENCE_UPDATE');
    await asks(somebody());
    await settled();
    await listenTo('GROUP_JOIN_REQUEST', 'PRESENCE_UPDATE');

    const settings = { rejectCall: false, msgCall: '', groupsIgnore: true, alwaysOnline: false, readMessages: false };
    const set = (groupsIgnore: boolean) =>
      call('POST', 'settings/set/*', { ...settings, groupsIgnore, readStatus: false, syncFullHistory: false });
    expect((await set(true)).status).toBe(201);
    await asks(somebody());
    await settled();
    await set(false);

    expect(await notices()).toEqual([]);
  });
});

describe('the answer to who asks to join', () => {
  it('says who is in and who is not when WhatsApp refuses one of two', async () => {
    const [ana, hugo] = [somebody(), somebody()];
    await answers('approve', { jid: ana.lid }, { jid: hugo.lid, error: '500' });

    const { status, body } = await approve(ana.lid, hugo.lid);
    expect(status).toBe(201);
    expect(body).toMatchObject({
      allDone: false,
      participants: [
        { jid: ana.lid, status: '200', done: true, reason: null },
        { jid: hugo.lid, status: '500', done: false, reason: 'The group is full' },
      ],
    });
  });

  it('does not take an empty answer for a success', async () => {
    const { lid } = somebody();
    await answers('approve');
    expect((await approve(lid)).body).toMatchObject({
      allDone: false,
      participants: [{ jid: lid, status: 'unknown', done: null, reason: expect.stringContaining('did not say') }],
    });
  });

  it('says that it may have been done when no answer comes, and does not try again', async () => {
    await control('reply', { match: 'membership_requests_action', silent: true });
    const { status, body } = await approve(somebody().lid);

    expect(status).toBe(504);
    const [, failure] = body.response.message;
    expect(failure).toMatchObject({ code: 408, outcomeUnknown: true });
    expect(failure.advice).toContain('before repeating it');
    expect(await asked()).toHaveLength(1);
  });

  it('says that this number is no longer an administrator', async () => {
    const error = { tag: 'error', attrs: { code: '403', text: 'forbidden' } };
    await control('reply', {
      match: 'membership_requests_action',
      node: { tag: 'iq', attrs: { type: 'error' }, content: [error] },
    });
    const { status, body } = await approve(somebody().lid);

    expect(status).toBe(400);
    const [, failure] = body.response.message;
    expect(failure).toMatchObject({ code: 403, reason: 'forbidden' });
    expect(failure.advice).toContain('administrators');
    expect(await asked()).toHaveLength(1);
  });

  it('sends the LID of who was asked for by phone, once, with what the list of requests said', async () => {
    const ana = somebody();
    const request = { jid: ana.lid, phone_number: ana.pn, request_method: 'invite_link', request_time: '1700000000' };
    await control('reply', {
      match: 'membership_approval_requests',
      node: {
        tag: 'iq',
        attrs: { type: 'result' },
        content: [
          { tag: 'membership_approval_requests', content: [{ tag: 'membership_approval_request', attrs: request }] },
        ],
      },
    });
    expect((await call('GET', 'group/joinRequests/*', { groupJid: group })).body).toEqual({ requests: [request] });

    await control('reset', {});
    await answers('approve', { jid: ana.lid });
    const phone = ana.pn.split('@')[0];
    expect((await approve(phone, ana.lid)).body).toEqual({
      allDone: true,
      participants: [{ jid: ana.pn, lid: ana.lid, phoneNumber: ana.pn, status: '200', done: true, reason: null }],
    });
    expect(await asked()).toEqual([order(group, 'approve', { jid: ana.lid, phone_number: ana.pn })]);
  });

  it('sends the phone when there is no LID, without looking for it', async () => {
    const { pn } = somebody();
    await answers('approve', { jid: pn });
    expect((await approve(pn)).body).toMatchObject({ allDone: true, participants: [{ jid: pn, lid: null }] });
    expect(await asked()).toEqual([order(group, 'approve', { jid: pn })]);
  });
});

describe('accepting with rules', () => {
  /** What WhatsApp lists of who asks. */
  const lists = (...people: Record<string, string>[]) =>
    control('reply', {
      match: 'membership_approval_requests',
      node: {
        tag: 'iq',
        attrs: { type: 'result' },
        content: [
          {
            tag: 'membership_approval_requests',
            content: people.map((attrs) => ({
              tag: 'membership_approval_request',
              attrs: { request_method: 'invite_link', request_time: '1700000000', ...attrs },
            })),
          },
        ],
      },
    });
  const listed = ({ lid, pn }: { lid: string; pn: string }) => ({ jid: lid, phone_number: pn });
  const write = (rules: Json) => call('POST', 'group/joinRules/*', rules);
  /** The two events of somebody: the notice, and what the rules did. */
  const eventsOf = async (person: string) => {
    const about = () => heard.map(({ data }) => data).filter(({ participant }) => participant === person);
    await vi.waitFor(() => expect(about()).toHaveLength(2), { timeout: 20_000, interval: 50 });
    return about();
  };
  const reads = async () => (await asked()).filter(({ attrs }) => attrs.type === 'get');
  const orders = async () => (await asked()).filter(({ attrs }) => attrs.type === 'set');

  afterAll(() => write({ enabled: false }));

  it('are off, and stay off until they say how many people a day', async () => {
    expect((await call('GET', 'group/joinRules/*')).body).toMatchObject({ enabled: false, rules: [], lastDay: [] });
    const rules = [{ groupJid: group, phonePrefixes: ['346'] }];
    expect((await write({ enabled: true, rules })).status).toBe(400);
    expect((await write({ enabled: true, perDay: 5, rules: [{ groupJid: group }] })).status).toBe(400);

    const ana = somebody();
    await asks(ana);
    expect(await notices()).toHaveLength(1);
    expect(await asked()).toEqual([]);

    const { status, body } = await write({ enabled: true, perDay: 5, secondsBetween: 5, rules });
    expect(status).toBe(201);
    expect(body).toEqual({ enabled: true, perDay: 5, secondsBetween: 5, rules, stopped: null, lastDay: [] });
  });

  it('let in whoever meets them, tell it, and go on receiving while they wait for WhatsApp', async () => {
    const [ana, zoe] = [somebody(), { ...somebody(), pn: '15550100009@s.whatsapp.net' }];
    await lists(listed(ana), listed(zoe));
    await answers('approve', { jid: ana.lid });
    await asks(ana);
    await asks(zoe);

    expect(await eventsOf(ana.lid)).toMatchObject([
      { action: 'created', reason: null },
      { action: 'approved', participantPn: ana.pn, reason: null },
    ]);
    expect(await eventsOf(zoe.lid)).toMatchObject([
      { action: 'created', reason: null },
      { action: 'needs_review', reason: expect.stringContaining('meets no rule') },
    ]);
    expect(await reads()).toHaveLength(1);
    expect(await orders()).toEqual([order(group, 'approve', { jid: ana.lid, phone_number: ana.pn })]);
    await vi.waitFor(async () =>
      expect((await call('GET', 'group/joinRules/*')).body.lastDay).toMatchObject([
        { groupJid: group, person: ana.pn, decision: 'approved' },
      ]),
    );
  });

  it('do not let in again whoever an administrator took out, and do let in whoever left', async () => {
    const [admin, out, left] = [somebody(), somebody(), somebody()];
    const leaves = ({ lid, pn }: typeof out, by: typeof out) =>
      notify(
        { tag: 'remove', content: [{ tag: 'participant', attrs: { jid: lid, phone_number: pn } }] },
        { participant: by.lid, participant_pn: by.pn, addressing_mode: 'lid' },
      );
    await leaves(out, admin);
    await leaves(left, left);
    const db = databaseClient(DATABASE_URI);
    await db.connect();
    const kept = `SELECT person FROM "JoinDecision" WHERE decision = 'kept_out' ORDER BY person`;
    await vi.waitFor(
      async () => expect((await db.query(kept)).rows).toEqual([{ person: out.lid }, { person: out.pn }]),
      {
        timeout: 10_000,
      },
    );
    await db.end();

    await lists(listed(out), listed(left));
    await answers('approve', { jid: left.lid });
    await asks(out);
    await asks(left);
    expect((await eventsOf(out.lid))[1]).toMatchObject({
      action: 'needs_review',
      reason: expect.stringContaining('turned them away'),
    });
    expect((await eventsOf(left.lid))[1]).toMatchObject({ action: 'approved' });
  });

  it('do not let in, after a disconnection, whoever was rejected during it and asks again', async () => {
    const [admin, ana] = [somebody(), somebody()];
    const pending = (receivedPendingNotifications: boolean) =>
      control('emit', { event: 'connection.update', data: { receivedPendingNotifications } });
    await lists(listed(ana));
    await answers('approve', { jid: ana.lid });
    // WhatsApp says that it is open before it has sent all that it kept.
    await pending(false);
    await asks(ana);
    await vi.waitFor(() => expect(heard).toHaveLength(1), { timeout: 10_000, interval: 50 });
    // More than the seconds between one person and the next.
    await new Promise((resolve) => setTimeout(resolve, 6000));
    expect(await asked()).toEqual([]);

    await notify(revoked(ana.lid), { participant: admin.lid, participant_pn: admin.pn });
    await asks(ana);
    await pending(true);
    const about = () => heard.map(({ data }) => data).filter(({ participant }) => participant === ana.lid);
    await vi.waitFor(() => expect(about().at(-1)).toMatchObject({ action: 'needs_review' }), { timeout: 10_000 });
    expect(about().map(({ action }) => action)).toEqual(['created', 'rejected', 'created', 'needs_review']);
    expect(await orders()).toEqual([]);
  });

  it('do not hold the messages while WhatsApp does not answer, and leave the person for later', async () => {
    const ana = somebody();
    await listenTo('GROUP_JOIN_REQUEST', 'PRESENCE_UPDATE');
    await control('reply', { match: 'membership_approval_requests', silent: true });
    await asks(ana);
    await vi.waitFor(async () => expect(await reads()).toHaveLength(1), { timeout: 10_000, interval: 50 });
    await settled();
    expect(heard.filter(({ data }) => data.participant === ana.lid)).toHaveLength(1);

    expect((await eventsOf(ana.lid))[1]).toMatchObject({ action: 'needs_review' });
    expect(await orders()).toEqual([]);
    await listenTo('GROUP_JOIN_REQUEST');
  });

  it('stop when WhatsApp refuses an order, and at the limit of the day', async () => {
    const [ana, leo] = [somebody(), somebody()];
    await lists(listed(ana), listed(leo));
    await control('reply', {
      match: 'membership_requests_action',
      node: {
        tag: 'iq',
        attrs: { type: 'error' },
        content: [{ tag: 'error', attrs: { code: '403', text: 'forbidden' } }],
      },
    });
    await asks(ana);
    await asks(leo);
    expect((await eventsOf(ana.lid))[1]).toMatchObject({
      action: 'needs_review',
      reason: expect.stringContaining('forbidden'),
    });
    expect((await eventsOf(leo.lid))[1].reason).toMatch(/^The rules are stopped/);
    expect(await orders()).toHaveLength(1);
    const { stopped, lastDay } = (await call('GET', 'group/joinRules/*')).body;
    expect(stopped).toContain('forbidden');

    // Those already asked for are in the database, so a restart does not begin the day again.
    const next = await write({ enabled: true, perDay: lastDay.length });
    expect(next.body).toMatchObject({ stopped: null, perDay: 3 });
    const zoe = somebody();
    await asks(zoe);
    expect((await eventsOf(zoe.lid))[1].reason).toContain('limit');
    expect(await orders()).toHaveLength(1);
  });
});
