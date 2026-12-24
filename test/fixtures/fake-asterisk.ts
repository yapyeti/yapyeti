import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import { WebSocket, WebSocketServer } from 'ws';

const FRAME_BYTES = 640;

/**
 * Stand-in for the parts of Asterisk 22 that the connector uses: ARI and the WebSocket channel, with the limits of
 * its source (channels/chan_websocket.c). The real one is in tools/voip-asterisk-connector/e2e.
 */
export class FakeChannel {
  socket?: WebSocket;
  answered = false;
  hungUp = false;
  /** The number that the dialplan finds: it runs as soon as the channel is answered. */
  numberWhenAnswered?: string;
  /** Audio left in the queue, in frames, and whatever is short of one. */
  played: Buffer[] = [];
  /** What the phone has heard, once `play` is used. */
  heard = Buffer.alloc(0);
  buffering = false;
  /** Frames that it says are waiting, when they are not the ones received. */
  queueLength?: number;
  /** How many times it was asked how long its queue is. */
  timesAsked = 0;
  problems: string[] = [];
  /** It says nothing more, and its connection stays open. */
  frozen = false;

  constructor(
    readonly originate: any,
    private readonly globals: Record<string, string>,
    readonly connectionId = randomUUID(),
  ) {}

  event(event: string, extra = {}) {
    this.socket.send(JSON.stringify({ event, channel_id: this.originate.channelId, ...extra }));
  }

  hangUp() {
    this.hungUp = true;
    this.socket?.close(1000);
  }

  /** Lets the phone hear this much of the queue. */
  play(ms: number) {
    const queue = Buffer.concat(this.played);
    this.heard = Buffer.concat([this.heard, queue.subarray(0, ms * 32)]);
    this.played = [queue.subarray(ms * 32)];
  }

  receive(data: Buffer, isBinary: boolean) {
    if (this.frozen) return;
    if (!isBinary) return this.command(data);
    if (data.length > 65_500) {
      this.problems.push(`message of ${data.length} bytes`);
      return this.hangUp();
    }
    // Outside of buffering, what is short of a frame is thrown away.
    this.played.push(this.buffering ? data : data.subarray(0, data.length - (data.length % FRAME_BYTES)));
  }

  private command(data: Buffer) {
    if (data.length > 128) return void this.problems.push('command over 128 bytes');
    const { command } = JSON.parse(data.toString());
    if (command === 'ANSWER') {
      this.answered = true;
      this.numberWhenAnswered = this.globals[`WHATSAPP_NUMBER_${this.originate.channelId}`];
    } else if (command === 'HANGUP') this.hangUp();
    else if (command === 'START_MEDIA_BUFFERING') {
      if (this.buffering) this.problems.push('buffering twice');
      this.buffering = true;
    } else if (command === 'FLUSH_MEDIA') {
      this.played = [];
      this.buffering = false;
    } else if (command === 'GET_STATUS') {
      this.timesAsked += 1;
      const played = Buffer.concat(this.played).length;
      this.event('STATUS', { queue_length: this.queueLength ?? Math.floor(played / FRAME_BYTES) });
    } else this.problems.push(`unknown command ${command}`);
  }
}

export async function startAsterisk(user: string, password: string) {
  const expected = `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;
  const asterisk = {
    url: '',
    channels: [] as FakeChannel[],
    globals: {} as Record<string, string>,
    /** Status to answer a new channel with. */
    status: 200,
    /** Status to answer with when it is asked for a global variable. */
    readStatus: 200,
    /** Holds the answer about a global variable, which is already decided. */
    held: undefined as Promise<void> | undefined,
    /** How long a new channel takes. */
    delayMs: 0,
    /** Whether the channel says that its audio is ready. */
    ready: true,
    stop: async () => {
      wss.clients.forEach((client) => client.terminate());
      server.closeAllConnections();
      server.close();
      await once(server, 'close');
    },
  };
  const server = http.createServer(async (req, res) => {
    let text = '';
    for await (const chunk of req) text += chunk;
    const body = text ? JSON.parse(text) : {};
    const url = new URL(req.url, 'http://asterisk');
    const reply = (status: number, answer: object = {}) =>
      res
        .writeHead(status, { 'content-type': 'application/json' })
        .end(status === 204 ? undefined : JSON.stringify(answer));
    if (req.headers.authorization !== expected) return reply(401);
    if (req.method === 'POST' && url.pathname === '/ari/channels') {
      await new Promise((resolve) => setTimeout(resolve, asterisk.delayMs));
      if (asterisk.status !== 200) return reply(asterisk.status);
      asterisk.channels.push(new FakeChannel(body, asterisk.globals));
      return reply(200, { id: body.channelId });
    }
    if (req.method === 'POST' && url.pathname === '/ari/asterisk/variable') {
      if (body.value === undefined) delete asterisk.globals[body.variable];
      else asterisk.globals[body.variable] = body.value;
      return reply(204);
    }
    if (req.method === 'GET' && url.pathname === '/ari/asterisk/variable') {
      const value = asterisk.globals[url.searchParams.get('variable')] ?? '';
      await asterisk.held;
      return reply(asterisk.readStatus, { value });
    }
    const [, id, action] = url.pathname.match(/^\/ari\/channels\/([^/]+)(\/variable)?$/) ?? [];
    const channel = asterisk.channels.find(({ originate }) => originate.channelId === id);
    if (!channel) return reply(404);
    if (req.method === 'DELETE') {
      channel.hangUp();
      return reply(204);
    }
    if (action && req.method === 'POST') return reply(409, { message: 'Channel not in Stasis application' });
    if (url.searchParams.get('variable') === 'MEDIA_WEBSOCKET_CONNECTION_ID')
      return reply(200, { value: channel.connectionId });
    return reply(404);
  });
  const wss = new WebSocketServer({
    noServer: true,
    handleProtocols: (protocols) => protocols.has('media') && 'media',
  });
  server.on('upgrade', (req, sock, head) => {
    const channel = asterisk.channels.find(({ connectionId }) => req.url === `/media/${connectionId}`);
    if (!channel) return sock.end('HTTP/1.1 404 Not Found\r\n\r\n');
    wss.handleUpgrade(req, sock, head, (socket) => {
      channel.socket = socket;
      socket.on('message', (data: Buffer, isBinary) => channel.receive(data, isBinary));
      socket.on('close', () => (channel.hungUp = true));
      if (asterisk.ready)
        channel.event('MEDIA_START', { format: 'slin16', optimal_frame_size: FRAME_BYTES, ptime: 20 });
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  asterisk.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return asterisk;
}
