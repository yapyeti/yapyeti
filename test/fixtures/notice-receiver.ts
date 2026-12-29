import { once } from 'node:events';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

/** Whoever receives the signed notices of the CRM connector: it leaves out the ids that it already has. */
export async function startReceiver() {
  const receiver = {
    url: '',
    host: '',
    /** All that arrives, also what is repeated. */
    requests: [] as { path: string; headers: http.IncomingHttpHeaders; text: string; body: any }[],
    /** One for each id. */
    notices: new Map<string, any>(),
    trouble: undefined as
      | (() => 'lost' | 'ignored' | { status: number; headers?: Record<string, string> } | undefined)
      | undefined,
    stop: async () => {
      server.closeAllConnections();
      server.close();
      await once(server, 'close');
    },
  };

  const server = http.createServer(async (req, res) => {
    let text = '';
    for await (const chunk of req) text += chunk;
    const body = JSON.parse(text);
    receiver.requests.push({ path: req.url, headers: req.headers, text, body });
    const trouble = receiver.trouble?.();
    if (trouble === 'ignored') return;
    if (typeof trouble === 'object') return res.writeHead(trouble.status, trouble.headers).end();
    if (!receiver.notices.has(body.id)) receiver.notices.set(body.id, body);
    if (trouble !== 'lost') res.writeHead(200).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  receiver.host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  receiver.url = `http://${receiver.host}/hook/secret-path-only-for-tests`;
  return receiver;
}
