import { once } from 'node:events';
import { type AddressInfo, connect, createServer, type Server, Socket } from 'node:net';
import tls from 'node:tls';

const LOOPBACK = '127.0.0.1';

/**
 * A proxy of this machine that notes each destination it is asked for. It never leaves the machine: the tunnel ends in
 * the port that `answers` has for that host, and any other is refused.
 */
export async function recordingProxy(protocol: 'http' | 'socks5', answers: Record<string, number> = {}) {
  const asked: string[] = [];
  const open = new Set<Socket>();

  const tunnel = (client: Socket, destination: string, ready: string | Buffer, refusal: string | Buffer) => {
    asked.push(destination);
    const port = answers[destination.split(':')[0]];
    if (!port) return void client.end(refusal);
    const upstream = connect(port, LOOPBACK);
    upstream.on('error', () => client.destroy()).on('close', () => client.destroy());
    client.on('close', () => upstream.destroy());
    client.write(ready);
    client.pipe(upstream).pipe(client);
  };

  const http = (client: Socket) => {
    let head = '';
    const read = (data: Buffer) => {
      head += data.toString('latin1');
      if (!head.includes('\r\n\r\n')) return;
      client.off('data', read);
      const destination = head.split(' ')[1];
      tunnel(client, destination, 'HTTP/1.1 200 OK\r\n\r\n', 'HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n');
    };
    client.on('data', read);
  };

  const socks = (client: Socket) => {
    client.once('data', () => {
      client.write(Buffer.from([5, 0]));
      client.once('data', (request) => {
        // Only names: an address here would mean that the name was looked up outside of the proxy.
        const isName = request[3] === 3;
        const end = 5 + request[4];
        const destination = isName ? `${request.subarray(5, end)}:${request.readUInt16BE(end)}` : 'an address:0';
        const answer = (code: number) => Buffer.from([5, code, 0, 1, 0, 0, 0, 0, 0, 0]);
        tunnel(client, destination, answer(0), answer(5));
      });
    });
  };

  const server = createServer((client) => {
    open.add(client);
    client.on('error', () => client.destroy()).on('close', () => open.delete(client));
    if (protocol === 'http') http(client);
    else socks(client);
  });
  const port = await listen(server);
  return {
    asked,
    answers,
    settings: { enabled: true, host: LOOPBACK, port: String(port), protocol, username: '', password: '' },
    close: () => (open.forEach((socket) => socket.destroy()), server.close()),
  };
}

async function listen(server: Server): Promise<number> {
  server.listen(0, LOOPBACK);
  await once(server, 'listening');
  return (server.address() as AddressInfo).port;
}

/** Refuses each connection that would leave this machine, and notes where it went. */
export function withoutInternet() {
  const direct: string[] = [];
  const original = Socket.prototype.connect;
  Socket.prototype.connect = function (this: Socket, ...args: any[]) {
    const options = Array.isArray(args[0]) ? args[0][0] : args[0];
    const host = typeof options === 'object' ? options.host : typeof args[1] === 'string' ? args[1] : undefined;
    if (options?.path || !host || host === LOOPBACK || host === 'localhost') return original.apply(this, args as any);
    direct.push(`${host}:${options.port ?? options}`);
    process.nextTick(() => this.destroy(new Error('The tests do not reach the internet')));
    return this;
  } as any;
  return { direct, restore: () => void (Socket.prototype.connect = original) };
}

/**
 * An https server without a certificate, which would need a key in the repository or a tool to make one. The clients of
 * this process accept it until `close`.
 */
export async function anonymousHttps(answer: (path: string) => { status?: number; body?: Buffer | string } | undefined) {
  const { DEFAULT_CIPHERS } = tls;
  const { NODE_TLS_REJECT_UNAUTHORIZED } = process.env;
  tls.DEFAULT_CIPHERS = 'ADH-AES128-GCM-SHA256:@SECLEVEL=0';
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

  const asked: string[] = [];
  const open = new Set<Socket>();
  // Without `dhparam`, only the newest versions of Node have the parameters that this cipher needs.
  const options = { maxVersion: 'TLSv1.2', ciphers: tls.DEFAULT_CIPHERS, dhparam: 'auto' } as const;
  const server = tls.createServer(options, (socket) => {
    open.add(socket);
    socket.on('error', () => socket.destroy()).on('close', () => open.delete(socket));
    let head = '';
    socket.on('data', (data) => {
      head += data.toString('latin1');
      if (!head.includes('\r\n\r\n')) return;
      const path = head.split(' ')[1];
      head = '';
      asked.push(path);
      const given = answer(path);
      // It says nothing: whoever asks waits.
      if (!given) return;
      const body = Buffer.from(given.body ?? '');
      socket.write(`HTTP/1.1 ${given.status ?? 200} Answer\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n`);
      socket.end(body);
    });
  });
  const port = await listen(server);
  return {
    asked,
    port,
    close: () => {
      tls.DEFAULT_CIPHERS = DEFAULT_CIPHERS;
      if (NODE_TLS_REJECT_UNAUTHORIZED === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
      else process.env.NODE_TLS_REJECT_UNAUTHORIZED = NODE_TLS_REJECT_UNAUTHORIZED;
      open.forEach((socket) => socket.destroy());
      server.close();
    },
  };
}
