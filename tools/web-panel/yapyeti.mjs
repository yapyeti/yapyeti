// What the panel can ask of YapYeti, and nothing else.
//
// The key of an instance can do everything, also delete it. So only this file has the client of the SDK, and the rest of the
// panel has these operations. An answer of YapYeti can have keys inside: the token of the instance, the ones of Chatwoot, of a
// proxy or of a file. None goes out of here: what an operation gives back is made here, field by field.
import { randomUUID } from 'node:crypto';

import { YapYeti, YapYetiApiError, YapYetiConnectionError } from '@yapyeti/sdk';

import { fileIn } from './files.mjs';
import { Refusal } from './refusal.mjs';
import { addressOf, chatRow, isGroup, messageRow, nameOf, numberOf } from './rows.mjs';

const MB = 1_048_576;
const TIMEOUT_MS = 15_000;
const CONNECT_TIMEOUT_MS = 30_000;
/** A send can wait almost a minute for its turn: docs/send-limits.md. */
const SEND_TIMEOUT_MS = 90_000;
/** WhatsApp is asked again after five seconds, and what is long takes to come. */
const FILE_TIMEOUT_MS = 90_000;
/** In memory it is several times that. */
const MAX_READ_BYTES = 4 * MB;
/** A power of two: a page that is too large is read in halves. */
export const MESSAGES_AT_ONCE = 64;
export const CHATS_AT_ONCE = 100;

/** Why WhatsApp ended the connection, when it does not come back by itself. */
const CLOSED_BY = { 401: 'loggedOut', 403: 'refused', 440: 'replaced' };

/** The key opens the whole server, so with it the panel does not work at all. */
export class GlobalKeyError extends Error {}

const statusOf = (error) => (error instanceof YapYetiApiError ? error.status : undefined);
const timeOf = (record) => Number(record?.messageTimestamp) || 0;
const isTooLarge = (error) => error instanceof YapYetiConnectionError && error.reason === 'too-large';

/** YapYeti says why in its own words, which can have a number inside. Only what kind of problem it is goes on. */
function problemOf(error) {
  if (error instanceof Refusal) return error;
  const status = statusOf(error);
  if ([401, 403, 404].includes(status)) return new Refusal(503, 'refused');
  if (status === 429) return new Refusal(503, 'busy', error.retryAfter ?? 5);
  if (status < 500) return new Refusal(502, 'failed');
  return new Refusal(503, 'unreachable');
}

/** What YapYeti answers when it cannot connect, or start again. */
function linkProblem(error) {
  const known = { 400: [409, 'disconnected'], 424: [409, 'whatsappClosed'], 500: [503, 'notLoaded'] }[statusOf(error)];
  return known ? new Refusal(...known) : error;
}

/** Why YapYeti does not change who can be called. Its words start with the name of the limit. */
function limitsProblem(error) {
  // A YapYeti from before has no such route. That the instance does not exist is also a 404, in other words.
  if (statusOf(error) === 404 && error.reasons.some((reason) => reason.startsWith('Cannot POST')))
    return new Refusal(409, 'limitsTooOld');
  if (![400, 403].includes(statusOf(error))) return error;
  const name = error.reasons.map((reason) => /^(\w+): /.exec(reason)?.[1]).find(Boolean);
  const code = {
    instanceCanChange: 'limitsLocked',
    maxConcurrentCalls: 'overTheMost',
    allowedDestinations: 'listFull',
  }[name];
  return code ? new Refusal(409, code) : error;
}

