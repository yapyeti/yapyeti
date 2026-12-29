import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * Stand-in for Twenty, written from what its version 2.75.0 does when its code is read (twenty/v2.75.0, b116290f), and
 * with none of that code. `test/crm/twenty-rehearsal.mjs` does the same steps with this one and with a real one.
 *
 * It has the people, the notes, the links between them and the timeline of the REST API, with what can hurt whoever
 * writes there: the ids that others choose, the bin, the filters, the limit of requests, reads that arrive late, the
 * lines that outlive their note, and the roles of the keys.
 */

const FIELDS = {
  people: ['id', 'name', 'phones', 'emails', 'jobTitle'],
  notes: ['id', 'title', 'bodyV2'],
  noteTargets: ['id', 'noteId', 'targetPersonId', 'targetCompanyId', 'targetOpportunityId'],
  timelineActivities: [
    ...['id', 'properties', 'linkedRecordCachedName', 'linkedRecordId'],
    ...['targetPersonId', 'targetNoteId'],
  ],
};
const SINGULAR = {
  ...{ people: 'person', notes: 'note' },
  ...{ noteTargets: 'noteTarget', timelineActivities: 'timelineActivity' },
};
export type Type = keyof typeof FIELDS;
/** What a role lets do. */
export type Can = (method: string, type: Type) => boolean;

export type Row = { id: string; createdAt: number; deletedAt: number | null; [field: string]: any };
type Request = { method: string; path: string; query: URLSearchParams; body: any; at: number };
type Answer = { status: number; body?: object | string; headers?: Record<string, string> };
/**
 * `lost`: it is done, and the answer never arrives. `ignored`: neither. With an answer in their place, `isDone` is that
 * it was done all the same, and `lateMs` that it will be after that time.
 */
type Trouble = 'lost' | 'ignored' | (Answer & { isDone?: boolean; lateMs?: number });

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** The errors, with the texts of Twenty. The ones of a wrong field and of a wrong phone repeat what was sent. */
const failed = (status: number, error: string, message: string, code?: string): Answer => ({
  status,
  body: { statusCode: status, error, messages: [message], ...(code && { code }) },
});
const bad = (message: string) => failed(400, 'BadRequestException', message);
const REPEATED = 'A duplicate entry was detected: unique constraint';
const NOT_FOUND = failed(404, 'NotFoundException', 'Record not found');
export const ANSWERS = {
  badKey: failed(401, 'UNAUTHENTICATED', 'Token invalid.'),
  expiredKey: failed(401, 'UNAUTHENTICATED', 'Token has expired.'),
  noPermission: failed(
    403,
    'PermissionsException',
    'Entity performing the request does not have permission',
    'PERMISSION_DENIED',
  ),
  unread: failed(403, 'PermissionsException', 'Record was created but the caller cannot read it', 'PERMISSION_DENIED'),
  databaseDown: failed(400, 'WorkspaceQueryExecutorException', 'Connection terminated', 'TRANSIENT_DATABASE_ERROR'),
  usedUp: failed(402, 'USAGE_LIMIT_EXHAUSTED', 'The allowance of this workspace is used up'),
};
const tooMany = (seconds: number): Answer => ({
  ...failed(429, 'RATE_LIMIT_REACHED', 'Too many requests'),
  headers: { 'retry-after': String(seconds) },
});

const TWO_DIGIT = /^(2[07]|3[0-469]|4[013-9]|5[1-8]|6[0-6]|8[1246]|9[0-58])/;
/** Twenty keeps a number in two parts, and refuses the ones that cannot be. */
function phoneOf(written: string) {
  const digits = /^\+(\d{8,15})$/.exec(written)?.[1];
  // Mexico has ten digits since 2019, without the 1 that WhatsApp still puts.
  if (!digits || /^521\d{10}$/.test(digits)) return undefined;
  const length = /^[17]/.test(digits) ? 1 : TWO_DIGIT.test(digits) ? 2 : 3;
  return { number: digits.slice(length), callingCode: `+${digits.slice(0, length)}` };
}

