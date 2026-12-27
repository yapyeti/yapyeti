// Voice connector between YapYeti's WhatsApp calls and a LiveKit room with a voice agent. It follows version 1 of
// the protocol in docs/voice/connector-protocol.md.
//
// YapYeti opens one WebSocket per call: ws://<bridge>/call?instance=<id>&callId=<id>&direction=<dir>, with
// `Authorization: Bearer <BRIDGE_TOKEN>`, before the call is answered. The bridge joins a room
// `wa-<instance>-<callId>` and only then accepts the socket. If LiveKit does not work, the call is not picked up.
//
// When somebody answers, it asks LiveKit to dispatch the agent (AGENT_NAME, with AGENT_METADATA), publishes what the
// person says and sends back what the agent says. When either side goes away the other is closed: the room is deleted
// when the call ends, and the socket is closed when the room ends (the agent hung up), so YapYeti hangs up.
//
// The agent can ask for the call to be transferred with a data message on the topic `transfer`, and hears how it goes
// on `transfer_status`.
//
// Environment: LIVEKIT_URL (ws://...), LIVEKIT_API_KEY, LIVEKIT_API_SECRET, BRIDGE_TOKEN, AGENT_NAME,
// AGENT_METADATA (JSON), PORT (8095), PING_INTERVAL_MS (15000). The secrets are never logged.

import { timingSafeEqual } from 'node:crypto';
import http from 'node:http';

import {
  AudioFrame,
  AudioSource,
  AudioStream,
  LocalAudioTrack,
  Room,
  RoomEvent,
  TrackKind,
  TrackPublishOptions,
  TrackSource,
} from '@livekit/rtc-node';
import { AccessToken, AgentDispatchClient, RoomServiceClient } from 'livekit-server-sdk';
import { WebSocketServer } from 'ws';

import { answeredOnce, messageType, reasonOf, transferMessage } from './control.mjs';
import { closeReason, FRAME_SAMPLES, Framer, SAMPLE_RATE } from './framer.mjs';

// Three seconds of call PCM, as much as YapYeti holds; past it, agent audio is dropped. With less, a stall of one
// second would lose voice here before YapYeti could make up for it.
const MAX_SOCKET_BACKLOG = 3 * SAMPLE_RATE * 2;
const MAX_FRAMES_IN_FLIGHT = 50; // one second of caller audio waiting for LiveKit; past it, caller audio is dropped
const MAX_MESSAGE_BYTES = 64 * 1_024;
const AGENT_JOIN_TIMEOUT_MS = 15_000;
const ID = /^[A-Za-z0-9_-]{1,64}$/;

const env = (name, fallback) => {
  const value = process.env[name] ?? fallback;
  if (value === undefined || value === '') throw new Error(`${name} is not set`);
  return value;
};

const LIVEKIT_URL = env('LIVEKIT_URL');
const LIVEKIT_HTTP = LIVEKIT_URL.replace(/^ws/, 'http');
const API_KEY = env('LIVEKIT_API_KEY');
const API_SECRET = env('LIVEKIT_API_SECRET');
const BRIDGE_TOKEN = env('BRIDGE_TOKEN');
const SECRETS = [API_KEY, API_SECRET, BRIDGE_TOKEN];
const AGENT_NAME = env('AGENT_NAME', 'dynamic-agent');
const AGENT_METADATA = JSON.parse(env('AGENT_METADATA', '{}'));
const PORT = Number(env('PORT', '8095'));
const PING_INTERVAL_MS = Number(process.env.PING_INTERVAL_MS || 15_000);
// With another, the second ping can go before the answer to the first one, and every call would end.
if (!(PING_INTERVAL_MS >= 100 && PING_INTERVAL_MS <= 600_000))
  throw new Error('PING_INTERVAL_MS must be a number of milliseconds from 100 to 600000');

const dispatcher = new AgentDispatchClient(LIVEKIT_HTTP, API_KEY, API_SECRET);
const rooms = new RoomServiceClient(LIVEKIT_HTTP, API_KEY, API_SECRET);

const log = (callId, message) => console.log(`${new Date().toISOString()} [${callId ?? '-'}] ${message}`);