const ANYONE = '*';
/** Who can be called. An entry is a number, or how the ones that can be called begin, with a `*` at the end. */
function callLimitsOf(answer) {
  const { limits } = answer?.settings ?? {};
  const allowed = Array.isArray(limits?.allowedDestinations) ? limits.allowedDestinations : [];
  const { instanceCanChange: canChange } = limits ?? {};
  return {
    isOff: answer?.enabled !== true,
    isAnyone: allowed.includes(ANYONE),
    numbers: allowed.filter((entry) => /^\d+\*?$/.test(entry)),
    atOnce: Number(limits?.maxConcurrentCalls) || 1,
    most: Number(limits?.instanceMaxConcurrentCalls) || 1,
    // A YapYeti from before does not say it, and has nowhere to change it.
    canChange: typeof canChange === 'boolean' ? canChange : null,
  };
}

/** The reasons for which YapYeti sends nothing. They come as texts, some in Portuguese. */
const NOT_SENT = [
  [/^Limite .* 60 segundos/, 'minuteLimit'],
  [/^Limite .* sem contato/, 'strangersLimit'],
  [/^Limite .* 24 horas/, 'dayLimit'],
  [/^Fila de envio/, 'queueFull'],
  [/^(Envio suspenso|Conexão suspensa)/, 'stopped'],
  [/^Group not found/, 'notInGroup'],
  [/nothing was sent|nada foi enviado/i, 'whatsappFailed'],
];

/**
 * Whether a message that failed is sure not to have left. Only for what YapYeti says with those words, or if it was never
 * reached. For anything else it may have left: a plain 400 is also what comes when WhatsApp fails halfway.
 */
function sendProblem(error) {
  const { body, reasons = [], retryAfter } = error ?? {};
  // Some come with the name of the error before.
  const texts = reasons.map((reason) => reason.replace(/^\w*Error: /, ''));
  const said = NOT_SENT.find(([words]) => texts.some((text) => words.test(text)))?.[1];
  const items = [body?.response?.message ?? body?.message ?? []].flat();
  if (said) return { state: 'notSent', error: said, retryAfter };
  if (items.some((item) => item?.exists === false)) return { state: 'notSent', error: 'notOnWhatsApp' };
  if (items.some((item) => item?.nothingSent === true))
    return { state: 'notSent', error: 'whatsappFailed', retryAfter };
  if (statusOf(error) === 429) return { state: 'notSent', error: 'busy', retryAfter };
  // The guards of YapYeti answer these before they look at the message.
  if ([401, 403, 404].includes(statusOf(error))) return { state: 'notSent', error: 'refused' };
  if (error instanceof YapYetiConnectionError && !error.outcomeUnknown)
    return { state: 'notSent', error: 'unreachable' };
  return { state: 'unknown' };
}

