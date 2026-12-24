import { getMediaKeys } from 'baileys';
import { ChildProcess, execFileSync, spawn } from 'child_process';
import { createDecipheriv } from 'crypto';
import { once } from 'events';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { API_PORT, DATABASE_URI as SHARED_URI, databaseClient, GLOBAL_API_KEY } from './env';
import { apiEnv, waitForHttp } from './global-setup';

// A second API whose Baileys talks to a simulated WhatsApp: real routes, service, Baileys and Postgres.
const PORT = API_PORT + 1;
const CONTROL_PORT = API_PORT + 2;
const API = `http://127.0.0.1:${PORT}`;
const instance = `features-${Date.now().toString(36)}`;
// Its own database: the messages sent here would change the planner statistics other suites check.
const databaseName = instance.replace('-', '_');
const DATABASE_URI = Object.assign(new URL(SHARED_URI), { pathname: `/${databaseName}` }).href;

const community = '120363000000000001@g.us';
const group = '120363000000000002@g.us';
const channel = '120363000000000003@newsletter';
const phone = ['346', '00000001'].join('');
const person = `${phone}@s.whatsapp.net`;
const invite = 'AbCdEfGhIjKlMnOpQrStUv';

type Node = { tag: string; attrs?: Record<string, string>; content?: Node[] | string; base64?: string };
type Json = Record<string, any>;

let api: ChildProcess;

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
/** Answers with `node` the stanzas that contain `match`; the last one set wins. */
const reply = (match: string, node: Node, times?: number) => control('reply', { match, node, times });
const iq = (...content: Node[]): Node => ({ tag: 'iq', attrs: { type: 'result' }, content });
const refusal = (code: string, text: string): Node => ({
  tag: 'iq',
  attrs: { type: 'error' },
  content: [{ tag: 'error', attrs: { code, text } }],
});
const graphql = (data: Json): Node => iq({ tag: 'result', content: JSON.stringify(data) });
const sent = async () => JSON.stringify(await control('sent'));

const query = async (text: string) => {
  const db = databaseClient(DATABASE_URI);
  await db.connect();
  const { rows } = await db.query(text);
  await db.end();
  return rows;
};

const groupNode = (jid: string, ...content: Node[]): Node => ({
  tag: 'group',
  attrs: { id: jid.split('@')[0], subject: 'Vecinos', creation: '1700000000', s_t: '1700000000', size: '1' },
  content: [...content, { tag: 'participant', attrs: { jid: person, type: 'admin' } }],
});
const communityNode = groupNode(community, { tag: 'parent' });
// The account of the simulated transport.
const me = ['346', '00000000@s.whatsapp.net'].join('');
const myLid = '100000000000001@lid';
const ownCommunity = (...participants: Record<string, string>[]) =>
  groupNode(community, { tag: 'parent' }, ...participants.map((attrs) => ({ tag: 'participant', attrs })));
const linkedNode = groupNode(group, { tag: 'linked_parent', attrs: { jid: community } });

