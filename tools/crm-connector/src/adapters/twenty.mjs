import { createHash } from 'node:crypto';
import { CrmError } from '../contract.mjs';
import { compareNumber, localNumbersOf } from '../phones.mjs';
import { codeOf } from '../redact.mjs';
import { orMissing, paceOf, restClient } from '../rest.mjs';

/**
 * Twenty, in its cloud or in a server of your own, with its REST API. Each conversation and each call is a note of the
 * person. Made from reading what its version 2.75.0 does, and tried with an empty one of our own: `docs/crm.md` says with
 * what, and what is not known yet.
 *
 * A note takes two requests: one creates it and the other links it to the person. Twenty lets whoever creates something
 * choose its id, so the two ids come from the reference: to ask again after a cut never leaves a second one.
 */

const TWENTY_URL = 'https://api.twenty.com';

/** 100 requests a minute for the whole workspace, of which others also need some. */
const REQUEST_GAP_MS = 1_000;
const PAGE = 200;
/** More people than anybody has with the same number. */
const MAX_PAGES = 10;
const MINUTE = 60_000;

/** What Twenty answers with a 400 when its database fails, which can also be after writing. */
const DATABASE_FAILURES = ['TRANSIENT_DATABASE_ERROR', 'QUERY_READ_TIMEOUT'];
/** What the plan of the workspace includes was used up: 402 for what is paid, and 409 for how much can be kept. */
const USED_UP = [402, 409];

/** @returns {import('../rest.mjs').Explained} */
function explain({ code, error, messages }, status) {
  // These two it only says in its message, which is not for the log.
  const isRepeated = status === 400 && /^A duplicate entry was detected/.test(messages?.[0] ?? '');
  const isHidden = /^Record was created but/.test(messages?.[0] ?? '');
  const said = [codeOf(code), codeOf(error), isRepeated ? 'repeated' : undefined];
  if (isHidden) return { said, reason: 'key', mayBeWritten: true };
  if (DATABASE_FAILURES.includes(code)) return { said, reason: 'wait', mayBeWritten: true };
  // Of something in between, while Twenty is down. To believe it would end an erasure with everything still there.
  if (status === 404 && error !== 'NotFoundException') return { said, reason: 'wait' };
  if (USED_UP.includes(status)) return { said, reason: 'wait', waitMs: 60 * MINUTE };
  // A fault of its own is also a 400, without a code, and can come when it reads what it has just written.
  const isItsFault = status === 400 && error && !code && error !== 'BadRequestException';
  return { said, isRepeated, mayBeWritten: isItsFault || undefined, waitMs: status === 429 ? MINUTE : undefined };
}

/** Its own lines of the timeline no longer say of which note they are, and Twenty refuses to look for them by their text. */
const MAY_REMAIN =
  'A note was already gone from Twenty. If somebody had edited it, the database of Twenty can keep what it said, and the connector cannot find it';

/** It was written, and the role of the key cannot read it: no other problem of the key comes after writing. */
const isUnread = (error) => error instanceof CrmError && error.reason === 'key' && error.mayBeWritten;

/** Always the same id for the same thing, with the shape of a UUID, which is the only one that Twenty takes. */
function idOf(...parts) {
  const bytes = createHash('sha256').update(parts.join(' ')).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  return bytes.toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-');
}

const noteIdOf = (ref) => idOf('note', ref);