function authorized(header) {
  const expected = Buffer.from(`Bearer ${BRIDGE_TOKEN}`);
  const given = Buffer.from(String(header ?? ''));
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** Joins the room of the call, ready to speak. Throws, and leaves nothing behind, if LiveKit does not work. */
async function joinRoom({ instance, callId, direction }) {
  const roomName = `wa-${instance}-${callId}`;
  const room = new Room();
  const source = new AudioSource(SAMPLE_RATE, 1, 1_000);
  // Leaves and deletes the room, which ends the job of the agent too.
  const leave = async () => {
    await room.disconnect().catch(() => undefined);
    await rooms.deleteRoom(roomName).catch(() => undefined);
    await source.close().catch(() => undefined);
  };
  try {
    // An agent that looks at this prefix can treat it as a phone call. LiveKit's own mark, `kind`, is not SIP here.
    const token = new AccessToken(API_KEY, API_SECRET, { identity: `sip_whatsapp_${callId}`, ttl: '10m' });
    token.addGrant({ roomJoin: true, room: roomName, canPublish: true, canSubscribe: true });
    await room.connect(LIVEKIT_URL, await token.toJwt(), { autoSubscribe: true, dynacast: false });
    const track = LocalAudioTrack.createAudioTrack('whatsapp-caller', source);
    await room.localParticipant.publishTrack(track, new TrackPublishOptions({ source: TrackSource.SOURCE_MICROPHONE }));
  } catch (error) {
    await leave();
    throw error;
  }
  log(callId, `joined ${roomName} (${direction})`);
  return { room, roomName, source, leave };
}

/**
 * YapYeti can disappear without closing the socket: its machine goes off, or the network is cut. If it does not answer
 * a ping before the next one, the socket is cut, and `close` ends the call on this side too.
 */
function watch(socket, callId) {
  let alive = true;
  const pings = setInterval(() => {
    if (!alive) {
      log(callId, 'YapYeti does not answer');
      return socket.terminate();
    }
    alive = false;
    socket.ping();
  }, PING_INTERVAL_MS);
  socket.on('pong', () => (alive = true));
  socket.on('close', () => clearInterval(pings));
}

function bridgeCall(socket, { callId, direction }, { room, roomName, source, leave }) {
  const stats = { in: 0, out: 0, dropped: 0, droppedIn: 0, captured: 0, captureErrors: 0 };
  let closed = false;
  let agentTimer;
  /** The last word to the agent about a transfer. The room is not deleted under it. */
  let telling;

  const close = async (why) => {
    if (closed) return;
    closed = true;
    clearTimeout(agentTimer);
    log(
      callId,
      `closing: ${why} (in ${stats.in} B, ${stats.captured} frames to LiveKit, ${stats.captureErrors} refused,` +
        ` ${stats.droppedIn} B dropped; out ${stats.out} B, dropped ${stats.dropped} B)`,
    );
    if (socket.readyState === socket.OPEN) socket.close(1000, closeReason(why));
    await Promise.race([telling, new Promise((resolve) => setTimeout(resolve, 1_000))]);
    await leave();
  };

  socket.on('close', () => void close('call ended'));
  socket.on('error', () => void close('socket error'));

  // The agent is only asked for once somebody answers, or it would greet a phone that is still ringing.
  const askForAgent = async () => {
    // Nobody should sit in silence waiting for an agent that is not coming.
    agentTimer = setTimeout(() => {
      if (!listening) void close(`no agent after ${AGENT_JOIN_TIMEOUT_MS / 1000} s`);
    }, AGENT_JOIN_TIMEOUT_MS);
    const callType = direction === 'outgoing' ? 'outbound' : 'inbound';
    const metadata = JSON.stringify({ ...AGENT_METADATA, call_type: callType, channel: 'whatsapp' });
    await dispatcher.createDispatch(roomName, AGENT_NAME, { metadata });
    log(callId, `asked for agent ${AGENT_NAME}`);
    // The call ended meanwhile, and the dispatch may have created its room again.
    if (closed) await leave();
  };
  socket.on(
    'message',
    answeredOnce(() =>
      askForAgent().catch((error) => {
        // The reason stays in this log: the one of the closing goes to YapYeti.
        log(callId, `LiveKit said: ${reasonOf(error, SECRETS)}`);
        void close('the agent could not be asked for');
      }),
    ),
  );

  // Frames go to LiveKit one after another, in order; if LiveKit falls behind, new ones are dropped, not queued.
  const framer = new Framer();
  let capturing = Promise.resolve();
  let inFlight = 0;
  socket.on('message', (data, isBinary) => {
    if (!isBinary || closed) return;
    stats.in += data.length;
    for (const samples of framer.push(data)) {
      if (inFlight >= MAX_FRAMES_IN_FLIGHT) {
        stats.droppedIn += samples.byteLength;
        continue;
      }
      inFlight++;
      capturing = capturing
        .then(() => source.captureFrame(new AudioFrame(samples, SAMPLE_RATE, 1, FRAME_SAMPLES)))
        .then(
          () => stats.captured++,
          () => {
            if (stats.captureErrors++ === 0) log(callId, 'caller audio refused by LiveKit');
          },
        )
        .finally(() => inFlight--);
    }
  });

  room.on(RoomEvent.DataReceived, (payload, participant, _kind, topic) => {
    if (topic !== 'transfer' || closed || socket.readyState !== socket.OPEN) return;
    const message = transferMessage(Buffer.from(payload).toString());
    log(callId, `transfer ${message ? 'asked for' : 'not understood, ignored,'} by ${participant?.identity ?? 'the server'}`);
    if (message) socket.send(message);
  });
  socket.on('message', (data, isBinary) => {
    if (isBinary || closed || messageType(data.toString()) !== 'transfer_status') return;
    telling = room.localParticipant
      ?.publishData(data, { reliable: true, topic: 'transfer_status' })
      .catch(() => log(callId, 'the agent could not be told about the transfer'));
  });

  // Only the first audio track is sent back: two tracks into one socket would interleave into noise.
  let listening = false;
  room.on(RoomEvent.TrackSubscribed, (track, _publication, participant) => {
    if (track.kind !== TrackKind.KIND_AUDIO) return;
    if (listening) {
      log(callId, `ignoring another audio track from ${participant.identity}`);
      return;
    }
    listening = true;
    clearTimeout(agentTimer);
    log(callId, `listening to ${participant.identity}`);
    void (async () => {
      const stream = new AudioStream(track, SAMPLE_RATE, 1);
      for await (const frame of stream) {
        if (closed) break;
        if (socket.bufferedAmount > MAX_SOCKET_BACKLOG) {
          stats.dropped += frame.data.byteLength;
          continue;
        }
        socket.send(Buffer.from(frame.data.buffer, frame.data.byteOffset, frame.data.byteLength));
        stats.out += frame.data.byteLength;
      }
    })().catch(() => log(callId, 'agent audio stopped'));
  });
  room.on(RoomEvent.LocalTrackSubscribed, () => log(callId, 'the agent is listening to the caller'));
  room.on(RoomEvent.ParticipantDisconnected, (participant) => {
    log(callId, `${participant.identity} left`);
    if (room.remoteParticipants.size === 0) void close('agent left');
  });
  room.on(RoomEvent.Disconnected, () => void close('room ended'));

  // It may have dropped between joining it and opening the socket.
  if (!room.isConnected) void close('room ended');
}

const server = http.createServer((req, res) => {
  res.writeHead(req.url === '/health' ? 200 : 404).end();
});
const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });

// As `ws` does when it refuses a handshake: send the status, then drop the socket once it is written.
const refuse = (sock, status) => {
  sock.once('finish', () => sock.destroy());
  sock.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
};

server.on('upgrade', (req, sock, head) => {
  // A client that resets mid-handshake must not take the whole bridge (and every call on it) down.
  sock.on('error', () => sock.destroy());
  let url;
  try {
    url = new URL(req.url, 'http://bridge');
  } catch {
    log(null, 'refused: bad request line');
    return refuse(sock, '400 Bad Request');
  }
  if (url.pathname !== '/call' || !authorized(req.headers.authorization)) {
    log(null, 'refused: wrong path or token');
    return refuse(sock, '401 Unauthorized');
  }
  const params = {
    instance: url.searchParams.get('instance'),
    callId: url.searchParams.get('callId'),
    direction: url.searchParams.get('direction') === 'outgoing' ? 'outgoing' : 'incoming',
  };
  if (!ID.test(params.instance ?? '') || !ID.test(params.callId ?? '')) {
    log(null, 'refused: bad instance or call id');
    return refuse(sock, '400 Bad Request');
  }
  // Accepting the socket tells YapYeti to answer or dial, so LiveKit goes first.
  joinRoom(params).then(
    (joined) => {
      if (sock.destroyed) return void joined.leave();
      let accepted = false;
      wss.handleUpgrade(req, sock, head, (socket) => {
        accepted = true;
        log(params.callId, 'call connected');
        watch(socket, params.callId);
        bridgeCall(socket, params, joined);
      });
      // `ws` answers a malformed handshake by itself, without calling back.
      if (!accepted) void joined.leave();
    },
    (error) => {
      log(params.callId, `refused: LiveKit did not take the call: ${reasonOf(error, SECRETS)}`);
      refuse(sock, '503 Service Unavailable');
    },
  );
});

server.listen(PORT, () => log(null, `listening on ${PORT}, agent ${AGENT_NAME}, LiveKit ${new URL(LIVEKIT_URL).host}`));