beforeAll(async () => {
  const env = {
    ...apiEnv(),
    DATABASE_CONNECTION_URI: DATABASE_URI,
    SERVER_PORT: String(PORT),
    SERVER_URL: API,
    SIMULATED_WHATSAPP_PORT: String(CONTROL_PORT),
    CACHE_REDIS_PREFIX_KEY: instance,
    VOIP_ENABLED: 'false',
  };
  // Creates the database. The global setup already copied the migrations of the provider.
  execFileSync('npx', ['prisma', 'migrate', 'deploy', '--schema', 'prisma/postgresql-schema.prisma'], { env });
  api = spawn(process.execPath, ['--import', './test/support/simulated-whatsapp.mjs', 'dist/main.js'], {
    env,
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  await waitForHttp(`${API}/`, api, 120_000);
  await call('POST', 'instance/create', { instanceName: instance, integration: 'WHATSAPP-BAILEYS', qrcode: true });
  await vi.waitFor(
    async () => expect((await call('GET', 'instance/connectionState/*')).body.instance?.state).toBe('open'),
    { timeout: 20_000, interval: 250 },
  );
  // New instances start with limits, which would run out here: they have their own tests below.
  await query('UPDATE "Instance" SET "sendLimits" = NULL');
});

afterAll(async () => {
  if (api?.exitCode === null) {
    api.kill('SIGTERM');
    await once(api, 'exit');
  }
  const admin = databaseClient(SHARED_URI);
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`);
  await admin.end();
});

beforeEach(() => control('reset', {}));

type Case = {
  route: string;
  data?: Json;
  /** Data the API must reject before asking WhatsApp anything. */
  invalid?: Json;
  /** Answers of WhatsApp: text to find in the stanza, and the node. */
  answers?: [string, Node][];
  /** Text of the stanza that must have left. */
  asks: string[];
  gives: Json;
};

const updated = { update: 'success' };
const cases: Case[] = [
  // Communities
  {
    route: 'POST community/create/*',
    data: { subject: 'Vecinos', description: 'Avisos' },
    invalid: { subject: '  ' },
    answers: [
      ['"request":"interactive"', iq(communityNode)],
      ['"tag":"create"', iq({ tag: 'group', attrs: { id: community.split('@')[0] } })],
    ],
    asks: ['"subject":"Vecinos"', '"tag":"parent"', 'Avisos'],
    gives: { created: true, community: { id: community, subject: 'Vecinos' } },
  },
  {
    route: 'GET community/find/*',
    data: { communityJid: community },
    invalid: { communityJid: person },
    answers: [['"request":"interactive"', iq(communityNode)]],
    asks: [`"to":"${community}"`],
    gives: { id: community, isCommunity: true },
  },
  {
    route: 'GET community/fetchAll/*',
    answers: [['"tag":"participating"', iq({ tag: 'groups', content: [communityNode, linkedNode] })]],
    asks: ['"tag":"participating"'],
    gives: [{ id: community }] as any,
  },
  {
    route: 'GET community/linkedGroups/*',
    data: { communityJid: community },
    invalid: {},
    answers: [
      ['"request":"interactive"', iq(communityNode)],
      ['"tag":"sub_groups"', iq({ tag: 'sub_groups', content: [linkedNode] })],
    ],
    asks: ['"tag":"sub_groups"'],
    gives: { communityJid: community, isCommunity: true, linkedGroups: [{ id: group, subject: 'Vecinos' }] },
  },
  {
    route: 'GET community/participants/*',
    data: { communityJid: community },
    invalid: { communityJid: 'x' },
    answers: [['"request":"interactive"', iq(communityNode)]],
    asks: [`"to":"${community}"`],
    gives: { participants: [{ id: person, admin: 'admin' }] },
  },
  {
    route: 'POST community/linkGroup/*',
    data: { communityJid: community, groupJid: group },
    invalid: { communityJid: community },
    answers: [
      ['"request":"interactive"', iq(linkedNode)],
      ['"tag":"links"', iq({ tag: 'links' })],
    ],
    asks: ['"link_type":"sub_group"', `"to":"${community}"`, `"jid":"${group}"`],
    gives: { communityJid: community, groupJid: group, linked: true },
  },
  {
    route: 'POST community/unlinkGroup/*',
    data: { communityJid: community, groupJid: group },
    invalid: { groupJid: group },
    answers: [
      ['"request":"interactive"', iq(groupNode(group))],
      ['"tag":"unlink"', iq({ tag: 'unlink' })],
    ],
    asks: ['"unlink_type":"sub_group"', `"jid":"${group}"`],
    gives: { linked: false },
  },
  {
    route: 'POST community/createGroup/*',
    data: { communityJid: community, subject: 'Escalera', participants: [phone] },
    invalid: { communityJid: community, subject: 'Escalera', participants: ['ana'] },
    answers: [
      ['"request":"interactive"', iq(linkedNode)],
      ['"tag":"create"', iq({ tag: 'group', attrs: { id: group.split('@')[0] } })],
    ],
    asks: ['"tag":"linked_parent"', `"jid":"${community}"`, `"jid":"${person}"`],
    gives: { created: true, group: { id: group, linkedParent: community }, notAdded: [] },
  },
  {
    route: 'GET community/inviteCode/*',
    data: { communityJid: community },
    invalid: {},
    answers: [['"tag":"invite"', iq({ tag: 'invite', attrs: { code: invite } })]],
    asks: ['"type":"get"', '"tag":"invite"'],
    gives: { inviteCode: invite, inviteUrl: `https://chat.whatsapp.com/${invite}` },
  },
  {
    route: 'POST community/revokeInviteCode/*',
    data: { communityJid: community },
    invalid: {},
    answers: [['"tag":"invite"', iq({ tag: 'invite', attrs: { code: invite } })]],
    asks: ['"type":"set"', '"tag":"invite"'],
    gives: { inviteCode: invite },
  },
  {
    route: 'GET community/inviteInfo/*',
    data: { inviteCode: invite },
    invalid: { inviteCode: `https://chat.whatsapp.com/${invite}` },
    answers: [['"tag":"invite"', iq(communityNode)]],
    asks: [`"code":"${invite}"`],
    gives: { id: community },
  },
  {
    route: 'POST community/acceptInviteCode/*',
    data: { inviteCode: invite },
    invalid: { inviteCode: 'x' },
    answers: [['"tag":"invite"', iq({ tag: 'community', attrs: { jid: community } })]],
    asks: [`"code":"${invite}"`],
    gives: { requested: true, communityJid: community },
  },
  {
    route: 'POST community/acceptPrivateInvite/*',
    data: { communityJid: community, inviteCode: invite, inviteExpiration: 1900000000, inviter: phone },
    invalid: { communityJid: community, inviteCode: invite, inviter: phone },
    asks: ['"tag":"accept"', `"code":"${invite}"`, '"expiration":"1900000000"', `"admin":"${person}"`],
    gives: { requested: true, communityJid: community },
  },
  {
    route: 'POST community/revokePrivateInvite/*',
    data: { communityJid: community, participant: phone },
    invalid: { communityJid: community },
    asks: ['"tag":"revoke"', `"jid":"${person}"`],
    gives: { revoked: true },
  },
  {
    route: 'POST community/updateParticipant/*',
    data: { communityJid: community, action: 'remove', participants: [phone] },
    invalid: { communityJid: community, action: 'expel', participants: [phone] },
    answers: [
      ['"tag":"remove"', iq({ tag: 'remove', content: [{ tag: 'participant', attrs: { jid: person, error: '404' } }] })],
    ],
    asks: ['"linked_groups":"true"', `"jid":"${person}"`],
    gives: { participants: [{ jid: person, status: '404' }] },
  },
  {
    route: 'GET community/joinRequests/*',
    data: { communityJid: community },
    invalid: {},
    answers: [
      [
        'membership_approval_requests',
        iq({
          tag: 'membership_approval_requests',
          content: [{ tag: 'membership_approval_request', attrs: { jid: person, request_method: 'InviteLink' } }],
        }),
      ],
    ],
    asks: ['membership_approval_requests'],
    gives: { requests: [{ jid: person, request_method: 'InviteLink' }] },
  },
  {
    route: 'POST community/updateJoinRequests/*',
    data: { communityJid: community, action: 'approve', participants: [person] },
    invalid: { communityJid: community, action: 'approve', participants: [] },
    answers: [
      [
        'membership_requests_action',
        iq({
          tag: 'membership_requests_action',
          content: [{ tag: 'approve', content: [{ tag: 'participant', attrs: { jid: person } }] }],
        }),
      ],
    ],
    asks: ['"tag":"approve"', `"jid":"${person}"`],
    gives: { participants: [{ jid: person, status: '200' }] },
  },
  {
    route: 'POST community/updateSubject/*',
    data: { communityJid: community, subject: 'Nuevo' },
    invalid: { communityJid: community, subject: 'x'.repeat(101) },
    asks: ['"tag":"subject"', 'Nuevo'],
    gives: updated,
  },
  {
    route: 'POST community/updateDescription/*',
    data: { communityJid: community, description: 'Horario' },
    invalid: { communityJid: community },
    answers: [['"request":"interactive"', iq(communityNode)]],
    asks: ['"tag":"description"', 'Horario'],
    gives: updated,
  },
  {
    route: 'POST community/updateSetting/*',
    data: { communityJid: community, action: 'not_allow_non_admin_sub_group_creation' },
    invalid: { communityJid: community, action: 'close' },
    asks: [`"to":"${community}","type":"set","xmlns":"w:g2"`, '"content":[{"tag":"not_allow_non_admin_sub_group_creation","attrs":{}}]'],
    gives: updated,
  },
  {
    route: 'POST community/toggleEphemeral/*',
    data: { communityJid: community, expiration: 86400 },
    invalid: { communityJid: community, expiration: 5 },
    asks: ['"tag":"ephemeral"', '"expiration":"86400"'],
    gives: updated,
  },
  {
    route: 'DELETE community/leave/*',
    data: { communityJid: community },
    invalid: {},
    answers: [['"request":"interactive"', iq(communityNode)]],
    asks: ['"tag":"leave"', `"id":"${community}"`],
    gives: { communityJid: community, leave: true },
  },
  {
    route: 'DELETE community/deactivate/*',
    data: { communityJid: community },
    invalid: { communityJid: channel },
    answers: [['"request":"interactive"', iq(ownCommunity({ jid: me, type: 'superadmin' }))]],
    asks: [`"to":"${community}","type":"set","xmlns":"w:g2"`, '"content":[{"tag":"delete_parent","attrs":{}}]'],
    gives: { communityJid: community, deactivated: null },
  },
  // Channels
  {
    route: 'POST newsletter/create/*',
    data: { name: 'Ofertas', description: 'Cada lunes' },
    invalid: { description: 'Cada lunes' },
    answers: [
      ['Ofertas', graphql({ data: { xwa2_newsletter_create: { id: channel, thread_metadata: { name: { text: 'Ofertas' } } } } })],
    ],
    asks: ['Cada lunes'],
    gives: { id: channel, name: 'Ofertas' },
  },
  {
    route: 'GET newsletter/find/*',
    data: { inviteCode: invite },
    invalid: { inviteCode: invite, newsletterJid: channel },
    answers: [['INVITE', graphql({ data: { xwa2_newsletter: { id: channel } } })]],
    asks: [invite],
    gives: { id: channel },
  },
  {
    route: 'GET newsletter/messages/*',
    data: { newsletterJid: channel, count: '5' },
    invalid: { newsletterJid: channel, count: 'all' },
    answers: [
      [
        '"tag":"messages"',
        iq({
          tag: 'messages',
          attrs: { jid: channel, t: '1700000000' },
          content: [
            {
              tag: 'message',
              attrs: { id: 'POST1', server_id: '7', t: '1700000000', type: 'text' },
              content: [
                // proto.Message { conversation: 'hola' }
                { tag: 'plaintext', base64: Buffer.from('\n\x04hola').toString('base64') },
                { tag: 'views_count', attrs: { count: '12' } },
                { tag: 'reactions', content: [{ tag: 'reaction', attrs: { code: '👍', count: '2' } }] },
              ],
            },
            { tag: 'message', attrs: { server_id: '8' }, content: [{ tag: 'plaintext', base64: '/w==' }] },
          ],
        }),
      ],
    ],
    // The query of WhatsApp Web. Baileys 7.3.0 asked the channel for `message_updates`, and got no answer.
    asks: ['"to":"@s.whatsapp.net"', '"tag":"messages"', '"count":"5"', '"type":"jid"', `"jid":"${channel}"`],
    gives: {
      messages: [
        {
          id: 'POST1',
          serverId: '7',
          timestamp: 1700000000,
          views: 12,
          reactions: [{ code: '👍', count: 2 }],
          message: { conversation: 'hola' },
        },
        { id: null, serverId: '8', message: null },
      ],
    },
  },
  {
    route: 'POST newsletter/follow/*',
    data: { newsletterJid: channel },
    invalid: { newsletterJid: group },
    answers: [['24404358912487870', graphql({ data: { xwa2_newsletter_join_v2: { id: channel } } })]],
    asks: ['24404358912487870', channel],
    gives: { newsletterJid: channel, following: true },
  },
  {
    route: 'POST newsletter/unfollow/*',
    data: { newsletterJid: channel },
    invalid: {},
    answers: [['9767147403369991', graphql({ data: { xwa2_newsletter_leave_v2: { id: channel } } })]],
    asks: ['9767147403369991', channel],
    gives: { newsletterJid: channel, following: false },
  },
  {
    route: 'DELETE newsletter/delete/*',
    data: { newsletterJid: channel },
    invalid: { newsletterJid: group },
    answers: [
      ['JID', graphql({ data: { xwa2_newsletter: { id: channel, viewer_metadata: { role: 'OWNER' } } } })],
      ['30062808666639665', graphql({ data: { xwa2_newsletter_delete_v2: { id: channel } } })],
    ],
    asks: [`"query_id":"30062808666639665"},"content":${JSON.stringify(JSON.stringify({ variables: { newsletter_id: channel } }))}`],
    gives: { newsletterJid: channel, deleted: null },
  },
  {
    route: 'POST newsletter/publish/*',
    data: { newsletterJid: channel, text: 'Abrimos el lunes' },
    invalid: { newsletterJid: channel },
    asks: ['Abrimos el lunes', `"to":"${channel}"`],
    gives: { key: { remoteJid: channel, server_id: '101' }, message: { conversation: 'Abrimos el lunes' }, confirmed: true },
  },
  // The rest
  {
    route: 'POST message/pinMessage/*',
    data: { key: { id: 'ABC', remoteJid: person, fromMe: false }, action: 'pin', duration: '24h' },
    invalid: { key: { id: 'ABC', remoteJid: group, fromMe: false }, action: 'pin' },
    asks: ['"edit":"2"', `"to":"${person}"`],
    gives: { action: 'pin', duration: '24h', confirmed: true },
  },
  {
    route: 'POST call/createLink/*',
    data: { startTime: 1900000000 },
    invalid: { startTime: 1900000000000 },
    answers: [['link_create', { tag: 'call', content: [{ tag: 'link_create', attrs: { token: 'TOKEN1' } }] }]],
    asks: ['"media":"audio"', '"start_time":"1900000000"'],
    gives: { token: 'TOKEN1', url: 'https://call.whatsapp.com/voice/TOKEN1' },
  },
  {
    route: 'GET group/joinRequests/*',
    data: { groupJid: group },
    invalid: {},
    answers: [
      [
        'membership_approval_requests',
        iq({ tag: 'membership_approval_requests', content: [{ tag: 'membership_approval_request', attrs: { jid: person } }] }),
      ],
    ],
    asks: [`"to":"${group}"`],
    gives: { requests: [{ jid: person }] },
  },
  {
    route: 'POST group/updateJoinRequests/*',
    data: { groupJid: group, action: 'reject', participants: [phone] },
    invalid: { groupJid: group, action: 'reject' },
    answers: [
      [
        'membership_requests_action',
        iq({
          tag: 'membership_requests_action',
          content: [{ tag: 'reject', content: [{ tag: 'participant', attrs: { jid: person } }] }],
        }),
      ],
    ],
    asks: ['"tag":"reject"', `"jid":"${person}"`],
    gives: { participants: [{ jid: person, status: '200' }] },
  },
  {
    route: 'POST group/updateJoinApproval/*',
    data: { groupJid: group, mode: 'off' },
    invalid: { groupJid: group, mode: 'maybe' },
    asks: ['"tag":"group_join"', '"state":"off"'],
    gives: updated,
  },
];

/** Settings of the plain groups, which WhatsApp refuses in a community or leaves unanswered. */
const notForCommunities: Case[] = [
  ...['announcement', 'not_announcement', 'locked', 'unlocked'].map((action) => ({
    route: 'POST community/updateSetting/*',
    data: { communityJid: community, action },
    asks: [],
    gives: { response: { message: [expect.stringContaining('POST /group/updateSetting')] } },
  })),
  {
    route: 'POST community/updateMemberAddMode/*',
    data: { communityJid: community, mode: 'admin_add' },
    invalid: { communityJid: community, mode: 'nobody' },
    asks: [],
    gives: { response: { message: [expect.stringContaining('POST /group/updateMemberAddMode')] } },
  },
  {
    route: 'POST community/updateJoinApproval/*',
    data: { communityJid: community, mode: 'on' },
    invalid: { communityJid: community, mode: true },
    asks: [],
    gives: { response: { message: [expect.stringContaining('POST /group/updateJoinApproval')] } },
  },
];

const split = (route: string) => route.split(' ') as [string, string];

describe('new WhatsApp routes against a simulated transport', () => {
  it.each(cases)('$route asks WhatsApp the right thing and returns its answer', async ({ route, data, answers, asks, gives }) => {
    for (const [match, node] of answers ?? []) await reply(match, node);

    const { status, body } = await call(...split(route), data);

    expect(body).toMatchObject(gives);
    expect(status).toBe(route.startsWith('POST') ? 201 : 200);
    const stanzas = await sent();
    for (const text of asks) expect(stanzas).toContain(text);
  });

  it.each([...cases, ...notForCommunities].filter(({ invalid }) => invalid))('$route rejects invalid data without asking WhatsApp', async ({ route, invalid }) => {
    const { status, body } = await call(...split(route), invalid);

    expect(status, JSON.stringify(body)).toBe(400);
    expect(await sent()).toBe('[]');
  });

  it.each(cases)('$route returns the error of WhatsApp', async ({ route, data }) => {
    await reply('"tag":"iq"', refusal('403', 'forbidden'));
    await reply('"tag":"call"', { tag: 'call', attrs: { type: 'error' }, content: [{ tag: 'error', attrs: { code: '403', text: 'forbidden' } }] });
    await reply('"tag":"message"', { tag: 'ack', attrs: { class: 'message', error: '403' } });

    const { status, body } = await call(...split(route), data);

    expect(status).toBe(400);
    expect(body).toMatchObject({ error: 'WhatsApp Error', response: { message: [expect.any(String), { code: 403 }] } });
  });
});

describe('reading the posts of a channel', () => {
  const read = (data: Json) => call('GET', 'newsletter/messages/*', { newsletterJid: channel, ...data });

  beforeEach(async () => {
    await reply('"xmlns":"newsletter"', iq({ tag: 'messages' }));
  });

  it('gives an empty list only when WhatsApp sends one', async () => {
    expect(await read({})).toEqual({ status: 200, body: { messages: [] } });

    await reply('"xmlns":"newsletter"', iq());
    const { status, body } = await read({});

    expect(status).toBe(502);
    expect(body.response.message[1]).toEqual({ code: null, reason: 'WhatsApp answered without the list of posts' });
  });

  it('asks for the posts after the given one', async () => {
    expect((await read({ after: '7' })).status).toBe(200);

    const stanzas = await sent();
    expect(stanzas).toContain('"after":"7"');
    expect(stanzas).toContain('"tag":"messages"');
  });

  it('asks the channel for what changed since a moment', async () => {
    expect((await read({ after: '7', since: '1700000000' })).status).toBe(200);

    const stanzas = await sent();
    expect(stanzas).toContain('"tag":"message_updates"');
    expect(stanzas).toContain(`"to":"${channel}"`);
  });

  it('rejects a moment without a post, which WhatsApp does not answer', async () => {
    const { status, body } = await read({ since: '1700000000' });

    expect(status).toBe(400);
    expect(JSON.stringify(body)).toContain('needs \\"after\\"');
    expect(await sent()).toBe('[]');
  });
});

describe('catalog and collections', () => {
  const me = ['346', '00000000'].join('');
  const lid = '100000000000001@lid';
  const requests = async (): Promise<Json[]> => control('requests');
  const publicUrl = 'graph.whatsapp.com/graphql/catalog';
  const ownUrl = 'graph.facebook.com/graphql';
  const asked = (url: string, doc_id: string, request: Json) => ({
    url,
    body: {
      doc_id,
      variables: { request },
      // The public token of WhatsApp Web, or the one of the account.
      ...(url === ownUrl
        ? { access_token: 'simulated-token', locale: 'en_US' }
        : { access_token: expect.stringMatching(/^WA\|/), lang: 'en_US' }),
    },
  });
  const cursor = btoa(JSON.stringify({ pagination_cursor: btoa(JSON.stringify({ fetcher_has_more: true })) }));
  const page = (id: string, after?: string) => ({
    product_catalog: { products: [{ id, name: 'Mesa', price: '1000', is_hidden: 'ISHIDDEN_TRUE' }], paging: { after } },
  });
  const collections = { collections: [{ id: 'C1', name: 'Ofertas', products: [{ id: 'P1' }] }] };

  it('reads every page of the catalog of another business from WhatsApp', async () => {
    await control('graphql', { match: '"limit"', body: { data: { xwa_product_catalog_get_product_catalog: page('P1', cursor) } } });
    await control('graphql', { match: '"after"', body: { data: { xwa_product_catalog_get_product_catalog: page('P2') } } });

    const { body } = await call('POST', 'business/getCatalog/*', { number: phone });

    expect(body).toMatchObject({ catalogLength: 2, catalog: [{ id: 'P1', name: 'Mesa', price: 1000, isHidden: true }, { id: 'P2' }] });
    expect(body).not.toHaveProperty('catalogError');
    const product_catalog = { jid: person, allow_shop_source: 'ALLOWSHOPSOURCE_FALSE', width: '100', height: '100', limit: '10' };
    expect(await requests()).toEqual([
      asked(publicUrl, '29516483177936279', { product_catalog }),
      asked(publicUrl, '29516483177936279', { product_catalog: { ...product_catalog, after: cursor } }),
    ]);
    expect(await sent()).not.toContain('w:mex');
  });

  it.each([['number', me], ['lid', lid]])('reads the own catalog, given by %s, with the token of the account', async (_, number) => {
    await control('graphql', { match: '"product_catalog"', body: { data: { xfb_whatsapp_catalog: page('P1') } } });

    const { body } = await call('POST', 'business/getCatalog/*', { number });

    expect(body).toMatchObject({ catalogLength: 1, catalog: [{ id: 'P1' }] });
    const product_catalog = { jid: lid, allow_shop_source: false, width: '100', height: '100', limit: '10' };
    expect(await requests()).toEqual([asked(ownUrl, '9957894520961099', { product_catalog, platform: 'WEB' })]);
  });

  it.each([
    ['another business', phone, publicUrl, '29398139243143451', 'xwa_product_catalog_get_collections', person],
    ['the own account', me, ownUrl, '9687699931342731', 'xfb_whatsapp_catalog_collections', lid],
  ])('reads the collections of %s', async (_, number, url, id, field, jid) => {
    await control('graphql', { match: '"collections"', body: { data: { [field]: collections } } });

    const { body } = await call('POST', 'business/getCollections/*', { number, limit: 5 });

    expect(body).toMatchObject({ collectionsLength: 1, collections: [{ id: 'C1', name: 'Ofertas', products: [{ id: 'P1' }] }] });
    const request = { biz_jid: jid, collection_limit: '5', item_limit: '5', width: '100', height: '100' };
    expect(await requests()).toEqual([asked(url, id, { collections: request })]);
  });

  it('takes a business without collections as an empty list', async () => {
    await control('graphql', { match: '"collections"', body: { errors: [{ code: 2498052, message: 'No collections' }] } });

    const { body } = await call('POST', 'business/getCollections/*', { number: phone });

    expect(body).toMatchObject({ collections: [], collectionsLength: 0 });
    expect(body).not.toHaveProperty('collectionsError');
  });

  it('gives the reason of WhatsApp when it refuses', async () => {
    await control('graphql', { match: '"product_catalog"', body: { errors: [{ code: 100, message: 'Bad Request' }] } });

    const { status, body } = await call('POST', 'business/getCatalog/*', { number: phone });

    expect(status).toBe(200);
    expect(body).toMatchObject({ catalog: [], catalogError: { code: 100, reason: 'GraphQL server error: Bad Request' } });
  });

  it('takes a null catalog as empty, and an answer without it as an error', async () => {
    await control('graphql', { match: '"product_catalog"', body: { data: { xwa_product_catalog_get_product_catalog: null } } });
    expect((await call('POST', 'business/getCatalog/*', { number: phone })).body).not.toHaveProperty('catalogError');

    await control('graphql', { match: '"product_catalog"', body: { data: {} } });
    const { body } = await call('POST', 'business/getCatalog/*', { number: phone });

    expect(body.catalogError).toEqual({ code: null, reason: expect.stringContaining('is missing') });
  });
});

describe('deleting for good', () => {
  const deactivate = () => call('DELETE', 'community/deactivate/*', { communityJid: community });
  const leave = () => call('DELETE', 'community/leave/*', { communityJid: community });
  const remove = () => call('DELETE', 'newsletter/delete/*', { newsletterJid: channel });
  const withCreator = (creator: string) => ({ ...communityNode, attrs: { ...communityNode.attrs, creator } });
  const deleteQuery = '30062808666639665';

  it.each<[string, Node]>([
    ['number', ownCommunity({ jid: me, type: 'superadmin' })],
    ['lid', ownCommunity({ jid: myLid, type: 'superadmin' })],
    ['number beside a hidden lid', ownCommunity({ jid: '7@lid', phone_number: me, type: 'superadmin' })],
  ])('knows the owner by %s: deactivates, and does not let them leave', async (_, node) => {
    await reply('"request":"interactive"', iq(node));

    const left = await leave();
    expect(left.status).toBe(400);
    expect(JSON.stringify(left.body)).toContain('DELETE /community/deactivate');
    expect(await sent()).not.toContain('"tag":"leave"');

    expect((await deactivate()).status).toBe(200);
    expect((await sent()).match(/delete_parent/g)).toHaveLength(1);
  });

  it('does not let the creator leave when WhatsApp lists no owner', async () => {
    await reply('"request":"interactive"', iq(withCreator(myLid)));

    expect(JSON.stringify((await leave()).body)).toContain('DELETE /community/deactivate');
    expect(await sent()).not.toContain('"tag":"leave"');
  });

  it('says that it is gone only when WhatsApp no longer finds it', async () => {
    await reply('"request":"interactive"', refusal('404', 'item-not-found'));
    await reply('"request":"interactive"', iq(ownCommunity({ jid: me, type: 'superadmin' })), 1);
    expect(await deactivate()).toMatchObject({ status: 200, body: { deactivated: true } });

    const own = graphql({ data: { xwa2_newsletter: { id: channel, viewer_metadata: { role: 'OWNER' } } } });
    // Both without the field Baileys expects and with a null one.
    for (const answer of [iq(), graphql({ data: { xwa2_newsletter_delete_v2: null } })]) {
      await reply(deleteQuery, answer);
      await reply('JID', graphql({ data: { xwa2_newsletter: null } }));
      await reply('JID', own, 1);
      expect(await remove()).toMatchObject({ status: 200, body: { deleted: true } });

      await reply('JID', own);
      expect(await remove()).toMatchObject({ status: 200, body: { deleted: null } });
    }
  });

  it('says that nothing was sent when the check before fails', async () => {
    await control('reply', { match: '"tag":"iq"', silent: true });

    for (const failed of [await deactivate(), await remove(), await leave()]) {
      expect(failed.status).toBe(504);
      expect(failed.body.response.message[1]).toEqual({ code: 408, reason: expect.any(String), nothingSent: true });
    }
  });

  it('rejects one target in the URL and another in the body', async () => {
    const { status } = await call('DELETE', `newsletter/delete/*?newsletterJid=1${channel}`, { newsletterJid: channel });

    expect(status).toBe(400);
    expect(await sent()).toBe('[]');
  });

  it.each<[string, Node]>([
    ['creator, with no owner listed', withCreator(me)],
    ['administrator', ownCommunity({ jid: me, type: 'admin' })],
    ['creator who handed it over', { ...withCreator(me), content: ownCommunity({ jid: person, type: 'superadmin' }).content }],
    ['stranger', communityNode],
    ['owner of a plain group', groupNode(community, { tag: 'participant', attrs: { jid: me, type: 'superadmin' } })],
    [
      'owner of a group of a community',
      groupNode(community, { tag: 'linked_parent', attrs: { jid: group } }, { tag: 'participant', attrs: { jid: me, type: 'superadmin' } }),
    ],
    ['owner of another community', { ...ownCommunity({ jid: me, type: 'superadmin' }), attrs: { id: '1' } }],
  ])('does not deactivate anything for the %s', async (_, node) => {
    await reply('"request":"interactive"', iq(node));

    expect((await deactivate()).status).toBe(400);
    expect(await sent()).not.toContain('delete_parent');
  });

  it.each<[string, Json]>([
    ['administrator', { id: channel, viewer_metadata: { role: 'ADMIN' } }],
    ['subscriber', { id: channel, viewer_metadata: { role: 'SUBSCRIBER' } }],
    ['account without a role', { id: channel, viewer_metadata: null }],
    ['owner of another channel', { id: '1@newsletter', viewer_metadata: { role: 'OWNER' } }],
  ])('does not delete the channel for the %s', async (_, data) => {
    await reply('JID', graphql({ data: { xwa2_newsletter: data } }));

    expect((await remove()).status).toBe(400);
    expect(await sent()).not.toContain(deleteQuery);
  });

  it('answers 404 to a channel that does not exist', async () => {
    await reply('JID', graphql({ data: { xwa2_newsletter: null } }));

    expect((await remove()).status).toBe(404);
    expect(await sent()).not.toContain(deleteQuery);
  });

  it('returns the refusal of WhatsApp to the deletion itself, asked once', async () => {
    await reply('JID', graphql({ data: { xwa2_newsletter: { id: channel, viewer_metadata: { role: 'OWNER' } } } }));
    await reply(deleteQuery, refusal('403', 'forbidden'));
    expect(await remove()).toMatchObject({ status: 400, body: { response: { message: [expect.any(String), { code: 403 }] } } });
    expect((await sent()).split(deleteQuery)).toHaveLength(2);

    for (const answer of [refusal('405', 'not-allowed'), iq({ tag: 'delete_parent', attrs: { error: '405' } }), iq({ tag: 'delete_parent', content: [{ tag: 'error', attrs: { code: '405' } }] })]) {
      await control('reset', {});
      await reply('"request":"interactive"', iq(ownCommunity({ jid: me, type: 'superadmin' })));
      await reply('delete_parent', answer);
      expect(await deactivate()).toMatchObject({ status: 400, body: { response: { message: [expect.any(String), { code: 405 }] } } });
      expect((await sent()).match(/delete_parent/g)).toHaveLength(1);
    }
  });
});

describe('isolation between instances', () => {
  const intruder = `${instance}-other`;
  const photo = { mediatype: 'image', media: 'AAAA' };
  const everyRoute: Case[] = [
    ...cases,
    ...notForCommunities,
    { route: 'POST message/sendAlbum/*', data: { number: phone, medias: [photo, photo] }, asks: [], gives: {} },
  ];
  let token: string;

  const callAs = async (key: string, target: string, { route, data }: Case) => {
    const [method, path] = split(route);
    const fields = { ...data, instanceName: instance, instanceId: 'x' };
    // The instance of someone else goes in the query and in the body too.
    const url = `${API}/${path.replace('*', target)}?${new URLSearchParams(fields as any)}`;
    const body = method === 'GET' ? undefined : JSON.stringify(fields);
    return fetch(url, { method, headers: { apikey: key, 'content-type': 'application/json' }, body });
  };

  beforeAll(async () => {
    const created = await call('POST', 'instance/create', { instanceName: intruder, integration: 'WHATSAPP-BAILEYS', qrcode: false });
    token = created.body.hash;
    expect(token).toBeTruthy();
  });

  it.each(everyRoute)('$route rejects the key of another instance', async (route) => {
    expect((await callAs(token, instance, route)).status).toBe(401);
    expect(await sent()).toBe('[]');
  });

  it.each(everyRoute)('$route cannot be pointed at another instance from the query or the body', async (route) => {
    // The intruder is not connected, so anything that leaves would leave from the victim.
    expect((await callAs(token, intruder, route)).status).toBeGreaterThanOrEqual(400);
    expect(await sent()).toBe('[]');
  });

  it('accepts the key of the instance itself', async () => {
    const [{ token: own }] = await query(`SELECT "token" FROM "Instance" WHERE "name" = '${instance}'`);
    await reply('"request":"interactive"', iq(communityNode));
    const route = cases.find(({ route }) => route.includes('community/find'));

    expect((await callAs(own, instance, route)).status).toBe(200);
  });
});

describe('who gets in and who adds groups to a community', () => {
  const closed = { tag: 'parent', attrs: { default_membership_approval_mode: 'request_required' } };
  const everyoneAdds = { tag: 'allow_non_admin_sub_group_creation' };
  const asked = '"request":"interactive"';

  it.each([
    ['approval, everyone', [closed, everyoneAdds], { joinApprovalMode: true, allowNonAdminSubGroupCreation: true }],
    ['approval, only administrators', [closed], { joinApprovalMode: true, allowNonAdminSubGroupCreation: false }],
    ['no word about approval', [{ tag: 'parent' }], { joinApprovalMode: null, allowNonAdminSubGroupCreation: false }],
  ])('find, fetchAll and create say the same: %s', async (_, content, access) => {
    const answered = groupNode(community, ...content);
    await reply(asked, iq(answered));
    await reply('"tag":"participating"', iq({ tag: 'groups', content: [linkedNode, answered] }));
    await reply('"tag":"create"', iq({ tag: 'group', attrs: { id: community.split('@')[0] } }));

    const found = await call('GET', 'community/find/*', { communityJid: community });
    expect(found).toMatchObject({ status: 200, body: { id: community, subject: 'Vecinos', ...access } });
    expect((await call('GET', 'community/fetchAll/*')).body).toEqual([found.body]);
    expect((await call('POST', 'community/create/*', { subject: 'Vecinos' })).body.community).toEqual(found.body);
  });

  it('inviteInfo leaves empty what the preview does not say', async () => {
    const empty = { joinApprovalMode: null, allowNonAdminSubGroupCreation: null };
    const info = async () => (await call('GET', 'community/inviteInfo/*', { inviteCode: invite })).body;

    await reply('"tag":"invite"', iq(groupNode(community, { tag: 'parent', attrs: { num_sub_groups: '2' } })));
    expect(await info()).toMatchObject({ id: community, ...empty });

    await reply('"tag":"invite"', iq(groupNode(community, closed)));
    expect(await info()).toMatchObject({ joinApprovalMode: true });
  });

  it.each(notForCommunities)('$route $data is refused at once, without asking WhatsApp', async ({ route, data, gives }) => {
    const { status, body } = await call(...split(route), data);

    expect(status).toBe(400);
    expect(body).toMatchObject(gives);
    expect(await sent()).toBe('[]');
  });

  it('returns the refusal of WhatsApp to change who adds groups', async () => {
    await reply('not_allow_non_admin_sub_group_creation', refusal('403', 'forbidden'));

    const { status, body } = await call(...split('POST community/updateSetting/*'), {
      communityJid: community,
      action: 'not_allow_non_admin_sub_group_creation',
    });

    expect(status).toBe(400);
    expect(body.response.message).toEqual(['Error updating setting', { code: 403, reason: 'forbidden' }]);
  });
});

describe('refusals WhatsApp hides in an accepted answer', () => {
  it('returns the reason of a refused link once, without repeating the request', async () => {
    const refused = { tag: 'group', attrs: { jid: group, error: '419' } };
    await reply('"tag":"links"', iq({ tag: 'links', content: [{ tag: 'link', content: [refused] }] }));

    const { status, body } = await call('POST', 'community/linkGroup/*', { communityJid: community, groupJid: group });

    expect(status).toBe(400);
    expect(body.response.message).toEqual(['Error linking group', { code: 419, reason: expect.any(String) }]);
    expect((await sent()).match(/"tag":"links"/g)).toHaveLength(1);
  });

  it.each([
    ['leave', 'DELETE community/leave/*', { communityJid: community }, { tag: 'community', attrs: { id: community, error: '405' } }],
    ['revoke', 'POST community/revokePrivateInvite/*', { communityJid: community, participant: phone }, { tag: 'participant', attrs: { jid: person, error: '405' } }],
  ])('returns the refusal inside the answer to %s', async (tag, route, data, refused) => {
    await reply('"request":"interactive"', iq(communityNode));
    await reply(`"tag":"${tag}"`, iq({ tag, content: [refused] }));

    const { status, body } = await call(...(route.split(' ') as [string, string]), data);

    expect(status).toBe(400);
    expect(body.response.message[1]).toMatchObject({ code: 405 });
  });

  it('lists the people WhatsApp left out of the new group', async () => {
    const other = ['346', '00000002'].join('');
    await reply('"request":"interactive"', iq(linkedNode));
    await reply('"tag":"create"', iq({ tag: 'group', attrs: { id: group.split('@')[0] } }));

    const data = { communityJid: community, subject: 'Escalera', participants: [phone, other] };
    const { body } = await call('POST', 'community/createGroup/*', data);

    expect(body.notAdded).toEqual([`${other}@s.whatsapp.net`]);
  });

  it('finds a channel by its jid', async () => {
    await reply('JID', graphql({ data: { xwa2_newsletter: { id: channel } } }));

    expect((await call('GET', 'newsletter/find/*', { newsletterJid: channel })).body).toMatchObject({ id: channel });
    expect(await sent()).toContain(channel);
  });

  it.each([
    ['community/createGroup/*', '"tag":"create"', { communityJid: community, subject: 'Escalera' }],
    ['community/updateDescription/*', '"tag":"description"', { communityJid: community, description: 'Horario' }],
  ])('%s returns the refusal of the change itself', async (route, match, data) => {
    await reply('"request":"interactive"', iq(communityNode));
    await reply(match, refusal('403', 'forbidden'));

    const { status, body } = await call('POST', route, data);

    expect(status).toBe(400);
    expect(body.response.message[1]).toEqual({ code: 403, reason: 'forbidden' });
  });

  it('does not take a plain group for a community', async () => {
    await reply('"request":"interactive"', iq(groupNode(group)));

    expect((await call('GET', 'community/find/*', { communityJid: group })).status).toBe(400);
    expect((await call('GET', 'community/linkedGroups/*', { communityJid: group })).status).toBe(400);
  });

  it('says that a community was created even if it cannot be read back', async () => {
    await reply('"request":"interactive"', refusal('500', 'internal-server-error'));
    await reply('"tag":"create"', iq({ tag: 'group', attrs: { id: '1' } }));

    const { status, body } = await call('POST', 'community/create/*', { subject: 'Vecinos' });

    expect(status).toBe(201);
    expect(body).toEqual({ created: true, community: null, warning: expect.stringContaining('check before') });
  });

  it('does not create the group when a participant is not on WhatsApp', async () => {
    const missing = ['346', '00000404'].join('');
    const { status } = await call('POST', 'community/createGroup/*', {
      communityJid: community,
      subject: 'Escalera',
      participants: [missing],
    });

    expect(status).toBe(400);
    expect(await sent()).not.toContain('"tag":"create"');
  });
});

describe('photos and videos', () => {
  let photo: string;
  beforeAll(async () => {
    const image = { width: 4, height: 4, channels: 3 as const, background: '#0a0' };
    photo = (await sharp({ create: image }).png().toBuffer()).toString('base64');
  });
  const album = (count: number) => ({
    number: phone,
    medias: Array.from({ length: count }, (_, index) => ({ mediatype: 'image', media: photo, caption: `foto ${index}` })),
  });
  const messagesSent = async () => ((await control('sent')) as Node[]).filter(({ tag }) => tag === 'message');

  it('sends 10 photos in order after the message that announces the album', async () => {
    const { status, body } = await call('POST', 'message/sendAlbum/*', album(10));

    expect(status).toBe(201);
    expect(body).not.toHaveProperty('failure');
    expect(body.messages.map((m: Json) => m.message.imageMessage.caption)).toEqual(album(10).medias.map((m) => m.caption));
    for (const message of body.messages) {
      expect(message).toMatchObject({
        confirmed: true,
        messageType: 'imageMessage',
        contextInfo: { messageAssociation: { associationType: 1, parentMessageKey: { id: body.album.id } } },
      });
    }
    expect((await messagesSent()).map(({ attrs }) => attrs.id)).toEqual([
      body.album.id,
      ...body.messages.map((m: Json) => m.key.id),
    ]);
  });

  it('stops at the first photo WhatsApp refuses and lists the ones that left', async () => {
    const ack = (error?: string): Node => ({ tag: 'ack', attrs: { class: 'message', ...(error ? { error } : {}) } });
    // The last one set answers first: album, first photo, and the second one refused.
    await reply('"tag":"message"', ack('463'));
    await reply('"tag":"message"', ack(), 2);

    const { status, body } = await call('POST', 'message/sendAlbum/*', album(3));

    expect(status).toBe(201);
    expect(body.messages).toHaveLength(1);
    expect(body.failure).toMatchObject({ index: 1, code: 463 });
    expect(await messagesSent()).toHaveLength(3);
  });

  it('gives the key of the announcement when WhatsApp refuses the first photo', async () => {
    await reply('"tag":"message"', { tag: 'ack', attrs: { class: 'message', error: '463' } });
    await reply('"tag":"message"', { tag: 'ack', attrs: { class: 'message' } }, 1);

    const { status, body } = await call('POST', 'message/sendAlbum/*', album(2));

    expect(status).toBe(400);
    expect(body.response.message).toMatchObject(['Error sending album', { code: 463 }, { album: { id: expect.any(String) } }]);
  });

  it('sends a video, and refuses a web page answered in its place', async () => {
    const video = (bytes: string) => ({ mediatype: 'video', media: Buffer.from(bytes).toString('base64') });
    const mixed = (bytes: string) => ({ number: phone, medias: [album(1).medias[0], video(bytes)] });

    expect((await call('POST', 'message/sendAlbum/*', mixed('<!doctype html><html></html>'))).status).toBe(400);
    expect(await messagesSent()).toHaveLength(0);

    const { status, body } = await call('POST', 'message/sendAlbum/*', mixed('\0\0\0\x18ftypmp42\0\0\0\0'));
    expect(status).toBe(201);
    expect(body.messages.map((m: Json) => m.messageType)).toEqual(['imageMessage', 'videoMessage']);
  });

  it('refuses an album for a channel', async () => {
    expect((await call('POST', 'message/sendAlbum/*', { ...album(2), number: channel })).status).toBe(400);
    expect(await sent()).toBe('[]');
  });

  it('sends nothing when one of the files is not an image', async () => {
    const data = album(2);
    data.medias[1].media = Buffer.from('not an image').toString('base64');

    expect((await call('POST', 'message/sendAlbum/*', data)).status).toBe(400);
    expect(await messagesSent()).toHaveLength(0);
  });

  it('returns the error of WhatsApp when it cannot check the number', async () => {
    await reply('usync', refusal('403', 'forbidden'));

    const { status, body } = await call('POST', 'message/sendAlbum/*', { ...album(2), number: ['346', '00000009'].join('') });

    expect(status).toBe(400);
    expect(body.response.message).toEqual(['Error sending album', { code: 403, reason: 'forbidden' }]);
  });

  it.each([{ number: phone, medias: [] }, { number: phone }])('rejects an album without photos', async (data) => {
    expect((await call('POST', 'message/sendAlbum/*', data)).status).toBe(400);
    expect(await sent()).toBe('[]');
  });

  it('does not open an internal address nor a local file', async () => {
    for (const media of ['http://127.0.0.1:1/a.png', 'file:///etc/hosts', '/etc/hosts']) {
      const { status } = await call('POST', 'newsletter/publish/*', { newsletterJid: channel, mediatype: 'image', media });
      expect(status, media).toBe(400);
    }
    expect(await messagesSent()).toHaveLength(0);
  });

  /** The file behind a photo that was sent, as whoever receives it opens it. */
  const opened = async ({ directPath, mediaKey }: Json) => {
    const file = await fetch(`http://127.0.0.1:${CONTROL_PORT}/media${directPath}`);
    expect(file.status).toBe(200);
    const bytes = Buffer.from(await file.arrayBuffer());
    const key = typeof mediaKey === 'string' ? Buffer.from(mediaKey, 'base64') : Uint8Array.from(Object.values(mediaKey));
    const { cipherKey, iv } = await getMediaKeys(key, 'image');
    const aes = createDecipheriv('aes-256-cbc', cipherKey, iv);
    return Buffer.concat([aes.update(bytes.subarray(0, -10)), aes.final()]);
  };

  it('edits the text of a photo with the photo that was sent, not with its encrypted copy', async () => {
    const data = { number: phone, mediatype: 'image', media: photo, caption: 'foto' };
    const { status, body: message } = await call('POST', 'message/sendMedia/*', data);
    expect(status).toBe(201);
    const original = await opened(message.message.imageMessage);
    await vi.waitFor(async () => expect(await query(`SELECT 1 FROM "Message" WHERE "key"->>'id' = '${message.key.id}'`)).toHaveLength(1));

    const edited = await call('POST', 'chat/updateMessage/*', { number: phone, text: 'mejor', key: message.key });
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    const { imageMessage } = edited.body.message.protocolMessage.editedMessage;
    expect(imageMessage).toMatchObject({ caption: 'mejor' });
    expect(imageMessage.directPath).not.toBe(message.message.imageMessage.directPath);
    expect(await opened(imageMessage)).toEqual(original);
  });

  it('publishes a photo in a channel, unencrypted as channels need', async () => {
    const data = { newsletterJid: channel, mediatype: 'image', media: photo, caption: 'Cartel' };
    const { status, body } = await call('POST', 'newsletter/publish/*', data);

    expect(status).toBe(201);
    expect(body.message.imageMessage).toMatchObject({ caption: 'Cartel' });
    expect(body.message.imageMessage).not.toHaveProperty('mediaKey');
    expect((await messagesSent())[0]).toMatchObject({ attrs: { to: channel, type: 'media' } });
  });

  it('refuses a post with both text and photo', async () => {
    const data = { newsletterJid: channel, text: 'Hola', mediatype: 'image', media: photo };
    expect((await call('POST', 'newsletter/publish/*', data)).status).toBe(400);
  });
});

describe('with the send limits and the human pace on', () => {
  const quick = { readMinMs: 100, readMaxMs: 200, typingMinMs: 100, typingMaxMs: 300, shortMinMs: 100, shortMaxMs: 200, gapMinMs: 100, gapMaxMs: 200 };
  const limits = (perMinute: number, pace: Json = quick) =>
    call('POST', 'settings/sendLimits/*', { perMinute, perDay: 200, unknownPerDay: 3, typingMs: 100, pace });
  const used = async () => (await query(`SELECT "sendWindow" FROM "Instance" WHERE "name" = '${instance}'`))[0].sendWindow?.length ?? 0;
  const post = { newsletterJid: channel, text: 'Hola' };
  const pin = { key: { id: 'ABC', remoteJid: person, fromMe: true }, action: 'pin' };
  const messagesSent = async () => ((await control('sent')) as Node[]).filter(({ tag }) => tag === 'message');
  let media: string;

  beforeAll(async () => {
    const image = { width: 4, height: 4, channels: 3 as const, background: '#0a0' };
    media = (await sharp({ create: image }).png().toBuffer()).toString('base64');
  });
  beforeEach(() => query('UPDATE "Instance" SET "sendWindow" = NULL, "sendStop" = NULL'));
  afterAll(() => query('UPDATE "Instance" SET "sendLimits" = NULL, "sendWindow" = NULL, "sendStop" = NULL'));

  it('sends an album of 10 photos that counts as one message', async () => {
    expect((await limits(2)).status).toBeLessThan(300);
    const medias = Array.from({ length: 10 }, (_, index) => ({ mediatype: 'image', media, caption: `foto ${index}` }));

    const { status, body } = await call('POST', 'message/sendAlbum/*', { number: phone, medias });

    expect(status).toBe(201);
    expect(body).not.toHaveProperty('failure');
    expect(body.messages.map((m: Json) => m.message.imageMessage.caption)).toEqual(medias.map((m) => m.caption));
    expect(await messagesSent()).toHaveLength(11);
    expect(await used()).toBe(1);
  });

  it('counts posts and pins, and answers 429 without sending when the quota is full', async () => {
    await limits(2);
    expect((await call('POST', 'newsletter/publish/*', post)).status).toBe(201);
    expect((await call('POST', 'message/pinMessage/*', pin)).status).toBe(201);
    expect(await used()).toBe(2);

    const { status } = await call('POST', 'newsletter/publish/*', post);

    expect(status).toBe(429);
    expect(await messagesSent()).toHaveLength(2);
  });

  const typing = async () =>
    ((await control('sent')) as Node[])
      .filter(({ tag }) => ['presence', 'chatstate', 'message'].includes(tag))
      .map(({ tag, attrs, content }) => (tag === 'message' ? { tag } : { tag, attrs, content }));

  it('types with the same stanzas, in the same order, as WhatsApp Web', async () => {
    await limits(10);
    const lid = '200000000000002@lid';
    const user = { tag: 'user', attrs: { jid: person }, content: [{ tag: 'lid', attrs: { val: lid } }] };
    await reply('"tag":"lid"', iq({ tag: 'usync', content: [{ tag: 'list', content: [user] }] }));

    expect((await call('POST', 'message/sendText/*', { number: phone, text: 'Hola' })).status).toBe(201);

    const chatstate = (tag: string) => ({ tag: 'chatstate', attrs: { to: lid }, content: [{ tag, attrs: {} }] });
    await vi.waitFor(async () =>
      expect(await typing()).toEqual([
        { tag: 'presence', attrs: { type: 'available', name: 'Simulated' }, content: undefined },
        { tag: 'presence', attrs: { type: 'subscribe', to: lid, id: expect.any(String) }, content: undefined },
        chatstate('composing'),
        chatstate('paused'),
        { tag: 'message' },
        { tag: 'presence', attrs: { type: 'unavailable', name: 'Simulated' }, content: undefined },
      ]),
    );
  });

  it('types to the number, without `from`, when the LID is unknown and the pace is off', async () => {
    await query('UPDATE "Instance" SET "sendLimits" = NULL');
    const stranger = ['346', '00000009'].join('');
    const to = `${stranger}@s.whatsapp.net`;

    const { status } = await call('POST', 'chat/sendPresence/*', { number: stranger, presence: 'recording', delay: 50 });

    expect(status).toBe(201);
    const stanzas = await typing();
    expect(stanzas.map(({ tag, attrs }: Json) => [tag, attrs.type])).toEqual([
      ['presence', 'available'],
      ['presence', 'subscribe'],
      ['chatstate', undefined],
      ['chatstate', undefined],
      ['presence', 'unavailable'],
    ]);
    expect(stanzas[2]).toEqual({
      tag: 'chatstate',
      attrs: { to },
      content: [{ tag: 'composing', attrs: { media: 'audio' } }],
    });
    expect(stanzas[3]).toEqual({ tag: 'chatstate', attrs: { to }, content: [{ tag: 'paused', attrs: {} }] });
    // One query checks that the number exists. Typing must not add another to learn the LID.
    expect(((await control('sent')) as Node[]).filter(({ attrs }) => attrs?.xmlns === 'usync')).toHaveLength(1);
  });

  it('does not publish when the caller hangs up while the post waits', async () => {
    await limits(10, { ...quick, shortMinMs: 1500, shortMaxMs: 1600 });
    const request = fetch(`${API}/newsletter/publish/${instance}`, {
      method: 'POST',
      headers: { apikey: GLOBAL_API_KEY, 'content-type': 'application/json' },
      body: JSON.stringify(post),
      signal: AbortSignal.timeout(500),
    });

    await expect(request).rejects.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 2500));
    expect(await messagesSent()).toHaveLength(0);
  });

  it('answers 400 with the reason when the instance is suspended', async () => {
    await limits(10);
    await query(`UPDATE "Instance" SET "sendStop" = '429'`);

    const { status, body } = await call('POST', 'newsletter/publish/*', post);

    expect(status).toBe(400);
    expect(body.response.message[1]).toContain('429');
    expect(await messagesSent()).toHaveLength(0);
  });
});
