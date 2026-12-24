import { once } from 'node:events';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import { WebSocket, WebSocketServer } from 'ws';

/**
 * Stand-in for Vapi, made from its documentation: https://docs.vapi.ai/calls/websocket-transport and the schema of
 * `POST /call` in https://api.vapi.ai/api-json. Not verified against the real service.
 */
export async function startVapi(key: string) {
  const vapi = {
    url: '',
    /** Requests to `POST /call`, accepted or not. */
    requests: [] as { authorization?: string; type?: string; body: any }[],
    /** Calls whose audio was joined, in order. */
    calls: [] as { socket: WebSocket; audio: Buffer[]; messages: any[]; closed: boolean }[],
    /** Status to answer `POST /call` with. */
    status: 201,
    /** How long `POST /call` takes. */
    delayMs: 0,
    /** Whether the socket of a call can be joined. */
    joinable: true,
    stop: async () => {
      wss.clients.forEach((client) => client.terminate());
      server.closeAllConnections();
      server.close();
      await once(server, 'close');
    },
  };
  let created = 0;
  const server = http.createServer(async (req, res) => {
    let text = '';
    for await (const chunk of req) text += chunk;
    const body = JSON.parse(text || '{}');
    vapi.requests.push({ authorization: req.headers.authorization, type: req.headers['content-type'], body });
    await new Promise((resolve) => setTimeout(resolve, vapi.delayMs));
    res.setHeader('content-type', 'application/json');
    if (req.method !== 'POST' || req.url !== '/call') return res.writeHead(404).end('{}');
    if (req.headers.authorization !== `Bearer ${key}`) return res.writeHead(401).end('{}');
    if (vapi.status !== 201) return res.writeHead(vapi.status).end(JSON.stringify({ message: 'refused' }));
    const id = `call-${++created}`;
    const transport = {
      provider: 'vapi.websocket',
      websocketCallUrl: `${vapi.url.replace('http', 'ws')}/${id}/transport`,
    };
    res.writeHead(201);
    res.end(
      JSON.stringify({ id, type: 'vapi.websocketCall', status: 'queued', assistantId: body.assistantId, transport }),
    );
  });
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, sock, head) => {
    if (!vapi.joinable || !/^\/call-\d+\/transport$/.test(req.url)) return sock.end('HTTP/1.1 404 Not Found\r\n\r\n');
    wss.handleUpgrade(req, sock, head, (socket) => {
      const call = { socket, audio: [] as Buffer[], messages: [] as any[], closed: false };
      vapi.calls.push(call);
      socket.on('close', () => (call.closed = true));
      socket.on('message', (data: Buffer, isBinary) => {
        if (isBinary) call.audio.push(data);
        else call.messages.push(JSON.parse(data.toString()));
      });
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  vapi.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return vapi;
}
