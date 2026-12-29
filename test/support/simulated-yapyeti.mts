import { once } from 'node:events';
import http from 'node:http';

/**
 * The routes of YapYeti that the web panel uses, with the messages in memory. Node.js runs it as it is, without building, for
 * the load of tools/web-panel.
 */

export const KEY = 'instance-key/only+for-tests';
export const GLOBAL_KEY = 'global-key-only-for-tests';
export const INSTANCE = 'support';

export const ME = '15550100000@s.whatsapp.net';
export const ANA = '15550100001@s.whatsapp.net';
export const ANA_HIDDEN = '200000000000001@lid';
export const BEA = '15550100002@s.whatsapp.net';
export const GROUP = '120363000000000001@g.us';

/** Secrets that YapYeti has beside what the panel asks for. The panel does not know them, so it cannot search for them. */
export const SECRETS = {
  token: 'secret-token-of-the-instance',
  chatwoot: 'secret-token-of-chatwoot',
  proxy: 'secret-password-of-the-proxy',
  media: 'secret-key-of-a-file',
  message: 'secret-of-a-message',
  signature: 'secret-signature-of-an-address',
};

/** What a request of the API is answered with: a status and a body, or nothing at all to cut the connection. */
type Answer = { status: number; body?: unknown; headers?: Record<string, string> } | undefined;

let made = 0;

