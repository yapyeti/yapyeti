import type { Document } from '@api/openapi/document';

// Calls the routes of the documentation with its own examples, against a simulated WhatsApp.

type Node = { tag: string; attrs?: Record<string, string>; content?: Node[] | string };
type Json = Record<string, any>;
type Script = {
  /** Answers of WhatsApp: text to find in the stanza, and the node. */
  whatsapp?: [string, Node][];
  /** The same for the catalogs, which WhatsApp serves by HTTP. */
  catalog?: Json;
  /** Changes to the example: files that cannot be downloaded here, or messages sent before in this same run. */
  data?: Json | ((sent: Sent) => Json);
};
/** Ids of the messages sent in this run, by the route that sent them. */
type Sent = Record<string, string>;

const community = '120363000000000001@g.us';
const group = '120363000000000002@g.us';
const channel = '120363000000000003@newsletter';
const person = '15550100001@s.whatsapp.net';
const personLid = '100000000000002@lid';
const invite = 'AbCdEfGhIjKlMnOpQrStUv';
export const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
/** The account of the simulated WhatsApp. */
const myPhone = ['346', '00000000'].join('');
const me = `${myPhone}@s.whatsapp.net`;

const iq = (...content: Node[]): Node => ({ tag: 'iq', attrs: { type: 'result' }, content });
const graphql = (data: Json): Node => iq({ tag: 'result', content: JSON.stringify({ data }) });
const participant = (jid: string, type?: string): Node => ({ tag: 'participant', attrs: { jid, ...(type && { type }) } });
const groupNode = (jid: string, subject: string, ...content: Node[]): Node => ({
  tag: 'group',
  attrs: { id: jid.split('@')[0], subject, creation: '1700000000', s_t: '1700000000', size: '2' },
  content: [...content, participant(person, 'admin'), participant(me, 'superadmin')],
});

const groupInfo = groupNode(group, 'Neighbours');
const communityInfo = groupNode(community, 'Neighbours', {
  tag: 'parent',
  attrs: { default_membership_approval_mode: 'request_required' },
});
/** As WhatsApp leaves it when it is created: everyone can add groups. */
const newCommunity: Node = {
  ...communityInfo,
  content: [...(communityInfo.content as Node[]), { tag: 'allow_non_admin_sub_group_creation' }],
};
const linkedGroup = groupNode(group, 'Stairway A', { tag: 'linked_parent', attrs: { jid: community } });
const read = '"request":"interactive"';
const inviteLink: [string, Node] = ['"tag":"invite"', iq({ tag: 'invite', attrs: { code: invite } })];
const requests = iq({
  tag: 'membership_approval_requests',
  content: [
    {
      tag: 'membership_approval_request',
      attrs: { jid: personLid, phone_number: person, request_method: 'invite_link', request_time: '1700000000' },
    },
  ],
});
/** One gets in and the other does not: both are answered with 201, and the example shows it. */
const requestsDone = iq({
  tag: 'membership_requests_action',
  content: [
    {
      tag: 'approve',
      content: [participant(personLid), { tag: 'participant', attrs: { jid: '15550100002@s.whatsapp.net', error: '500' } }],
    },
  ],
});
const added = iq({ tag: 'add', content: [participant(person)] });
const owned = { xwa2_newsletter: { id: channel, thread_metadata: { name: { text: 'Offers' } }, viewer_metadata: { role: 'OWNER' } } };

const privacy = iq({
  tag: 'privacy',
  content: ['readreceipts', 'profile', 'status', 'online', 'last', 'groupadd'].map((name) => ({
    tag: 'category',
    attrs: { name, value: 'all' },
  })),
});
/** Until the year 2100: a limit that has ended is not told. */
const farAway = '4102444800';
const restriction = { is_active: true, time_enforcement_ends: farAway, enforcement_type: 'DEFAULT' };
const newChats = { total_quota: 30, used_quota: 12, cycle_end_timestamp: farAway, capping_status: 'NONE' };
const post: Node = {
  tag: 'message',
  attrs: { id: '3EB0C5A277F7F9B6C599', server_id: '101', t: '1700000000', type: 'text' },
  content: [
    // proto.Message { conversation: 'Hello' }
    { tag: 'plaintext', content: '\n\x05Hello' },
    { tag: 'views_count', attrs: { count: '12' } },
    { tag: 'reactions', content: [{ tag: 'reaction', attrs: { code: '👍', count: '2' } }] },
  ],
};

