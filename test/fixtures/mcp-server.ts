import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { once } from 'events';
import { createServer } from 'http';
import type { AddressInfo } from 'net';

import { configOf } from '../../tools/mcp-server/src/config';
import { SentLog } from '../../tools/mcp-server/src/sent-log';
import { serverOf } from '../../tools/mcp-server/src/server';
import { whatsappOf } from '../../tools/mcp-server/src/whatsapp';

export const GLOBAL_KEY = 'global-key-of-the-tests';
/** With digits like the ones of a number: hiding numbers must not leave the rest of it. */
export const KEY = 'key-of/the "instance" B6-567890976401';
export const OWNER = '15550100001';
export const FRIEND = '15550100002';
export const STRANGER = '15550100666';

type Row = Record<string, any>;
type Request = { route: string; body: any };

/** A YapYeti that writes down all that it is asked for, and does nothing else. */
export async function startYapYeti() {
  const requests: Request[] = [];
  const state = {
    chats: [] as Row[],
    messages: [] as Row[],
    /** Answers this instead, to what sends or calls. */
    refusal: undefined as { status: number; body: unknown; headers?: Record<string, string> } | undefined,
    /** Cuts the connection, to what sends or calls. */
    cuts: false,
    /** What happens when something that sends or calls arrives. */
    onArrival: () => {},
  };

  const answers: Record<string, (body: any) => unknown> = {
    'GET /instance/connectionState/support': () => ({ instance: { instanceName: 'support', state: 'open' } }),
    'POST /chat/findChats/support': ({ take }) => state.chats.slice(0, take),
    // Either of the two addresses, the newest first.
    'POST /chat/findMessages/support': ({ where, offset }) => ({
      messages: {
        records: state.messages
          .filter(({ id, key }) =>
            where.id
              ? id === where.id
              : (where.key.fromMe === undefined || key.fromMe === where.key.fromMe) &&
                (key.remoteJid === where.key.remoteJid ||
                  (where.key.remoteJidAlt && key.remoteJidAlt === where.key.remoteJidAlt)),
          )
          .sort((a, b) => b.messageTimestamp - a.messageTimestamp)
          .slice(0, offset),
      },
    }),
    'POST /message/sendText/support': () => ({ key: { id: `SENT-${requests.length}` } }),
    'POST /voip/place/support': () => ({ callId: 'CALL-1', status: 'offering' }),
  };

  const server = createServer(async (request, response) => {
    let text = '';
    for await (const chunk of request) text += chunk;
    // Somebody can have named the instance as its number.
    const route = `${request.method} ${request.url}`.replace(new RegExp(`/${OWNER}$`), '/support');
    const body = text ? JSON.parse(text) : undefined;
    requests.push({ route, body });

    const answer = (status: number, json: unknown, headers = {}) =>
      response.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(json));
    const key = request.headers.apikey;
    if (route === 'POST /verify-creds' && key === GLOBAL_KEY)
      return answer(200, { facebookUserToken: 'secret-of-meta' });
    if (route === 'POST /verify-creds' || (key !== KEY && key !== GLOBAL_KEY)) {
      return answer(401, { status: 401, error: 'Unauthorized', response: { message: 'Unauthorized' } });
    }

    const acts = /sendText|place/.test(route);
    if (acts) state.onArrival();
    // It keeps what it sends under the number, also for a person that it knows by the private id.
    if (route.includes('sendText') && !state.refusal) {
      state.messages.push(messageFrom(body.number, body.text, { pushName: null, key: { fromMe: true } }));
    }
    if (acts && state.cuts) return request.socket.destroy();
    if (acts && state.refusal) return answer(state.refusal.status, state.refusal.body, state.refusal.headers);
    if (!answers[route]) return answer(404, { status: 404, response: { message: [`Cannot ${route}`] } });
    return answer(200, answers[route](body));
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');

  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    requests,
    state,
    /** What left for WhatsApp. */
    sent: () => requests.filter(({ route }) => /sendText|place/.test(route)).map(({ body }) => body),
    stop: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

/** The server with an AI at the other end, which is the test. */
export async function connect(env: Record<string, string>) {
  const config = configOf(env);
  const whatsapp = whatsappOf(config);
  await whatsapp.checkKey();
  const log = config.sendTo.length || config.callTo.length ? new SentLog(config) : undefined;

  const [here, there] = InMemoryTransport.createLinkedPair();
  await serverOf(config, whatsapp, log).connect(there);
  const client = new Client({ name: 'tests', version: '1.0.0' });
  await client.connect(here);

  const call = async (name: string, input: Record<string, unknown> = {}) => {
    const { content, isError } = await client.callTool({ name, arguments: input }).catch((error: Error) => ({
      content: [{ type: 'text', text: error.message }],
      isError: true,
    }));
    return { text: (content as { text: string }[]).map(({ text }) => text).join('\n'), isError: isError === true };
  };

  return {
    call,
    tools: async () => (await client.listTools()).tools,
    instructions: client.getInstructions(),
    /** What is between the marks. */
    data: async (name: string, input?: Record<string, unknown>) => dataOf((await call(name, input)).text),
  };
}

export function dataOf(text: string) {
  const [, , json] = /^<whatsapp-(\w+)>\n([\s\S]*)\n<\/whatsapp-\1>$/m.exec(text) ?? [];
  if (!json) throw new Error(`There is no marked data in: ${text}`);
  return JSON.parse(json);
}

let rows = 0;
/** A message as `findMessages` gives it. */
export const messageFrom = (phone: string, conversation: string, more: Row = {}): Row => ({
  id: `row-${++rows}`,
  pushName: 'Alex',
  messageType: 'conversation',
  message: { conversation },
  messageTimestamp: 1_700_000_000 + rows,
  ...more,
  key: { id: `WA-${rows}`, remoteJid: `${phone}@s.whatsapp.net`, fromMe: false, ...more.key },
});

/** A chat as `findChats` gives it, with its last message. */
export const chatOf = (lastMessage: Row, more: Row = {}): Row => ({
  id: null,
  remoteJid: lastMessage.key.remoteJid,
  pushName: lastMessage.pushName,
  unreadCount: 1,
  lastMessage,
  ...more,
});