/** The routes of YapYeti that the panel uses, with the messages in memory and with the shape of the real answers. */
export async function startYapYeti() {
  const state = {
    connection: 'open',
    messages: [] as any[],
    /** By address. With `null` it has no count: only the status of each message. */
    unread: {} as Record<string, number | null>,
    /** The name of each group that has one. */
    groups: {} as Record<string, string>,
    history: { pending: 0, progress: 100 },
    sendStop: null as unknown,
    /** What `fetchInstances` says of the last time that WhatsApp closed it. */
    closed: {} as Record<string, unknown>,
    /** The other address of a number, for who asks WhatsApp. */
    hidden: {} as Record<string, string>,
    /** The bytes of the files, by the `ref` of their message. */
    files: {} as Record<string, Buffer>,
    requests: [] as { route: string; key: string; body: any; query: URLSearchParams }[],
    /** Instead of the usual answer, by route. */
    answers: {} as Record<string, (body: any) => Answer | Promise<Answer>>,
    /** Who can be called, as the settings of the voice say. Without `instanceCanChange`, it is a YapYeti from before. */
    limits: {
      allowedDestinations: [] as string[],
      maxConcurrentCalls: 1,
      instanceCanChange: false as boolean | undefined,
      instanceMaxConcurrentCalls: 1 as number | undefined,
    },
    link: { base64: '', pairingCode: null as string | null },
  };

  const pageOf = (rows: any[], { page = 1, offset = 50 }: any) => rows.slice((page - 1) * offset, page * offset);
  const newestFirst = () =>
    state.messages.toSorted((a, b) => b.messageTimestamp - a.messageTimestamp || (a.id < b.id ? 1 : -1));
  const isAsked = (message: any, { id, key, messageTimestamp }: any = {}) => {
    const at = message.messageTimestamp * 1_000;
    return (
      (!id || message.id === id) &&
      (!key?.remoteJid || message.key.remoteJid === key.remoteJid) &&
      (key?.fromMe === undefined || message.key.fromMe === key.fromMe) &&
      (!messageTimestamp?.gte || !messageTimestamp.lte || at <= Date.parse(messageTimestamp.lte))
    );
  };

  const voice = (): Answer => {
    const connector = { source: 'instance', url: 'wss://voice.example.test/', tokenSet: true };
    return {
      status: 200,
      body: { enabled: true, connected: true, settings: { connector, limits: state.limits }, calls: [] },
    };
  };

  const routes: Record<string, (body: any, query: URLSearchParams) => Answer> = {
    connectionState: () => ({ status: 200, body: { instance: { instanceName: INSTANCE, state: state.connection } } }),
    fetchInstances: () => ({
      status: 200,
      body: [
        {
          name: INSTANCE,
          ownerJid: ME,
          profileName: 'Shop',
          token: SECRETS.token,
          Chatwoot: { token: SECRETS.chatwoot },
          Proxy: { password: SECRETS.proxy },
          ...state.closed,
        },
      ],
    }),
    historyStatus: () => ({ status: 200, body: { history: state.history, token: SECRETS.token } }),
    sendLimits: () => ({ status: 200, body: { sendLimits: {}, sendStop: state.sendStop } }),
    findMessages: (body) => {
      const found = newestFirst().filter((message) => isAsked(message, body.where));
      return { status: 200, body: { messages: { total: found.length, records: pageOf(found, body) } } };
    },
    findChats: ({ where, take = 1e9, skip = 0 }) => {
      const newest = newestFirst();
      const names = new Map<string, string>();
      for (const { key, pushName } of newest)
        if (!key.fromMe && !names.has(key.remoteJid)) names.set(key.remoteJid, pushName);
      const chats = new Map<string, any>();
      for (const message of newest) {
        const { remoteJid } = message.key;
        if (chats.has(remoteJid) || (where?.remoteJid && where.remoteJid !== remoteJid)) continue;
        // A group has its own name, or none: never the one of whoever writes in it.
        const pushName = remoteJid.endsWith('@g.us') ? state.groups[remoteJid] : names.get(remoteJid);
        const { [remoteJid]: unreadCount = 0 } = state.unread;
        chats.set(remoteJid, { remoteJid, pushName, unreadCount, lastMessage: message });
      }
      return { status: 200, body: [...chats.values()].slice(skip, skip + take) };
    },
    fetchLid: ({ number }) => ({ status: 200, body: { lid: state.hidden[number] ?? null } }),
    markMessageAsRead: ({ readMessages }) => {
      for (const { remoteJid } of readMessages) {
        if (state.unread[remoteJid]) state.unread[remoteJid] = 0;
        const isUnread = ({ key, status }: any) => key.remoteJid === remoteJid && status === 'DELIVERY_ACK';
        for (const message of state.messages.filter(isUnread)) message.status = 'READ';
      }
      return { status: 201, body: { message: 'Read messages', read: 'success' } };
    },
    sendText: ({ number, text }) => {
      const message = add({ conversation: text }, { from: number, isMine: true });
      return { status: 201, body: { ...message, token: SECRETS.token } };
    },
    getBase64FromMediaMessage: ({ message }) => {
      const file = state.files[message.key.id];
      if (!file) return { status: 400, body: { message: ['The file is not there'] } };
      return { status: 201, body: { base64: file.toString('base64'), mediaKey: SECRETS.media } };
    },
    connect: () => {
      if (state.connection === 'open')
        return { status: 200, body: { instance: { instanceName: INSTANCE, state: 'open' } } };
      return { status: 200, body: { ...state.link, code: 'code of the qr', count: 1 } };
    },
    status: voice,
    limits: ({ add = [], remove = [], maxConcurrentCalls }) => {
      const { limits } = state;
      const refuse = (status: number, why: string) => ({ status, body: { response: { message: [why] } } });
      if (!limits.instanceCanChange) return refuse(403, 'instanceCanChange: only with the global key');
      if (maxConcurrentCalls > limits.instanceMaxConcurrentCalls)
        return refuse(403, 'maxConcurrentCalls: it cannot go over the most');
      const kept = limits.allowedDestinations.filter((entry) => !remove.includes(entry));
      const all = [...new Set<string>([...kept, ...add])];
      if (all.length > 1_000) return refuse(400, 'allowedDestinations: there is room for 1000 entries');
      Object.assign(limits, { allowedDestinations: all, ...(maxConcurrentCalls && { maxConcurrentCalls }) });
      return voice();
    },
    restart: () => ({ status: 200, body: { instance: { state: 'connecting' } } }),
    logout: () => ({ status: 200, body: { status: 'SUCCESS' } }),
    '': () => ({ status: 200, body: { version: '3.0.2', notice: 'This system uses Evolution API' } }),
  };

  /** A message as YapYeti stores it, with what it has inside that nobody has to see. */
  function add(content: Record<string, any>, more: Record<string, any> = {}) {
    const {
      from = ANA,
      isMine = false,
      at = Math.floor(Date.now() / 1_000),
      name = 'Ana',
      key,
      updates = [],
      context,
      id,
      status,
    } = more;
    const number = String(++made).padStart(6, '0');
    const hidden = (one: any) =>
      one && typeof one === 'object'
        ? {
            ...one,
            mediaKey: SECRETS.media,
            directPath: `/v/${SECRETS.signature}`,
            jpegThumbnail: SECRETS.media,
            url: `https://files.example.test/?sign=${SECRETS.signature}`,
          }
        : one;
    const message = {
      id: id ?? `message${number}`,
      key: {
        remoteJid: from.includes('@') ? from : `${from}@s.whatsapp.net`,
        fromMe: isMine,
        id: `REF${number}`,
        ...key,
      },
      pushName: name,
      message: {
        ...Object.fromEntries(Object.entries(content).map(([kind, one]) => [kind, hidden(one)])),
        messageContextInfo: { messageSecret: SECRETS.message },
        mediaUrl: `https://files.example.test/?sign=${SECRETS.signature}`,
      },
      messageType: Object.keys(content)[0],
      messageTimestamp: at,
      contextInfo: context,
      status,
      MessageUpdate: updates.map((status: string) => ({ status })),
      instanceId: 'the id of the instance',
    };
    state.messages.push(message);
    return message;
  }

  const server = http.createServer(async (req, res) => {
    let text = '';
    for await (const chunk of req) text += chunk;
    const { pathname, searchParams: query } = new URL(req.url, 'http://api');
    const [, , route = '', instance] = pathname.split('/');
    const body = text ? JSON.parse(text) : {};
    const key = String(req.headers.apikey);
    const say = (answer: Answer) => {
      if (!answer) return req.socket.destroy();
      res
        .writeHead(answer.status, { 'content-type': 'application/json', ...answer.headers })
        .end(JSON.stringify(answer.body ?? {}));
    };
    const isKnown = [KEY, GLOBAL_KEY].includes(key);
    // As the guards of YapYeti: to the key of an instance, another one does not exist nor stop existing.
    if (instance && instance !== INSTANCE && key === GLOBAL_KEY)
      return say({ status: 404, body: { response: { message: [`The "${instance}" instance does not exist`] } } });
    if (route && (!isKnown || (instance && instance !== INSTANCE)))
      return say({ status: 401, body: { message: 'Unauthorized' } });
    state.requests.push({ route, key, body, query });
    say(await (state.answers[route] ?? routes[route])?.(body, query));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as { port: number };

  return Object.assign(state, {
    url: `http://127.0.0.1:${port}`,
    add,
    asked: (route: string) => state.requests.filter((request) => request.route === route),
    usual: (route: string, body: any) => routes[route](body, new URLSearchParams()),
    stop: () => {
      server.closeAllConnections();
      server.close();
    },
  });
}
export type FakeYapYeti = Awaited<ReturnType<typeof startYapYeti>>;
