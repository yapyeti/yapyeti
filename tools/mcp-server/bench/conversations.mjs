// Several conversations with an AI at once, each one with its own process of the MCP server, as Claude Code starts them.
// load.js calls it: k6 does not speak MCP. It needs `npm ci` in the folder of YapYeti, which brings the client of MCP.
//   POST /read     looks for the chats and reads one
//   POST /forbid   tries to send to a number that is not in the list
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';

import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const { CONVERSATIONS = '5', PORT = '3301' } = process.env;
const args = [fileURLToPath(new URL('../dist/index.js', import.meta.url))];
// Both are made up. The second one is not in the list: if the server had a fault, the message would go out.
const env = { ...process.env, YAPYETI_SEND_TO: '15550100001' };
const FORBIDDEN = '15550100666';

const conversations = await Promise.all(
  Array.from({ length: Number(CONVERSATIONS) }, async () => {
    const client = new Client({ name: 'bench', version: '1.0.0' });
    await client.connect(new StdioClientTransport({ command: process.execPath, args, env }));
    return async (name, input) => {
      const { content, isError } = await client.callTool({ name, arguments: input });
      return { text: content[0].text, isError };
    };
  }),
);

const kinds = {
  async '/read'(call) {
    const chats = await call('search_chats', { limit: 50 });
    const [chat] = /chat-\w+/.exec(chats.text) ?? [];
    if (chats.isError || !chat) throw new Error(`There are no chats: ${chats.text}`);
    const messages = await call('read_messages', { chat, limit: 50 });
    if (messages.isError || !messages.text.includes('"messages"')) throw new Error(messages.text);
  },
  async '/forbid'(call) {
    const { text, isError } = await call('send_text', { number: FORBIDDEN, text: 'This has to stay here' });
    if (!isError || !text.includes('Nothing was sent')) throw new Error(`It was not refused: ${text}`);
  },
};

let turn = 0;
createServer(async (request, response) => {
  const done = kinds[request.url]?.(conversations[turn++ % conversations.length]);
  const error = await Promise.resolve(done ?? Promise.reject(new Error('There is no such route'))).then(
    () => undefined,
    (reason) => reason,
  );
  response.writeHead(error ? 500 : 200).end(String(error ?? ''));
}).listen(Number(PORT), '127.0.0.1', () => console.log(`${conversations.length} conversations`));