/** Twenty reads the text as Markdown. Here nothing is: what somebody writes cannot become a title, a link or an image. */
const escaped = (line) => line.trim().replace(/[!-/:-@[-`{-~]/g, '\\$&');

/** Each line in its own, and an empty one between two paragraphs. */
export const markdownOf = (lines) =>
  lines
    .map(escaped)
    .join('\n')
    .replace(/([^\n])\n(?=[^\n])/g, '$1\\\n');

/** The numbers of a person, the main one first. Twenty keeps the code of the country apart. */
function numbersOf({ primaryPhoneNumber, primaryPhoneCallingCode, additionalPhones } = {}) {
  const others = Array.isArray(additionalPhones) ? additionalPhones : [];
  return [{ number: primaryPhoneNumber, callingCode: primaryPhoneCallingCode }, ...others]
    .filter(({ number }) => number)
    .map(({ number, callingCode }) => `${callingCode ?? ''}${number}`);
}

/** Twenty refuses the numbers of Mexico with the 1 that WhatsApp can put after the 52, and that nobody dials now. */
const dialled = (phone) => `+${phone.replace(/^521(?=\d{10}$)/, '52')}`;

/** The workspace is written in the key, which is a JWT. It is not checked here: Twenty does. */
function workspaceOf(token) {
  try {
    const { workspaceId } = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
    return codeOf(workspaceId);
  } catch {
    return undefined;
  }
}

/** Where people open Twenty, if nobody said it. In its cloud each workspace has its own address, and the key has not. */
function appOf(url) {
  const { protocol, origin } = new URL(url);
  return protocol === 'https:' && origin !== TWENTY_URL ? origin : undefined;
}

/** @param {import('../settings.mjs').Settings} settings */
export function fromSettings(settings) {
  const token = settings.text('TWENTY_API_KEY');
  const appUrl = settings.optional('TWENTY_APP_URL');
  if (appUrl && !/^https?:\/\/[^/]/.test(appUrl)) throw new Error('TWENTY_APP_URL must start with https://');
  const { allowedHosts } = settings;
  const options = { token, appUrl, url: settings.address('TWENTY_URL', TWENTY_URL), allowedHosts };
  return { secrets: [token], create: (parts) => twenty({ ...options, ...parts }) };
}

/**
 * @param {{ token: string, url?: string, appUrl?: string, allowedHosts?: string[], timeoutMs?: number,
 *   now?: () => number, sleep?: (ms: number) => Promise<unknown> }} options `appUrl`: where people open Twenty.
 * @returns {import('../contract.mjs').Adapter}
 */
export function twenty({
  token,
  url = TWENTY_URL,
  appUrl = appOf(url),
  allowedHosts,
  timeoutMs,
  now = Date.now,
  sleep,
}) {
  const call = restClient({
    name: 'Twenty',
    url,
    headers: { authorization: `Bearer ${token}` },
    turn: paceOf(REQUEST_GAP_MS, { now, sleep }),
    explain,
    allowedHosts,
    timeoutMs,
  });

  /** Without it, each try would create the same person again, because the one before is not found. */
  let canReadPeople = true;

  /** An old Twenty links a note in another way. Nothing is created in it: each note would be left without a person. */
  let canLink = false;

  /** The last person that was found or created: they are there, and there is no need to ask. */
  let seen = { id: '', at: 0 };

  function saw(id) {
    seen = { id, at: now() };
    return id;
  }

  const recordOf = (type, id) => `/rest/${type}/${encodeURIComponent(id)}`;

  /** The people whose number has these digits, in the main one or in the others. */
  async function search(digits) {
    const like = `[like]:"%${digits}%"`;
    const filter = `or(phones.primaryPhoneNumber${like},phones.additionalPhones${like})`;
    const people = [];
    let after;
    for (let pages = 0; pages < MAX_PAGES; pages++) {
      const query = { filter, limit: String(PAGE), depth: '0', ...(after && { starting_after: after }) };
      const { data, pageInfo } = await call('GET', `/rest/people?${new URLSearchParams(query)}`);
      // To take it for nobody would create a person who is already there.
      if (!Array.isArray(data?.people)) throw new CrmError('wait', 'Twenty did not say which people there are');
      people.push(...data.people);
      after = pageInfo?.hasNextPage && pageInfo.endCursor;
      if (!after) return people;
    }
    throw new CrmError('refused', 'Twenty does not end the list of the people with a number');
  }

  async function createPerson({ phone, name }) {
    const cannotRead = 'The role of this key cannot read the people that it creates. Change it, and start again';
    if (!canReadPeople) throw new CrmError('key', cannotRead);
    const body = {
      name: { firstName: name ?? `WhatsApp +${phone}`, lastName: '' },
      phones: { primaryPhoneNumber: dialled(phone) },
    };
    const { data } = await call('POST', '/rest/people?depth=0', { body, writes: true }).catch((error) => {
      if (!isUnread(error)) throw error;
      canReadPeople = false;
      throw new CrmError('key', cannotRead, { mayBeWritten: true });
    });
    const id = data?.createPerson?.id;
    if (id) return String(id);
    throw new CrmError('wait', 'Twenty did not say what it created', { mayBeWritten: true });
  }

  const candidateOf = ({ id, name }) => ({
    id,
    name: [name?.firstName, name?.lastName].filter(Boolean).join(' ') || undefined,
  });

  async function findOrCreateContact(person, { except = [] } = {}) {
    await needLinks();

    const found = new Map();
    for (const digits of localNumbersOf(person.phone))
      for (const one of await search(digits)) found.set(String(one.id), { ...one, id: String(one.id) });

    const matches = [...found.values()]
      .filter(({ id }) => !except.includes(id))
      .map((one) => {
        const how = numbersOf(one.phones).map((written) => compareNumber(written, person.phone, person.homeCode));
        return { one, how: how.includes('exact') ? 'exact' : how.includes('possible') ? 'possible' : 'no' };
      });
    const exact = matches.filter(({ how }) => how === 'exact');
    if (exact.length === 1) return { contact: { id: saw(exact[0].one.id), created: false } };

    const possible = matches.filter(({ how }) => how !== 'no');
    if (possible.length) return { candidates: possible.map(({ one }) => candidateOf(one)) };
    return { contact: { id: saw(await createPerson(person)), created: true } };
  }

  const isThere = async (personId) => Boolean(await orMissing(call('GET', `${recordOf('people', personId)}?depth=0`)));

  const gone = (details) => new CrmError('gone', 'The person is no longer in Twenty', details);

  /** Creates it with the id that it brings. That it is already there is what an earlier try left. */
  const create = (type, body) =>
    call('POST', `/rest/${type}?depth=0`, { body, writes: true }).catch((error) => {
      const isWritten = (error instanceof CrmError && error.isRepeated) || isUnread(error);
      if (!isWritten) throw error;
    });

  /** One of the links between notes and people that have this in this field, if there is any. */
  const askLinks = (field, id) => {
    const filter = `${field}[eq]:"${id}"`;
    return call('GET', `/rest/noteTargets?${new URLSearchParams({ filter, limit: '1', depth: '0' })}`);
  };

  /** The ones of nobody. The filter is of the field that links a note to a person. */
  const tryLinks = () => askLinks('targetPersonId', idOf('nobody'));

  async function needLinks() {
    if (!canLink) await tryLinks();
    canLink = true;
  }

  /** The note is already in Twenty, so whatever happens here is said as something that may be written. */
  async function link(noteId, personId) {
    // Also with the person: if they are gone, the note has to be linked to the next one.
    const body = { id: idOf('link', noteId, personId), noteId, targetPersonId: personId };
    try {
      await create('noteTargets', body);
    } catch (error) {
      if (!(error instanceof CrmError)) throw error;
      const isGone = error.reason === 'refused' && !(await isThere(personId).catch(() => true));
      if (isGone) throw gone({ mayBeWritten: true });
      const { status, retryAfterMs } = error;
      throw new CrmError(error.reason, error.message, { status, retryAfterMs, mayBeWritten: true });
    }
  }

  async function log({ id: personId }, { ref, title, lines }) {
    // Also here: nobody is looked for when somebody already said which person it is.
    await needLinks();

    // Twenty links a note to somebody who is in its bin without a word, and nobody would see it.
    const isSeen = seen.id === personId && Math.abs(now() - seen.at) < MINUTE;
    if (!isSeen && !(await isThere(personId))) throw gone();

    const id = noteIdOf(ref);
    await create('notes', { id, title, bodyV2: { markdown: markdownOf(lines) } });
    await link(id, personId);
    return { id };
  }

  /** What is to be removed goes first: as a problem of the key, nothing would be written until the role changes. */
  const asRefused = (what) => (error) => {
    if (error instanceof CrmError && error.status === 403)
      throw new CrmError('refused', `${error.message}: the role of this key cannot ${what}`, { status: 403 });
    throw error;
  };

  /**
   * @param {'destroy' | 'delete'} how For ever, or to its bin.
   * @returns {Promise<any>} Nothing if Twenty says that it is not there.
   */
  const remove = (how, type, id) =>
    orMissing(call('DELETE', `${recordOf(type, id)}${how === 'delete' ? '?soft_delete=true' : ''}`)).catch(
      asRefused(`${how} ${type}`),
    );

  /**
   * The timeline has a line each time that a note is created, linked or edited, and does not lose it with the note. The one
   * of an edition keeps the text that there was before and after.
   */
  async function removeLines(filter) {
    const { data } = await call('DELETE', `/rest/timelineActivities?${new URLSearchParams({ filter })}`).catch(
      asRefused('destroy notes with their timeline (timelineActivities), and what it keeps is still in Twenty'),
    );
    if (!Array.isArray(data?.deleteTimelineActivities))
      throw new CrmError('refused', 'Twenty did not say what it deleted of the timeline of a note');
  }

  /** The notes that an earlier try destroyed: if it was cut later, the next one does not find them. */
  const erasing = new Set();

  /** Twenty says the same of a note that is not there and of one that the key cannot see. The second one has its links. */
  async function needGone(noteId) {
    const { data } = await askLinks('noteId', noteId).catch(asRefused('read the links of the notes'));
    if (!Array.isArray(data?.noteTargets)) throw new CrmError('wait', 'Twenty did not say which links a note has');
    if (data.noteTargets.length)
      throw new CrmError('refused', 'A note is still in Twenty, and the role of this key cannot see it to destroy it');
  }

  return {
    name: 'twenty',
    account: new URL(url).host,
    accountId: async () => workspaceOf(token),
    findOrCreateContact,
    logConversation: log,
    logCall: log,

    async recordUrl({ id }) {
      if (!appUrl || !(await isThere(id))) return undefined;
      return `${appUrl.replace(/\/+$/, '')}/object/person/${encodeURIComponent(id)}`;
    },

    removesByRef: true,

    async removeEntry(_contact, { ref }) {
      const noteId = noteIdOf(ref);
      // Before the note: once it is gone, Twenty does not say which of its own lines were of it.
      await removeLines(`targetNoteId[eq]:"${noteId}"`);
      if (await remove('destroy', 'notes', noteId)) erasing.add(noteId);
      else await needGone(noteId);
      // The ones of the people keep its id. After the note, for the ones that Twenty was still writing.
      await removeLines(`linkedRecordId[eq]:"${noteId}"`);
      return erasing.delete(noteId) ? {} : { mayRemain: MAY_REMAIN };
    },

    keepsRemovedContacts: true,

    // Somebody can have joined them with another person, and Twenty does not say it: from the bin they can come back.
    async removeContact({ id }) {
      await remove('delete', 'people', id);
    },

    async check() {
      const reads = {
        people: () => call('GET', '/rest/people?limit=1&depth=0'),
        notes: () => call('GET', '/rest/notes?limit=1&depth=0'),
        'links between notes and people': tryLinks,
      };
      const results = [];
      for (const [what, read] of Object.entries(reads)) {
        const problem = await read().then(
          () => undefined,
          (error) => error.message,
        );
        results.push({ what: `read the ${what}`, problem });
      }
      return results;
    },
  };
}