/** @param {{ url: string, instance: string, key: string, onGlobalKey: () => void }} options */
export function createYapYeti({ url, instance, key, onGlobalKey }) {
  const options = {
    url,
    apiKey: key,
    allowHttp: true, // the address was checked at start
    timeoutMs: TIMEOUT_MS,
    maxRetries: 1,
    maxAnswerBytes: MAX_READ_BYTES,
  };
  const client = new YapYeti(options);

  /**
   * With a name that does not exist, YapYeti answers 401 to the key of an instance and 404 to the global one. The answers with
   * the keys would not say it: a server can be set to leave them out.
   */
  async function probe() {
    const stranger = `web-panel-${randomUUID()}`;
    const answer = await client.instances.connectionState(stranger).catch((error) => error);
    if (statusOf(answer) === 401) return;
    const isGlobal =
      !(answer instanceof Error) ||
      (statusOf(answer) === 404 && answer.reasons.some((reason) => reason.includes('does not exist')));
    if (!isGlobal) throw statusOf(answer) ? new Refusal(503, 'refused') : problemOf(answer);
    onGlobalKey();
    throw new GlobalKeyError();
  }
  let checking;
  /** Nothing is asked before the key is known not to be the global one. It is asked again until YapYeti answers. */
  function check() {
    checking ??= probe().catch((error) => {
      if (!(error instanceof GlobalKeyError)) checking = undefined;
      throw error;
    });
    return checking;
  }

  /** Runs one request, after the check. What fails goes out as a Refusal, with `isUnknown` if YapYeti can have done it. */
  async function ask(request) {
    await check();
    try {
      return await request(client);
    } catch (error) {
      throw Object.assign(problemOf(error), { isUnknown: error.outcomeUnknown === true });
    }
  }

  /**
   * A page of messages, the newest first, and the moment of the oldest one of them. `others` are the ids of what is not a
   * message of a chat, such as a status. Whoever writes chooses how large each one is: when they do not fit in an answer they
   * are read in halves, so that one does not hide the others.
   */
  async function readMessages(where, page, size, signal) {
    try {
      const { messages } = (await client.chats.findMessages(instance, { where, page, offset: size }, { signal })) ?? {};
      const records = Array.isArray(messages?.records) ? messages.records : [];
      const rows = records.map(messageRow);
      return {
        total: Number(messages?.total) || 0,
        read: records.length,
        oldest: timeOf(records.at(-1)),
        rows: rows.filter(Boolean),
        others: records.filter((_, at) => !rows[at]).map((record) => String(record?.id)),
      };
    } catch (error) {
      if (!isTooLarge(error)) throw error;
      if (size === 1) return { total: 0, read: 1, oldest: 0, rows: [], others: [] };
      const newer = await readMessages(where, page * 2 - 1, size / 2, signal);
      const older = await readMessages(where, page * 2, size / 2, signal);
      return {
        total: Math.max(newer.total, older.total),
        read: newer.read + older.read,
        oldest: older.oldest || newer.oldest,
        rows: [...newer.rows, ...older.rows],
        others: [...newer.others, ...older.others],
      };
    }
  }

  /** The same with the chats: each one comes with its last message. */
  async function readChats(more, skip, take) {
    try {
      const answer = await client.chats.findChats(instance, { ...more, take, skip });
      const records = Array.isArray(answer) ? answer : [];
      const oldest = timeOf(records.at(-1)?.lastMessage);
      return { read: records.length, oldest, rows: records.map(chatRow).filter(Boolean) };
    } catch (error) {
      if (!isTooLarge(error)) throw error;
      if (take === 1) return { read: 1, oldest: 0, rows: [] };
      const half = Math.ceil(take / 2);
      const newer = await readChats(more, skip, half);
      const older = await readChats(more, skip + half, take - half);
      return {
        read: newer.read + older.read,
        oldest: older.oldest || newer.oldest,
        rows: [...newer.rows, ...older.rows],
      };
    }
  }

  /** The number of the code that is waiting. When it is linked, or there is only a QR, there is none. */
  let codeNumber;
  async function connectWith(number) {
    try {
      const options = { timeoutMs: CONNECT_TIMEOUT_MS };
      return (await client.instances.connect(instance, number ? { number } : {}, options)) ?? {};
    } catch (error) {
      throw linkProblem(error);
    }
  }

  /** The phone names a call by its id and its moment: whoever calls chooses the id, and can repeat it. */
  async function callOf(ring) {
    const calls = (await client.calls.status(instance))?.calls;
    return (Array.isArray(calls) ? calls : []).find((call) => `${call?.callId} ${call?.createdAt}` === ring);
  }

  return {
    check,

    /** @returns {Promise<'connected' | 'connecting' | 'disconnected'>} */
    connection: () =>
      ask(async () => {
        const state = (await client.instances.connectionState(instance))?.instance?.state;
        if (state === 'open') codeNumber = undefined;
        return { open: 'connected', connecting: 'connecting' }[state] ?? 'disconnected';
      }),

    account: () =>
      ask(async () => {
        const answer = await client.instances.fetchInstances({ instanceName: instance });
        const found = (Array.isArray(answer) ? answer : []).find((one) => one?.name === instance);
        const owner = addressOf(found?.ownerJid);
        // It stays there after the next connection, so it only says something while there is none.
        const reason = CLOSED_BY[found?.disconnectionReasonCode];
        const closed = reason && { reason, at: Date.parse(found.disconnectionAt) || undefined };
        return { address: owner, name: nameOf(found?.profileName), number: numberOf(owner), closed };
      }),

    /** The old chats, which come for a while after the phone is linked. */
    history: () =>
      ask(async () => {
        const { pending, progress } = (await client.instances.historyStatus(instance))?.history ?? {};
        const percent = progress >= 0 && progress <= 100 ? Math.round(progress) : undefined;
        return pending > 0 ? { isArriving: true, percent } : { isArriving: false };
      }),

    /** WhatsApp gave a warning, and YapYeti sends nothing until somebody resumes it. */
    isStopped: () => ask(async () => !!(await client.settings.getSendLimits(instance))?.sendStop),

    /** The newest messages of all the chats. */
    newest: (page = 1) => ask(() => readMessages({}, page, MESSAGES_AT_ONCE)),

    /** The ones of an address, from a moment back. `until` is in seconds, and takes in that whole second. */
    messagesOf: (address, { until, page = 1, isMine, size = MESSAGES_AT_ONCE, signal } = {}) =>
      ask(() => {
        // Without both ends, YapYeti does not look at the dates.
        const range = until && { gte: new Date(0).toISOString(), lte: new Date(until * 1_000).toISOString() };
        const where = {
          key: { remoteJid: address, ...(isMine !== undefined && { fromMe: isMine }) },
          ...(range && { messageTimestamp: range }),
        };
        return readMessages(where, page, size, signal);
      }),

    message: (id, signal) => ask(async () => (await readMessages({ id }, 1, 1, signal)).rows[0]),

    /** The chats, the one with the newest message first. */
    chats: (skip = 0, take = CHATS_AT_ONCE) => ask(() => readChats({}, skip, take)),

    chatOf: (address) => ask(async () => (await readChats({ where: { remoteJid: address } }, 0, 1)).rows[0]),

    /** The private address of a phone. WhatsApp can be asked for it, so not for every chat. */
    hiddenAddressOf: (number) => ask(async () => addressOf((await client.chats.fetchLid(instance, { number }))?.lid)),

    /** Whose call it is, by the name that the phone gives it. */
    callerOf: (ring) =>
      ask(async () => {
        const address = addressOf((await callOf(ring))?.peer);
        return address && !isGroup(address) ? address : undefined;
      }),

    /** Whether another phone of the account, such as the mobile, picked up the call. */
    isElsewhere: (ring) => ask(async () => (await callOf(ring))?.status === 'answeredElsewhere'),

    /** @param {{ address: string, ref: string, author?: { address?: string } }[]} rows */
    markRead: (rows) =>
      ask(async () => {
        const readMessages = rows.map(({ address, ref, author }) => ({
          remoteJid: address,
          id: ref,
          fromMe: false,
          ...(author?.address && { participant: author.address }),
        }));
        await client.chats.markMessageAsRead(instance, { readMessages });
      }),

    /** Never throws. Only what YapYeti did not start is tried again, by the client. @returns {Promise<{ state: 'sent' | 'notSent' | 'unknown', ref?: string, error?: string, retryAfter?: number }>} */
    async send(address, text) {
      try {
        await check();
      } catch {
        return { state: 'notSent', error: 'unreachable' };
      }
      try {
        // Without the preview YapYeti does not visit the addresses that people write.
        const data = { number: address, text, linkPreview: false };
        const answer = await client.messages.sendText(instance, data, { timeoutMs: SEND_TIMEOUT_MS });
        const ref = answer?.key?.id;
        return typeof ref === 'string' ? { state: 'sent', ref } : { state: 'unknown' };
      } catch (error) {
        return sendProblem(error);
      }
    },

    /** The bytes of the file of a message. `maxBytes` is what it says that it has: one that lies is not read whole. */
    file: ({ address, ref, isMine }, { maxBytes, asMp4, signal }) =>
      ask(async () => {
        const data = {
          message: { key: { id: ref, remoteJid: address, fromMe: isMine } },
          ...(asMp4 && { convertToMp4: true }),
        };
        let [bytes, isTooLong] = [undefined, false];
        /** Takes the file out of the answer on its way to the client. */
        const fetchFile = async (address, init) => {
          const res = await fetch(address, init);
          if (!res.ok || !res.body) return res;
          bytes = await fileIn(res.body, maxBytes).catch((error) => {
            isTooLong = error instanceof RangeError;
            throw error;
          });
          return new Response('{}', { headers: { 'content-type': 'application/json' } });
        };
        const reader = new YapYeti({ ...options, maxRetries: 0, fetch: fetchFile });
        const limits = { timeoutMs: FILE_TIMEOUT_MS, signal };
        await reader.chats.getBase64FromMediaMessage(instance, data, limits).catch((error) => {
          if (isTooLong) throw new Refusal(413, 'tooLarge');
          // Too old for WhatsApp, or never complete.
          throw statusOf(error) === 400 ? new Refusal(404, 'fileGone') : error;
        });
        if (!bytes) throw new Refusal(404, 'fileGone');
        return bytes;
      }),

    /**
     * Starts to connect, or gives what is waiting: the QR, or the code for a number, which is typed in the phone. YapYeti
     * only takes a number when it starts, so with another thing waiting it starts again. Nothing is lost: while there is a
     * QR no phone is linked.
     */
    connect: (number) =>
      ask(async () => {
        // Without anything waiting, it starts with this number, and its code is the first one.
        const isWaiting =
          number &&
          number !== codeNumber &&
          (await client.instances.connectionState(instance))?.instance?.state === 'connecting';
        let answer = await connectWith(number);
        if (isWaiting && (answer.base64 || answer.pairingCode)) {
          await client.instances.logout(instance, { timeoutMs: CONNECT_TIMEOUT_MS });
          answer = await connectWith(number);
        }
        const { base64, pairingCode, pairingCodeError, instance: found } = answer;
        codeNumber = number ?? (pairingCode ? codeNumber : undefined);
        if (found?.state === 'open') return { state: 'connected' };
        if (number && pairingCodeError) throw new Refusal(409, 'codeRefused');
        if (number) {
          const code = /^[A-Z\d]{8}$/.exec(pairingCode)?.[0];
          return code ? { state: 'code', code } : { state: 'waiting' };
        }
        const isImage = /^data:image\/png;base64,[A-Za-z\d+/=]+$/.test(base64);
        return isImage ? { state: 'qr', qr: base64 } : { state: 'waiting' };
      }),

    restart: () =>
      ask(async () => {
        codeNumber = undefined;
        await client.instances.restart(instance, { timeoutMs: CONNECT_TIMEOUT_MS }).catch((error) => {
          throw linkProblem(error);
        });
      }),

    callLimits: () => ask(async () => callLimitsOf(await client.calls.status(instance))),

    /** Only what is given. @param {{ isAnyone?: boolean, add?: string, remove?: string, atOnce?: number }} change */
    changeCallLimits: ({ isAnyone, add, remove, atOnce }) =>
      ask(async () => {
        const added = [add, isAnyone === true && ANYONE].filter(Boolean);
        const removed = [remove, isAnyone === false && ANYONE].filter(Boolean);
        const data = {
          ...(added.length && { add: added }),
          ...(removed.length && { remove: removed }),
          ...(atOnce && { maxConcurrentCalls: atOnce }),
        };
        const answer = await client.calls.limits(instance, data).catch((error) => {
          throw limitsProblem(error);
        });
        return callLimitsOf(answer);
      }),

    /** Nothing if it does not say it. */
    version: () =>
      ask(async () => {
        const version = (await client.server.info())?.version;
        return typeof version === 'string' && /^[\w.+-]{1,40}$/.test(version) ? version : undefined;
      }),
  };
}