const product = {
  id: '1000000000000001',
  name: 'Desk',
  description: 'Oak, 120 cm',
  price: '120000',
  currency: 'USD',
  retailer_id: 'DESK-1',
  url: 'https://example.com/desk',
  is_hidden: 'ISHIDDEN_FALSE',
  status_info: { status: 'APPROVED' },
  media: { images: [{ request_image_url: 'https://example.com/desk-small.jpg', original_image_url: 'https://example.com/desk.jpg' }] },
};
const collection = { id: '2000000000000001', name: 'Office', products: [product], status_info: { status: 'APPROVED' } };
const businessProfile: [string, Node] = [
  '"xmlns":"w:biz"',
  iq({ tag: 'business_profile', content: [{ tag: 'profile', attrs: { jid: person } }] }),
];

const scripts: Record<string, Script> = {
  'POST /business/getCatalog/:instanceName': {
    whatsapp: [businessProfile],
    catalog: { xwa_product_catalog_get_product_catalog: { product_catalog: { products: [product] } } },
  },
  'POST /business/getCollections/:instanceName': {
    whatsapp: [businessProfile],
    catalog: { xwa_product_catalog_get_collections: { collections: [collection] } },
  },
  'POST /chat/markMessageAsRead/:instanceName': { whatsapp: [['"xmlns":"privacy"', privacy]] },
  'GET /chat/fetchPrivacySettings/:instanceName': { whatsapp: [['"xmlns":"privacy"', privacy]] },
  'POST /chat/updateMessage/:instanceName': {
    data: (sent) => ({ key: { id: sent['POST /message/sendText/:instanceName'], remoteJid: person, fromMe: true } }),
  },
  'POST /chat/getPollVote/:instanceName': {
    data: (sent) => ({ message: { key: { id: sent['POST /message/sendPoll/:instanceName'] } } }),
  },
  // Only a message of the account is stored as deleted, and that is the change that findStatusMessage reads.
  'DELETE /chat/deleteMessageForEveryone/:instanceName': {
    data: (sent) => ({ id: sent['POST /message/sendLocation/:instanceName'] }),
  },
  'POST /chat/findStatusMessage/:instanceName': {
    data: (sent) => ({ where: { id: sent['POST /message/sendLocation/:instanceName'] } }),
  },
  'GET /settings/accountLimits/:instanceName': {
    whatsapp: [
      ['23983697327930364', graphql({ xwa2_fetch_account_reachout_timelock: restriction })],
      ['27910975521856601', graphql({ xwa2_message_capping_info: newChats })],
    ],
  },
  'POST /chatwoot/set/:instanceName': { data: { autoCreate: false } },
  'POST /message/sendMedia/:instanceName': { data: { media: pixel, fileName: 'photo.png' } },
  'POST /message/sendSticker/:instanceName': { data: { sticker: pixel } },
  'POST /message/sendCarousel/:instanceName': {
    data: { cards: [1, 2].map(() => ({ imageUrl: pixel, body: 'Desk', buttons: [{ type: 'reply', displayText: 'Yes', id: 'yes' }] })) },
  },
  'POST /message/sendAlbum/:instanceName': {
    data: { medias: [1, 2].map(() => ({ mediatype: 'image', media: pixel })) },
  },
  'POST /call/createLink/:instanceName': {
    whatsapp: [['link_create', { tag: 'call', content: [{ tag: 'link_create', attrs: { token: 'TOKEN1' } }] }]],
  },
  'POST /chat/updateProfilePicture/:instanceName': { data: { picture: pixel } },

  'POST /group/create/:instanceName': {
    whatsapp: [
      [read, iq(groupInfo)],
      ['"tag":"create"', iq(groupInfo)],
    ],
  },
  'POST /group/updateGroupPicture/:instanceName': { data: { image: pixel } },
  'POST /group/updateGroupDescription/:instanceName': { whatsapp: [[read, iq(groupInfo)]] },
  'GET /group/findGroupInfos/:instanceName': { whatsapp: [[read, iq(groupInfo)]] },
  'GET /group/fetchAllGroups/:instanceName': {
    whatsapp: [['"tag":"participating"', iq({ tag: 'groups', content: [groupInfo] })]],
  },
  'GET /group/participants/:instanceName': { whatsapp: [[read, iq(groupInfo)]] },
  'GET /group/inviteCode/:instanceName': { whatsapp: [inviteLink] },
  'GET /group/inviteInfo/:instanceName': { whatsapp: [['"tag":"invite"', iq(groupInfo)]] },
  'GET /group/acceptInviteCode/:instanceName': {
    whatsapp: [['"tag":"invite"', iq({ tag: 'group', attrs: { jid: group } })]],
  },
  'POST /group/acceptInviteCode/:instanceName': {
    whatsapp: [['"tag":"invite"', iq({ tag: 'group', attrs: { jid: group } })]],
  },
  'POST /group/sendInvite/:instanceName': { whatsapp: [inviteLink, [read, iq(groupInfo)]] },
  'POST /group/revokeInviteCode/:instanceName': { whatsapp: [inviteLink] },
  'POST /group/updateParticipant/:instanceName': { whatsapp: [['"tag":"add"', added]] },
  'GET /group/joinRequests/:instanceName': { whatsapp: [['membership_approval_requests', requests]] },
  'GET /group/joinRules/:instanceName': {},
  'POST /group/joinRules/:instanceName': {},
  'POST /group/updateJoinRequests/:instanceName': { whatsapp: [['membership_requests_action', requestsDone]] },

  'GET /community/find/:instanceName': { whatsapp: [[read, iq(communityInfo)]] },
  'GET /community/fetchAll/:instanceName': {
    whatsapp: [['"tag":"participating"', iq({ tag: 'groups', content: [communityInfo, linkedGroup] })]],
  },
  'GET /community/linkedGroups/:instanceName': {
    whatsapp: [
      [read, iq(communityInfo)],
      ['"tag":"sub_groups"', iq({ tag: 'sub_groups', content: [linkedGroup] })],
    ],
  },
  'GET /community/participants/:instanceName': { whatsapp: [[read, iq(communityInfo)]] },
  'GET /community/inviteCode/:instanceName': { whatsapp: [inviteLink] },
  'GET /community/inviteInfo/:instanceName': { whatsapp: [['"tag":"invite"', iq(communityInfo)]] },
  'GET /community/joinRequests/:instanceName': { whatsapp: [['membership_approval_requests', requests]] },
  'POST /community/create/:instanceName': {
    whatsapp: [
      [read, iq(newCommunity)],
      ['"tag":"create"', iq(newCommunity)],
    ],
  },
  'POST /community/createGroup/:instanceName': {
    whatsapp: [
      [read, iq(linkedGroup)],
      ['"tag":"create"', iq(linkedGroup)],
    ],
  },
  'POST /community/linkGroup/:instanceName': {
    whatsapp: [
      [read, iq(linkedGroup)],
      ['"tag":"links"', iq({ tag: 'links' })],
    ],
  },
  'POST /community/unlinkGroup/:instanceName': {
    whatsapp: [
      [read, iq(groupInfo)],
      ['"tag":"unlink"', iq({ tag: 'unlink' })],
    ],
  },
  'POST /community/revokeInviteCode/:instanceName': { whatsapp: [inviteLink] },
  'POST /community/acceptInviteCode/:instanceName': {
    whatsapp: [['"tag":"invite"', iq({ tag: 'community', attrs: { jid: community } })]],
  },
  'POST /community/updateParticipant/:instanceName': { whatsapp: [['"tag":"add"', added]] },
  'POST /community/updateJoinRequests/:instanceName': { whatsapp: [['membership_requests_action', requestsDone]] },
  'POST /community/updateDescription/:instanceName': { whatsapp: [[read, iq(communityInfo)]] },
  'DELETE /community/leave/:instanceName': {
    whatsapp: [[read, iq({ ...communityInfo, content: [{ tag: 'parent' }, participant(person, 'superadmin')] })]],
  },
  'DELETE /community/deactivate/:instanceName': { whatsapp: [[read, iq(communityInfo)]] },

  'GET /newsletter/find/:instanceName': { whatsapp: [[channel, graphql(owned)]] },
  'GET /newsletter/messages/:instanceName': {
    whatsapp: [['"tag":"messages"', iq({ tag: 'messages', attrs: { jid: channel, t: '1700000000' }, content: [post] })]],
  },
  'POST /newsletter/create/:instanceName': {
    whatsapp: [
      ['Offers', graphql({ xwa2_newsletter_create: { id: channel, thread_metadata: { name: { text: 'Offers' } } } })],
    ],
  },
  'POST /newsletter/follow/:instanceName': {
    whatsapp: [['24404358912487870', graphql({ xwa2_newsletter_join_v2: { id: channel } })]],
  },
  'POST /newsletter/unfollow/:instanceName': {
    whatsapp: [['9767147403369991', graphql({ xwa2_newsletter_leave_v2: { id: channel } })]],
  },
  'DELETE /newsletter/delete/:instanceName': {
    whatsapp: [
      ['JID', graphql(owned)],
      ['30062808666639665', graphql({ xwa2_newsletter_delete_v2: { id: channel } })],
    ],
  },
};