/** What a person has in `phones`, the first number as the main one. */
export function phonesOf(...written: string[]) {
  const [main, ...additionalPhones] = written.map(phoneOf);
  return {
    primaryPhoneNumber: main?.number ?? '',
    primaryPhoneCallingCode: main?.callingCode ?? '',
    primaryPhoneCountryCode: '',
    additionalPhones: additionalPhones.length ? additionalPhones : null,
  };
}

/**
 * The text of a note as a person reads it. What was going to be a title, a link, a list or an image, or two lines that
 * were going to be one, is said between braces: no test of what somebody wrote can pass with it.
 */
export function shownBy(markdown: string) {
  const isBlock = /^( {4}|\t|[-+=]|\d+[.)])/;
  const marked = markdown.split('\n').map((line) => (isBlock.test(line) ? `{block}${line}` : line));
  return marked.join('\n').replace(/\\\n|\\([!-/:-@[-`{-~])|\n\n+|\n|[*_[\]<>`#~|!&@]|:\/\//g, (found, escaped) => {
    if (escaped) return escaped;
    if (found === '\\\n') return '\n';
    if (found === '\n') return '{same line}';
    return found.startsWith('\n') ? '\n\n' : `{${found}}`;
  });
}

/** What Twenty makes of the Markdown, for its editor: a document with a node for each paragraph, text and line break. */
const documentOf = (markdown: string) =>
  JSON.stringify({
    type: 'doc',
    attrs: { schemaVersion: 1 },
    content: shownBy(markdown)
      .split('\n\n')
      .map((paragraph) => ({
        type: 'paragraph',
        content: paragraph
          .split('\n')
          .flatMap((text, index) => [
            ...(index ? [{ type: 'hardBreak' }] : []),
            ...(text ? [{ type: 'text', text }] : []),
          ]),
      })),
  });

/** `or(a.b[like]:"%1%",c[eq]:"2")`, or one condition alone. */
function filterOf(filter: string | null, type: Type): (row: Row) => boolean {
  if (!filter) return () => true;
  const [, group] = /^or\((.*)\)$/.exec(filter) ?? [];
  const conditions = (group ?? filter).split(',').map((one) => {
    const [, field, comparator, value] = /^([\w.]+)\[(like|eq)\]:"([^"]*)"$/.exec(one) ?? [];
    if (!field) throw bad(`'filter' invalid for '${one}'. eg: price[gte]:10`);
    const [name, part] = field.split('.');
    // It has what the records said, and Twenty does not let anybody look for it, whatever the role is.
    if (type === 'timelineActivities' && name === 'properties') throw ANSWERS.noPermission;
    const isKnown = FIELDS[type].includes(name);
    if (!isKnown) throw bad(`Object doesn't have any "${name}" field`);
    const inside = value.replace(/^%|%$/g, '');
    return (row: Row) => {
      const found = part ? row[name]?.[part] : row[name];
      const text = typeof found === 'object' ? JSON.stringify(found) : String(found ?? '');
      return comparator === 'eq' ? text === value : text.includes(inside);
    };
  });
  return (row) => conditions.some((isRight) => isRight(row));
}

