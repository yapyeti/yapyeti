// Connects WhatsApp calls from YapYeti to an Asterisk PBX (docs/voice/connector-protocol.md, version 1).
//
// For each call YapYeti opens one WebSocket here. The connector asks Asterisk (ARI) for a WebSocket channel that
// waits unanswered, joins its audio, and only then accepts YapYeti's socket. When the WhatsApp call is answered it
// answers the channel, which enters the dialplan (ASTERISK_CONTEXT, extension `s`): the dialplan decides what rings.
//
// When YapYeti asks it to dial a phone, it does the same with a second channel, in the context `whatsapp-transfer`.
//
// Environment: CONNECTOR_TOKEN, ASTERISK_URL, ASTERISK_USER, ASTERISK_PASSWORD, ASTERISK_CONTEXT, PORT,
// PING_INTERVAL_MS. Secrets and phone numbers are never logged.

import { randomUUID, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import http from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';

import { WebSocket, WebSocketServer } from 'ws';

const BYTES_PER_MS = 32; // s16le, 16 kHz, mono: what Asterisk calls slin16
const MAX_MESSAGE_BYTES = 64 * 1_024;
const MAX_ASTERISK_MESSAGE_BYTES = 64_000; // Asterisk ends the call over 65,500; a multiple of its 640-byte frame
const MAX_BACKLOG_BYTES = 3_000 * BYTES_PER_MS; // as much as YapYeti holds
const CUSHION = Buffer.alloc(120 * BYTES_PER_MS); // silence that hides late audio, as in YapYeti
const FRAME_MS = 20; // what Asterisk plays at a time
const MAX_LAG_MS = 1_000; // the phone never hears the caller later than this
const PREPARE_TIMEOUT_MS = 4_000; // YapYeti waits 5 seconds for the socket by default
const CREATE_TIMEOUT_MS = 10_000;
const QUEUE_CHECK_MS = 1_000;
const MAX_UNANSWERED_CHECKS = 10; // Asterisk is gone, though its connection is still open
const RING_TIMEOUT_S = 180; // how long a channel waits for the WhatsApp call to be answered
const TRANSFER_CONTEXT = 'whatsapp-transfer';
const TRANSFER_CHECK_MS = 100; // how often Asterisk is asked if the phone has been answered
const TRANSFER_BLIND_MS = 3_000; // without an answer about it, a phone could be answered and nobody would know
const CONFIRM_TIMEOUT_MS = 3_000; // how long a phone that has answered waits for YapYeti if the agent leaves
const MAX_CALL_S = 3_600; // the most that YapYeti allows
const MAX_RING_S = 60;
const DIAL_FAILURES = { BUSY: 'busy', NOANSWER: 'no_answer' }; // of DIALSTATUS; any other is `unavailable`
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const PHONE = /^\d{5,15}$/;

const env = (name, fallback) => {
  const value = process.env[name] || fallback;
  if (!value) throw new Error(`${name} is not set`);
  return value;
};

const CONNECTOR_TOKEN = env('CONNECTOR_TOKEN');
if (CONNECTOR_TOKEN.length < 16) throw new Error('CONNECTOR_TOKEN must have at least 16 characters');
const ASTERISK_URL = env('ASTERISK_URL', 'http://asterisk:8088').replace(/\/+$/, '');
// fetch refuses such an address, and writes it whole in its error.
if (ASTERISK_URL.includes('@')) throw new Error('ASTERISK_URL must not carry a user or a password');
const ASTERISK_CONTEXT = env('ASTERISK_CONTEXT', 'from-whatsapp');
const ASTERISK_AUTH = `Basic ${Buffer.from(`${env('ASTERISK_USER', 'evolution')}:${env('ASTERISK_PASSWORD')}`).toString('base64')}`;
const PORT = Number(env('PORT', '8097'));
const PING_INTERVAL_MS = Number(process.env.PING_INTERVAL_MS || 15_000);
// With another, the second ping can go before the answer to the first one, and every call would end.
if (!(PING_INTERVAL_MS >= 100 && PING_INTERVAL_MS <= 600_000))
  throw new Error('PING_INTERVAL_MS must be a number of milliseconds from 100 to 600000');

const log = (callId, message) => console.log(`${new Date().toISOString()} [${callId ?? '-'}] ${message}`);

function authorized(header) {
  const expected = Buffer.from(`Bearer ${CONNECTOR_TOKEN}`);
  const given = Buffer.from(String(header ?? ''));
  return given.length === expected.length && timingSafeEqual(given, expected);
}

async function ari(method, path, body, signal = AbortSignal.timeout(PREPARE_TIMEOUT_MS)) {
  const response = await fetch(`${ASTERISK_URL}/ari${path}`, {
    method,
    headers: { authorization: ASTERISK_AUTH, 'content-type': 'application/json' },
    body: body && JSON.stringify(body),
    redirect: 'error',
    signal,
  });
  if (!response.ok) throw new Error(`Asterisk answered ${response.status} to ${method} ${path.split('/')[1]}`);
  return response.status === 204 ? undefined : response.json();
}

/**
 * Leaves the number of the other person for the dialplan, which reads it when the channel is answered.
 * It is only known once the channel exists, and ARI cannot set variables of a channel outside of its applications.
 */
const leaveNumber = (channelId, value) =>
  ari('POST', '/asterisk/variable', { variable: `WHATSAPP_NUMBER_${channelId}`, value });

const deleteNumber = (channelId) => ari('POST', '/asterisk/variable', { variable: `WHATSAPP_NUMBER_${channelId}` });

// How the phone that a channel dials is doing: the dialplan writes it, because ARI cannot see a channel that is gone.
const transferStatus = (channelId) => `WHATSAPP_TRANSFER_${channelId}`;
const readTransfer = async (channelId) =>
  (await ari('GET', `/asterisk/variable?variable=${transferStatus(channelId)}`)).value;
const deleteTransfer = (channelId) => ari('POST', '/asterisk/variable', { variable: transferStatus(channelId) });

const hangUpChannel = (channelId) => ari('DELETE', `/channels/${channelId}`).catch(() => undefined);

const parse = (data) => {
  try {
    return JSON.parse(data.toString()) ?? {};
  } catch {
    return {};
  }
};

/** Joins the audio of a waiting channel. Resolves once Asterisk says it is ready. */
function openMedia(connectionId, signal) {
  return new Promise((resolve, reject) => {
    const url = `${ASTERISK_URL.replace(/^http/, 'ws')}/media/${encodeURIComponent(connectionId)}`;
    const media = new WebSocket(url, 'media', { headers: { authorization: ASTERISK_AUTH } });
    const giveUp = () => media.terminate();
    signal.addEventListener('abort', giveUp, { once: true });
    media.on('error', () => undefined); // `close` always follows
    media.once('close', () => reject(new Error('Asterisk closed the audio')));
    media.on('message', function ready(data, isBinary) {
      if (isBinary || parse(data).event !== 'MEDIA_START') return;
      media.off('message', ready);
      signal.removeEventListener('abort', giveUp);
      resolve(media);
    });
  });
}

/** Leaves a channel ready in Asterisk, unanswered: nothing rings yet. Once answered, it goes to `context`. */
async function prepareChannel({ instance, callId, direction }, { context, extension, variables }, signal) {
  const channelId = `whatsapp-${randomUUID()}`;
  let originated;
  try {
    const originate = {
      endpoint: 'WebSocket/INCOMING/c(slin16)f(json)n',
      context,
      extension,
      priority: 1,
      timeout: RING_TIMEOUT_S,
      channelId,
      variables: {
        WHATSAPP_INSTANCE: instance,
        WHATSAPP_CALL: callId,
        WHATSAPP_DIRECTION: direction,
        ...variables,
      },
    };
    // Not cancelled when YapYeti gives up: Asterisk could create the channel after being asked to delete it.
    originated = ari('POST', '/channels', originate, AbortSignal.timeout(CREATE_TIMEOUT_MS));
    await Promise.race([originated, once(signal, 'abort').then(() => signal.throwIfAborted())]);
    const path = `/channels/${channelId}/variable?variable=MEDIA_WEBSOCKET_CONNECTION_ID`;
    const { value } = await ari('GET', path, undefined, signal);
    return { channelId, media: await openMedia(value, signal) };
  } catch (error) {
    const remove = () => hangUpChannel(channelId);
    originated.then(remove, remove);
    throw error;
  }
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

/** The audio of one channel, both ways. `heard` gets what its phone says, and `gone` is called when it ends. */
function openLine({ channelId, media }, { callId, stats, heard, gone }) {
  const isOpen = () => media.readyState === WebSocket.OPEN;
  const command = (name) => isOpen() && media.send(JSON.stringify({ command: name }));
  let paused = false; // Asterisk asked to stop sending
  let playedAt = 0; // when Asterisk will have played what it has been sent
  let latest = Buffer.alloc(0); // the last voice it was sent, as long as the cushion
  let unanswered = 0; // checks since Asterisk last said anything

  // While buffering, Asterisk cuts messages of any size into its own frames.
  const startBuffering = () => command('START_MEDIA_BUFFERING');

  /** Forgets what Asterisk has not played yet, so the phone hears the present. */
  const skipToNow = (now) => {
    command('FLUSH_MEDIA');
    startBuffering();
    stats.droppedIn += Math.round(Math.max(playedAt - now, 0) * BYTES_PER_MS);
    playedAt = now;
  };

  const play = (pcm) => {
    stats.in += pcm.length;
    if (paused || !isOpen() || media.bufferedAmount > MAX_BACKLOG_BYTES) {
      stats.droppedIn += pcm.length;
      return;
    }
    const now = performance.now();
    // After a stall the audio arrives in a burst. Played in full, the caller would sound late until the end.
    if (playedAt - now > MAX_LAG_MS) {
      skipToNow(now);
      // The end of what was forgotten does as a cushion: with silence, each skip would be heard as a cut.
      media.send(latest);
      playedAt += latest.length / BYTES_PER_MS;
      stats.droppedIn -= latest.length;
    }
    if (playedAt <= now) {
      media.send(CUSHION);
      playedAt = now + CUSHION.length / BYTES_PER_MS;
    }
    playedAt += pcm.length / BYTES_PER_MS;
    for (let at = 0; at < pcm.length; at += MAX_ASTERISK_MESSAGE_BYTES) {
      media.send(pcm.subarray(at, at + MAX_ASTERISK_MESSAGE_BYTES));
    }
    latest = Buffer.concat([latest, pcm]).subarray(-CUSHION.length);
  };

  media.on('message', (data, isBinary) => {
    unanswered = 0;
    if (isBinary) return heard(data);
    const { event, queue_length: queued } = parse(data);
    if (event === 'MEDIA_XOFF') {
      paused = true;
      skipToNow(performance.now());
    }
    // Asterisk plays late when its machine is busy, so what it has left is asked now and then.
    if (event === 'STATUS' && Number.isInteger(queued)) playedAt = performance.now() + queued * FRAME_MS;
    if (event === 'MEDIA_XON') paused = false;
    if (event === 'ERROR') log(callId, 'Asterisk refused a command');
  });
  media.on('close', gone);

  startBuffering();
  const queueCheck = setInterval(() => {
    // Counted, not timed: after a freeze of this machine, what Asterisk said meanwhile is still to be read.
    if (unanswered === MAX_UNANSWERED_CHECKS) {
      log(callId, 'Asterisk does not answer');
      media.terminate();
    }
    unanswered += 1;
    command('GET_STATUS');
  }, QUEUE_CHECK_MS);

  return {
    isOpen,
    play,
    answer: () => command('ANSWER'),
    hangUp: () => {
      clearInterval(queueCheck);
      command('HANGUP');
      media.close();
      return hangUpChannel(channelId); // also when the audio is stuck
    },
  };
}

function connect(socket, channel, call) {
  const { callId } = call;
  const { channelId } = channel;
  const stats = { in: 0, out: 0, droppedIn: 0, droppedOut: 0 };
  let number;
  let numberLeft;
  let answered = false;
  let agentLeft; // while the phone was on its way: the timer that ends the call
  let phone; // the one that YapYeti asked to dial, while it rings and afterwards

  const tell = (message) => socket.readyState === WebSocket.OPEN && socket.send(JSON.stringify({ v: 1, ...message }));

  const sendToWhatsApp = (data) => {
    if (socket.readyState !== WebSocket.OPEN) return;
    if (socket.bufferedAmount > MAX_BACKLOG_BYTES) {
      stats.droppedOut += data.length;
      return;
    }
    stats.out += data.length;
    socket.send(data);
  };

  const hangUpWhatsApp = () => {
    if (socket.readyState !== WebSocket.OPEN) return;
    log(callId, 'the PBX hung up');
    if (phone && phone.line !== active) void dropPhone(); // now: the socket can take long to close
    tell({ type: 'hangup', reason: 'the PBX hung up' });
    socket.close(1000);
  };

  const activeGone = () => {
    // Somebody may have picked up the phone: Asterisk has to say it, and then YapYeti if they get the call.
    if (phone?.line && phone.line !== active) agentLeft = setTimeout(hangUpWhatsApp, CONFIRM_TIMEOUT_MS);
    else hangUpWhatsApp();
  };

  // The person on WhatsApp speaks with one line at a time: only that one is heard, and only that one can end the call.
  let active;
  const addLine = (ofChannel, gone) => {
    const line = openLine(ofChannel, {
      callId,
      stats,
      heard: (data) => line === active && sendToWhatsApp(data),
      gone: () => (line === active ? activeGone() : gone?.()),
    });
    return line;
  };
  active = addLine(channel);

  const answer = async () => {
    if (answered) return;
    answered = true;
    log(callId, 'answered');
    if (number) {
      numberLeft = leaveNumber(channelId, number).catch(() => log(callId, 'the PBX did not take the number'));
      await numberLeft;
    }
    active.answer();
  };

  /** Hangs up the phone that was dialled, whatever it was doing. */
  const dropPhone = async () => {
    const { cancelled, line, channelId: dialled } = phone;
    phone = undefined;
    cancelled.abort();
    if (!line) return;
    await line.hangUp();
    await deleteTransfer(dialled).catch(() => undefined);
  };

  /** The person goes on with the agent, if it is still there. */
  const withoutPhone = () => {
    void dropPhone();
    if (agentLeft) hangUpWhatsApp();
  };

  /** Dials a phone on a second channel. The person goes on with whoever was speaking until YapYeti confirms it. */
  const dial = async ({ id, number: extension, ringSeconds, maxSeconds }) => {
    const dialling = { id, cancelled: new AbortController(), answered: false };
    const isOver = () => phone !== dialling;
    const fail = (reason, why) => {
      if (isOver()) return;
      log(callId, `the phone is not on the call: ${reason} (${why})`);
      tell({ type: 'dial_status', id, status: 'failed', reason });
      withoutPhone();
    };
    phone = dialling;
    tell({ type: 'dial_status', id, status: 'ringing' });
    log(callId, 'dialling a phone');

    const variables = { WHATSAPP_RING_SECONDS: String(ringSeconds), WHATSAPP_MAX_MS: String(maxSeconds * 1_000) };
    const signal = AbortSignal.any([dialling.cancelled.signal, AbortSignal.timeout(PREPARE_TIMEOUT_MS)]);
    let second;
    try {
      second = await prepareChannel(call, { context: TRANSFER_CONTEXT, extension, variables }, signal);
    } catch (error) {
      return fail('unavailable', `no channel: ${error.message}`);
    }
    const line = addLine(second, () => dialling.answered && fail('unavailable', 'it hung up before the confirmation'));
    // Answering is what dials, and what costs money.
    if (isOver()) return void line.hangUp();
    Object.assign(dialling, { line, channelId: second.channelId });
    line.answer();

    let status = '';
    let readAt = performance.now();
    while (!status) {
      // Before asking: the dialplan writes how it went and then hangs up, and what the agent left behind may have changed.
      const wasOpen = line.isOpen();
      const hadLeft = agentLeft;
      try {
        status = await readTransfer(second.channelId);
        readAt = performance.now();
      } catch (error) {
        if (performance.now() - readAt > TRANSFER_BLIND_MS) {
          return fail('unavailable', `the PBX does not say how it is doing: ${error.message}`);
        }
      }
      if (isOver()) return;
      if (!status && hadLeft) return hangUpWhatsApp(); // it still rings, and there is nobody to wait with
      if (!status && !wasOpen) return fail('unavailable', 'the channel ended without a word: look at the dialplan');
      if (!status) await sleep(TRANSFER_CHECK_MS);
      if (isOver()) return;
    }
    if (status === 'NOTALLOWED') return fail('unavailable', 'the number is not in TRUNK_ALLOWED');
    if (status !== 'ANSWERED') return fail(DIAL_FAILURES[status] ?? 'unavailable', `Asterisk says ${status}`);
    if (!line.isOpen()) return fail('unavailable', 'it hung up at once');
    dialling.answered = true;
    log(callId, 'the phone answered');
    tell({ type: 'dial_status', id, status: 'answered' });
  };

  const joinPhone = () => {
    clearTimeout(agentLeft);
    const before = active;
    active = phone.line; // from here on, the end of the other does not end the call
    void before.hangUp();
    log(callId, 'the phone is on the call');
  };

  const isTime = (seconds, most) => Number.isInteger(seconds) && seconds > 0 && seconds <= most;
  const isDial = ({ id, number: to, ringSeconds, maxSeconds }) =>
    ID.test(id) && PHONE.test(to) && isTime(ringSeconds, MAX_RING_S) && isTime(maxSeconds, MAX_CALL_S);

  socket.on('message', (data, isBinary) => {
    if (isBinary) {
      void answer(); // YapYeti sends no audio before the call is answered
      active.play(data);
      return;
    }
    const message = parse(data);
    if (message.v !== 1) return;
    if (message.type === 'start' && PHONE.test(message.peer?.number ?? '')) number = message.peer.number;
    if (message.type === 'answered') void answer();
    // Not while it closes: the PBX has hung up, and nobody would be there to speak with the phone.
    if (message.type === 'dial' && isDial(message) && socket.readyState === WebSocket.OPEN) {
      if (!phone) void dial(message);
      else if (message.id !== phone.id)
        tell({ type: 'dial_status', id: message.id, status: 'failed', reason: 'unavailable' });
    }
    if (!phone || message.id !== phone.id || phone.line === active) return;
    if (message.type === 'dial_confirmed' && phone.answered) joinPhone();
    if (message.type === 'transfer_status' && message.status === 'failed') {
      log(callId, 'the transfer is off');
      withoutPhone();
    }
  });

  socket.on('error', () => undefined); // `close` always follows
  socket.on('close', () => {
    log(
      callId,
      `ended: to the phone ${stats.in} B (${stats.droppedIn} dropped), from the phone ${stats.out} B (${stats.droppedOut} dropped)`,
    );
    clearTimeout(agentLeft);
    if (phone?.line !== active) void active.hangUp();
    if (phone) void dropPhone();
    void numberLeft?.then(() => deleteNumber(channelId)).catch(() => undefined);
  });

  if (!active.isOpen()) socket.close(1011);
}

const server = http.createServer((req, res) => {
  res.writeHead(req.url === '/health' ? 200 : 404).end();
});
const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });

const refuse = (sock, status) => {
  sock.once('finish', () => sock.destroy());
  sock.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
};

/** Checks the request. Returns the call, or the status to refuse it with. */
function readRequest(req) {
  if (!authorized(req.headers.authorization)) return { refused: '401 Unauthorized' };
  if (!URL.canParse(req.url, 'http://connector')) return { refused: '400 Bad Request' };
  const { pathname, searchParams } = new URL(req.url, 'http://connector');
  if (pathname !== '/call') return { refused: '404 Not Found' };
  const call = {
    instance: searchParams.get('instance') ?? '',
    callId: searchParams.get('callId') ?? '',
    direction: searchParams.get('direction') === 'outgoing' ? 'outgoing' : 'incoming',
  };
  return ID.test(call.instance) && ID.test(call.callId) ? { call } : { refused: '400 Bad Request' };
}

server.on('upgrade', async (req, sock, head) => {
  const givenUp = new AbortController();
  const giveUp = () => givenUp.abort();
  sock.on('error', () => sock.destroy());
  const { call, refused } = readRequest(req);
  if (refused) {
    log(null, `refused: ${refused}`);
    return refuse(sock, refused);
  }

  // YapYeti may give up while the channel is prepared. Without reading, the end of the socket would go unnoticed.
  sock.on('end', giveUp).on('close', giveUp).resume();
  let channel;
  try {
    const signal = AbortSignal.any([givenUp.signal, AbortSignal.timeout(PREPARE_TIMEOUT_MS)]);
    channel = await prepareChannel(call, { context: ASTERISK_CONTEXT, extension: 's' }, signal);
  } catch (error) {
    log(call.callId, `refused: Asterisk is not ready (${error.message})`);
    return refuse(sock, '503 Service Unavailable');
  }
  sock.off('end', giveUp).off('close', giveUp);
  let accepted = false;
  wss.handleUpgrade(req, sock, head, (socket) => {
    accepted = true;
    log(call.callId, `ready (${call.direction})`);
    watch(socket, call.callId);
    connect(socket, channel, call);
  });
  // Refused by `ws`: a socket that is gone, or a request that is not a WebSocket.
  if (!accepted) {
    channel.media.close();
    void hangUpChannel(channel.channelId);
  }
});

server.listen(PORT, () =>
  log(null, `listening on ${server.address().port}, Asterisk at ${new URL(ASTERISK_URL).host}`),
);