/** Not called here, and why. */
const skipped: [RegExp, string][] = [
  [/ \/(metrics|evohub|template|s3|voip)\b| \/webhook\/(evolution|meta|evohub)| \/call\/offer/, 'needs another service or a real call'],
  [/ \/(rabbitmq|nats|sqs|kafka)\/| \/pusher\/find/, 'is empty without its service'],
  [/ \/proxy\/set|\/openai\/getModels| \/typebot\/start| \/chatwoot\/webhook/, 'asks another service'],
  [/^GET \/openai\/creds/, 'asks another service'],
  [/^DELETE \/openai\/creds/, 'fails while the settings use the key, as they do here'],
  [/ \/baileys\//, 'gives what the library gives'],
  [/^GET \/$|verify-creds/, 'tells the version or the settings of the server'],
  [/\/instance\/(restart|connect|historyStatus)\//, 'depends on the state of the connection'],
  [/sendTemplate|sendProduct|sendWhatsAppAudio|sendPtv|sendPollVote|sendEventResponse/, 'needs a file or a message of its own'],
  [
    /archiveChat|markChatUnread|updateProfile(Name|Status)|updateContact|handleLabel|updateBlockStatus|fetchHistoryOnDemand|getBase64/,
    'needs keys or files that the simulated phone does not have',
  ],
];

/** While there is only one message: later, which one comes first depends on the clock. */
const FIRST = ['POST /chat/findMessages/:instanceName', 'POST /chat/findChats/:instanceName'];
/** The limits of the example would stop the sends that come after them. */
const LAST = ['POST /settings/sendLimits/:instanceName', 'DELETE /instance/logout/:instanceName', 'DELETE /instance/delete/:instanceName'];

export type Answered = { route: string; status: number; expected: number; body: any };

/** Sends every documented example that can be sent here, in order, and returns what came back. */
export async function callDocumentedRoutes(api: string, control: string, key: string, instance: string): Promise<Answered[]> {
  const headers = { apikey: key, 'content-type': 'application/json' };
  const tell = async (path: string, data: Json = {}) => {
    await fetch(`${control}/${path}`, { method: 'POST', body: JSON.stringify(data) });
  };
  const send = async (method: string, url: URL, body?: Json) => {
    const res = await fetch(url, { method, headers, body: body && JSON.stringify(body) });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : undefined };
  };

  const { paths } = (await (await fetch(`${api}/openapi.json`)).json()) as Document;
  const routes = Object.entries(paths).flatMap(([path, operations]) =>
    Object.entries(operations).map(([method, operation]) => {
      const live = path.replace(/{(\w+)}/g, ':$1');
      return { route: `${method.toUpperCase()} ${live}`, method: method.toUpperCase(), path: live, operation };
    }),
  );
  const isCalled = ({ route }: { route: string }) => !skipped.some(([pattern]) => pattern.test(route));
  // What others need goes first, and what deletes it, last.
  const order = (route: string) => {
    if (LAST.includes(route)) return 2 + LAST.indexOf(route);
    if (/^DELETE \/\w+\/delete\/:\w+Id\//.test(route)) return 1;
    if (FIRST.includes(route) || route.startsWith('POST /openai/creds')) return -1;
    return route === 'POST /instance/create' ? -2 : 0;
  };
  const calls = routes.filter(isCalled).sort((a, b) => order(a.route) - order(b.route));

  const done: Answered[] = [];
  const ids: Record<string, string> = {};
  const sent: Sent = {};
  for (const { route, method, path, operation } of calls) {
    await tell('reset');
    for (const [match, node] of scripts[route]?.whatsapp ?? []) await tell('reply', { match, node });
    if (scripts[route]?.catalog) await tell('graphql', { match: '', body: { data: scripts[route].catalog } });

    const area = path.split('/')[1];
    const url = new URL(
      api +
        path.replace(/:(\w+)/g, (_, name) => (name === 'instanceName' ? instance : (ids[name] ?? ids[area] ?? 'missing'))),
    );
    for (const { in: place, name, example } of operation.parameters) {
      if (place === 'query' && example !== undefined) url.searchParams.set(name, String(example));
    }
    if (url.searchParams.has('instanceName')) url.searchParams.set('instanceName', instance);

    const example = operation.requestBody?.content['application/json'].example;
    const isCreate = route === 'POST /instance/create';
    const change = scripts[route]?.data;
    const body = example && {
      ...example,
      ...(typeof change === 'function' ? change(sent) : change),
      ...(example.openaiCredsId && { openaiCredsId: ids.openaiCredsId }),
      ...(isCreate && { instanceName: instance }),
    };
    const { status, body: answer } = await send(method, url, body);
    if (/^POST \/\w+\/create\//.test(route) && answer?.id) ids[area] = answer.id;
    if (route.startsWith('POST /openai/creds')) ids.openaiCredsId = answer?.id;
    if (answer?.key?.id) sent[route] = answer.key.id;
    done.push({ route, status, body: answer, expected: Number(Object.keys(operation.responses)[0]) });

    if (isCreate) await ready(api, instance, headers, tell);
  }
  return done;
}

/** Waits for the connection, and leaves a received message that other examples name. */
async function ready(api: string, instance: string, headers: Record<string, string>, tell: (path: string, data?: Json) => Promise<void>) {
  const until = async (isDone: () => Promise<boolean>) => {
    for (let i = 0; i < 80; i++) {
      if (await isDone()) return;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    throw new Error('the simulated instance is not ready');
  };
  const ask = async (path: string, data?: Json) =>
    (await fetch(`${api}/${path}/${instance}`, { method: data ? 'POST' : 'GET', headers, body: data && JSON.stringify(data) })).json();

  await until(async () => (await ask('instance/connectionState')).instance?.state === 'open');
  await ask('settings/sendLimits', { perMinute: 60, perDay: 2000, unknownPerDay: 100, typingMs: 1 });
  await tell('emit', { event: 'chats.upsert', data: [{ id: person, name: 'Alex', unreadCount: 1 }] });
  await tell('emit', { event: 'labels.edit', data: { id: '1', name: 'New order', color: 1, deleted: false } });
  await tell('emit', {
    event: 'messages.upsert',
    data: {
      type: 'notify',
      messages: [
        {
          key: { id: '3EB0C5A277F7F9B6C599', remoteJid: person, fromMe: false },
          pushName: 'Alex',
          message: { conversation: 'Is my order ready?' },
          messageTimestamp: 1700000000,
        },
      ],
    },
  });
  await until(async () => (await ask('chat/findMessages', { where: { key: { remoteJid: person } } })).messages?.total > 0);
}

const isDate = /^\d{4}-\d\d-\d\dT/;
/** Keys of each message, which change every time and say nothing to a reader. */
const SECRETS = ['messageContextInfo', 'messageSecret'];
/** Bytes, which JSON writes as a list of numbers or as an object with a key per byte. */
const isBytes = (value: any) =>
  value && typeof value === 'object' && !Array.isArray(value) && (value.type === 'Buffer' || (Object.keys(value).length > 0 && Object.keys(value).every((key) => /^\d+$/.test(key))));

/** The same answer without what changes on each run, or would tell something about who recorded it. */
export function neutral(value: any, instance: string, name = ''): any {
  if (Array.isArray(value)) return value.slice(0, 2).map((item) => neutral(item, instance, name));
  if (value && typeof value === 'object') {
    // A whole number as WhatsApp's own format carries it.
    if ('low' in value && 'high' in value && /timestamp$/i.test(name)) return { ...value, low: 1700000000 };
    const kept = Object.entries(value).filter(([key, inner]) => !SECRETS.includes(key) && !isBytes(inner));
    return Object.fromEntries(kept.map(([key, inner]) => [key, neutral(inner, instance, key)]));
  }
  if (/timestamp(ms)?$/i.test(name) && Number(value) > 1e9) {
    const time = Number(value) > 1e12 ? 1700000000000 : 1700000000;
    return typeof value === 'string' ? String(time) : time;
  }
  if (typeof value !== 'string') return value;

  if (name === 'clientName') return 'my-server';
  if (isDate.test(value)) return '2026-01-15T10:00:00.000Z';
  if (/^c[a-z0-9]{24}$/.test(value)) return 'cm0000000000000000000001';
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(value)) {
    return ['hash', 'token'].includes(name) ? 'key-of-the-instance' : '00000000-0000-4000-8000-000000000001';
  }
  // With a letter: the ids of products and collections are only digits.
  if (['id', 'keyId'].includes(name) && /^(?=.*[A-F])[0-9A-F]{16,}$/.test(value)) return '3EB0C5A277F7F9B6C599';
  if (value.length > 300) return `${value.slice(0, 40)}…`;
  return value
    .replaceAll(instance, 'support')
    .replaceAll(myPhone, '15550100000')
    .replace(/^http:\/\/127\.0\.0\.1:\d+/, 'https://api.example.com')
    .replace(/(\/mms\/\w+\/)[\w-]+/, '$1AbCdEf')
    .replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, '00000000-0000-4000-8000-000000000001')
    .replace(/secret=\w+/, 'secret=…');
}

/** What a real answer has and the documented one does not, or the other way round. `null` fits anything. */
export function differences(documented: any, real: any, at = 'answer'): string[] {
  if (documented === null || real === null) return [];
  if (typeof documented !== typeof real || Array.isArray(documented) !== Array.isArray(real)) {
    return [`${at}: documented as ${typeof documented}, and is ${typeof real}`];
  }
  if (Array.isArray(documented)) {
    return documented.length && real.length ? differences(documented[0], real[0], `${at}[]`) : [];
  }
  if (typeof documented !== 'object') return [];
  const keys = [...new Set([...Object.keys(documented), ...Object.keys(real)])];
  return keys.flatMap((key) => {
    if (!(key in real)) return [`${at}.${key}: documented, and does not come`];
    if (!(key in documented)) return [`${at}.${key}: comes, and is not documented`];
    return differences(documented[key], real[key], `${at}.${key}`);
  });
}