export async function startTwenty(key: string, { now = Date.now, readLagMs = 0, limits = true, perMinute = 100 } = {}) {
  const tables = {
    people: new Map<string, Row>(),
    notes: new Map<string, Row>(),
    noteTargets: new Map<string, Row>(),
    timelineActivities: new Map<string, Row>(),
  };
  let late: Array<{ at: number; run: () => void }> = [];

  /** What was going to be done later, and it is already that time. */
  function catchUp() {
    const due = late.filter(({ at }) => at <= now());
    late = late.filter(({ at }) => at > now());
    for (const { run } of due) run();
  }

  const insert = (type: Type, fields: object, createdAt = now()) => {
    const row: Row = { id: randomUUID(), createdAt, deletedAt: null, ...fields };
    tables[type].set(row.id, row);
    return row;
  };
  const alive = (type: Type) => {
    catchUp();
    return [...tables[type].values()].filter(({ deletedAt }) => deletedAt === null);
  };

  const capitalized = (type: Type) => type[0].toUpperCase() + type.slice(1);

  /** A line in the timeline of a person or of a note, about a note or about themselves. */
  const addLine = (of: { targetPersonId?: string; targetNoteId?: string }, note?: Row, diff?: object) =>
    insert('timelineActivities', {
      ...{ targetPersonId: null, targetNoteId: null, ...of },
      ...{ linkedRecordId: note?.id ?? null, linkedRecordCachedName: note?.title ?? '' },
      properties: diff ? { diff } : {},
    });

  /** Changes a note. Each line keeps how it was: its own one always, and the ones of its people if the title changes. */
  function edit(id: string, fields: { title?: string; bodyV2?: { markdown: string } }) {
    const note = tables.notes.get(id);
    const diff = Object.fromEntries(
      Object.entries(fields).map(([name, after]) => [name, { before: note[name], after }]),
    );
    Object.assign(note, fields);
    addLine({ targetNoteId: id }, undefined, diff);
    if (!fields.title) return note;
    for (const { noteId, targetPersonId } of alive('noteTargets'))
      if (noteId === id) addLine({ targetPersonId }, note, diff);
    return note;
  }

  const twenty = {
    url: '',
    host: '',
    tables,
    /** Each key, with what its role lets do. */
    roles: new Map<string, Can>([[key, () => true]]),
    /** The ones that a rule of the role hides, one by one: Twenty says that they are not there. */
    hidden: new Set<string>(),
    edit,
    requests: [] as Request[],
    trouble: undefined as ((request: Request) => Trouble | undefined) | undefined,
    /** Called when something is written, before the answer goes out. */
    onWrite: undefined as ((request: Request) => void) | undefined,
    addPerson: (firstName: string, ...phones: string[]) =>
      insert('people', { name: { firstName, lastName: '' }, phones: phonesOf(...phones) }, -Infinity),
    lines: () => [...tables.timelineActivities.values()],
    /** Somebody sends it to the bin. */
    trash: (type: Type, id: string) => void (tables[type].get(id).deletedAt = now()),
    /** Somebody deletes it for ever. */
    destroy,
    /** Somebody joins two people: the one that stays has the notes and the numbers of both, and the other is deleted. */
    merge(from: string, into: string) {
      const [lost, stays] = [from, into].map((id) => tables.people.get(id));
      const { primaryPhoneNumber: number, primaryPhoneCallingCode: callingCode, additionalPhones } = lost.phones;
      const others = [...(stays.phones.additionalPhones ?? []), { number, callingCode }, ...(additionalPhones ?? [])];
      stays.phones = { ...stays.phones, additionalPhones: others };
      for (const one of tables.noteTargets.values()) if (one.targetPersonId === from) one.targetPersonId = into;
      tables.people.delete(from);
    },
    people: () => alive('people'),
    /** The notes, each one with the people that it is linked to and its text as it is read. */
    notes: () =>
      alive('notes').map(({ id, title, bodyV2 }) => ({
        id,
        title: title as string,
        text: shownBy(bodyV2.markdown),
        people: alive('noteTargets')
          .filter(({ noteId }) => noteId === id)
          .map(({ targetPersonId }) => targetPersonId as string),
      })),
    /** How many times it was asked to create this, also when it was already there. */
    creates: (type: Type) =>
      twenty.requests.filter(({ method, path }) => method === 'POST' && path === `/rest/${type}`).length,
    stop: async () => {
      server.closeAllConnections();
      server.close();
      await once(server, 'close');
    },
  };

  function overLimit({ at }: Request) {
    const recent = twenty.requests.filter((one) => one.at > at - 60_000);
    if (!limits || recent.length <= perMinute) return undefined;
    return tooMany(Math.ceil((recent[0].at + 60_000 - at) / 1000));
  }

  /** The reads can go to a copy of the database that is a little behind. */
  const isSeen = ({ createdAt, deletedAt }: Row) => deletedAt === null && createdAt <= now() - readLagMs;

  /** Twenty does not show what a note said if the note is gone, although it keeps it. */
  const shown = (row: Row) => {
    const noteId = row.linkedRecordId ?? row.targetNoteId;
    return row.properties && !row.targetPersonId && !tables.notes.has(noteId) ? { ...row, properties: {} } : row;
  };

  function list(type: Type, query: URLSearchParams) {
    const isRight = filterOf(query.get('filter'), type);
    const all = [...tables[type].values()].filter((row) => isSeen(row) && isRight(row));
    const start = all.findIndex(({ id }) => id === query.get('starting_after')) + 1;
    const page = all.slice(start, start + Math.min(Number(query.get('limit') ?? 60), 200));
    const pageInfo = { hasNextPage: start + page.length < all.length, endCursor: page.at(-1)?.id ?? null };
    return { status: 200, body: { data: { [type]: page.map(shown) }, totalCount: all.length, pageInfo } };
  }

  /** What is wrong with what comes, if something is. */
  function problemOf(type: Type, body: any) {
    const unknown = Object.keys(body).find((name) => !FIELDS[type].includes(name));
    if (unknown) return bad(`Object ${SINGULAR[type]} doesn't have any "${unknown}" field.`);
    for (const id of [body.id, body.noteId, body.targetPersonId])
      if (id !== undefined && !UUID.test(id)) return bad(`Invalid UUID value '${id}'`);
    // The ones in the bin still have their id.
    if (tables[type].has(body.id)) return bad(`${REPEATED} ${SINGULAR[type]}.PK_1 was violated`);
    if (type === 'people' && !phoneOf(body.phones?.primaryPhoneNumber)) {
      const message = `Provided phone number is invalid ${body.phones?.primaryPhoneNumber}`;
      return failed(400, 'RecordTransformerException', message, 'INVALID_PHONE_NUMBER');
    }
    if (type !== 'noteTargets') return undefined;
    // It does not mind that the person is in the bin.
    if (!tables.notes.has(body.noteId) || !tables.people.has(body.targetPersonId))
      return bad('insert or update on table "noteTarget" violates foreign key constraint "FK_1"');
    const isSame = ({ noteId, targetPersonId }: Row) =>
      noteId === body.noteId && targetPersonId === body.targetPersonId;
    return alive('noteTargets').some(isSame) ? bad(`${REPEATED} noteTarget.IDX_UNIQUE_1 was violated`) : undefined;
  }

  function create(type: Type, body: any): Answer {
    const problem = problemOf(type, body);
    if (problem) return problem;
    const fields = { ...body };
    if (type === 'people') {
      const { primaryPhoneNumber, additionalPhones = null } = body.phones;
      fields.phones = { ...phonesOf(primaryPhoneNumber), additionalPhones };
    }
    if (body.bodyV2)
      fields.bodyV2 = { tiptap: documentOf(body.bodyV2.markdown), markdown: body.bodyV2.markdown, blocknote: null };
    const name = `create${SINGULAR[type][0].toUpperCase()}${SINGULAR[type].slice(1)}`;
    const row = insert(type, fields);
    if (type === 'people') addLine({ targetPersonId: row.id });
    if (type === 'notes') addLine({ targetNoteId: row.id });
    if (type === 'noteTargets') addLine({ targetPersonId: row.targetPersonId }, tables.notes.get(row.noteId));
    return { status: 201, body: { data: { [name]: row } } };
  }

  /** For ever. The timeline of a person goes with them, and the one of a note stays, without saying of which one it was. */
  function destroy(type: Type, id: string) {
    tables[type].delete(id);
    for (const link of [...tables.noteTargets.values()])
      if ([link.noteId, link.targetPersonId].includes(id)) tables.noteTargets.delete(link.id);
    for (const line of twenty.lines()) {
      if (line.targetPersonId === id) tables.timelineActivities.delete(line.id);
      if (line.targetNoteId === id) line.targetNoteId = null;
    }
  }

  function remove(type: Type, id: string | undefined, query: URLSearchParams): Answer {
    if (!id) {
      if (!query.get('filter')) return bad('Filters are mandatory for bulk destroy operations.');
      const gone = [...tables[type].values()]
        .filter(filterOf(query.get('filter'), type))
        .map((row) => ({ id: row.id }));
      for (const row of gone) destroy(type, row.id);
      return { status: 200, body: { data: { [`delete${capitalized(type)}`]: gone } } };
    }
    if (!tables[type].has(id) || twenty.hidden.has(id)) return NOT_FOUND;
    if (query.get('soft_delete') === 'true') twenty.trash(type, id);
    else destroy(type, id);
    return { status: 200, body: { data: { [`delete${SINGULAR[type]}`]: { id } } } };
  }

  function answerTo({ method, path, query, body }: Request, can: Can): Answer {
    const [, rest, type, id] = path.split('/') as [string, string, Type, string?];
    // Whatever is not of the API is the page of Twenty, which is there for any address.
    if (rest !== 'rest') return { status: 200, body: '<!doctype html><title>Twenty</title>' };
    if (!FIELDS[type]) return bad(`object '${type}' not found`);
    if (id && !UUID.test(id)) return bad(`'${id}' is not a valid UUID`);
    if (!can(method, type)) return ANSWERS.noPermission;
    if (method === 'POST') return create(type, body);
    if (method === 'DELETE') return remove(type, id, query);
    if (method === 'PATCH' && type === 'notes' && tables.notes.has(id))
      return { status: 200, body: { data: { updateNote: edit(id, body) } } };
    if (!id) return list(type, query);
    const row = tables[type].get(id);
    return row && isSeen(row) && !twenty.hidden.has(id)
      ? { status: 200, body: { data: { [SINGULAR[type]]: row } } }
      : NOT_FOUND;
  }

  function answer(request: Request, can: Can = () => true): Answer {
    try {
      const given = answerTo(request, can);
      if (given.status === 201) twenty.onWrite?.(request);
      return given;
    } catch (error) {
      if (error instanceof Error) throw error;
      return error as Answer;
    }
  }

  const server = http.createServer(async (req, res) => {
    let text = '';
    for await (const chunk of req) text += chunk;
    catchUp();
    const { pathname: path, searchParams: query } = new URL(req.url, 'http://twenty.test');
    const request = { method: req.method, path, query, body: JSON.parse(text || 'null'), at: now() };
    twenty.requests.push(request);

    const trouble = twenty.trouble?.(request);
    if (trouble === 'ignored') return;
    if (trouble === 'lost') return void answer(request);
    if (trouble?.isDone) answer(request);
    if (trouble?.lateMs) late.push({ at: now() + trouble.lateMs, run: () => void answer(request) });
    const can = twenty.roles.get(req.headers.authorization?.replace('Bearer ', ''));
    const given = trouble ?? (can ? overLimit(request) : ANSWERS.badKey) ?? answer(request, can);

    res.writeHead(given.status, { 'content-type': 'application/json', ...given.headers });
    res.end(typeof given.body === 'object' ? JSON.stringify(given.body) : given.body);
  });

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  twenty.host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  twenty.url = `http://${twenty.host}`;
  return twenty;
}

export type Twenty = Awaited<ReturnType<typeof startTwenty>>;
