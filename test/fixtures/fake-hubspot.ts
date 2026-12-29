import { once } from 'node:events';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * Stand-in for HubSpot, made from its documentation of the version 2026-09: search, contacts, communications, calls,
 * associations, usage guidelines and error handling. Not verified against the real service.
 *
 * The errors are the examples of those pages, word for word. What the pages do not show has no body here.
 */

const API = '/crm/objects/2026-09';
const CONTACT_PROPERTIES = ['firstname', 'lastname', 'email', 'phone', 'mobilephone'];
const CALL_STATUS = ['BUSY', 'CANCELED', 'COMPLETED', 'FAILED', 'NO_ANSWER'];
/** The types of association with a contact, and what each kind of record takes. */
const RECORDS = {
  communications: {
    association: 81,
    body: 'hs_communication_body',
    properties: [
      'hs_communication_channel_type',
      'hs_communication_logged_from',
      'hs_communication_body',
      'hs_timestamp',
    ],
    isRight: (properties: any) =>
      properties.hs_communication_channel_type === 'WHATS_APP' && properties.hs_communication_logged_from === 'CRM',
  },
  calls: {
    association: 194,
    body: 'hs_call_body',
    properties: [
      ...['hs_timestamp', 'hs_call_title', 'hs_call_body', 'hs_call_duration', 'hs_call_direction', 'hs_call_status'],
      ...['hs_call_from_number', 'hs_call_to_number'],
    ],
    isRight: (properties: any) =>
      CALL_STATUS.includes(properties.hs_call_status) &&
      ['INBOUND', 'OUTBOUND'].includes(properties.hs_call_direction) &&
      /^\d*$/.test(properties.hs_call_duration ?? '') &&
      [properties.hs_call_from_number, properties.hs_call_to_number].every((one) => /^\+\d+$/.test(one ?? '+1')),
  },
} as const;
type RecordType = keyof typeof RECORDS;

export type Contact = { id: string; createdAt: number; properties: Record<string, string> };
export type Logged = { id: string; contactId: string; properties: Record<string, string> };
type Request = { method: string; path: string; body: any; at: number };
/** `lost`: it is done, and the answer never arrives. `ignored`: neither. */
type Trouble = 'lost' | 'ignored' | { status: number; body?: object | string; headers?: Record<string, string> };

/** `using-object-apis`: a property that does not exist. Its message repeats what was sent. */
const badProperty = (name: string, sent: unknown) => {
  const message = `Property "${name}" does not exist`;
  const details = { isValid: false, message, error: 'PROPERTY_DOESNT_EXIST', name, sent };
  return {
    status: 400,
    body: {
      status: 'error',
      message: `Property values were not valid: [${JSON.stringify(details)}]`,
      correlationId: '8a3f6c3a-8296-4002-b0a6-2a06fecf7c0c',
      errors: [{ message, code: 'PROPERTY_DOESNT_EXIST', context: { propertyName: [name] } }],
      category: 'VALIDATION_ERROR',
    },
  };
};

export const DOCUMENTED = {
  /** `error-handling`. */
  notValid: {
    status: 400,
    body: {
      status: 'error',
      message: 'This will be a human readable message with details about the error.',
      errors: [
        {
          message: 'discount was not a valid number',
          code: 'INVALID_INTEGER',
          context: { propertyName: ['discount'] },
        },
      ],
      category: 'VALIDATION_ERROR',
      correlationId: 'a43683b0-5717-4ceb-80b4-104d02915d8c',
    },
  },
  /** `using-object-apis`. */
  noPermission: {
    status: 403,
    body: {
      status: 'error',
      message:
        "This app hasn't been granted all required scopes to make this call. Read more about required scopes here: https://developers.hubspot.com/scopes.",
      correlationId: 'dc49c0a8-9952-4937-aad4-e322b1e5cee0',
      errors: [
        {
          message: 'One or more of the following scopes are required.',
          context: {
            requiredGranularScopes: [
              'crm.schemas.deals.read',
              'crm.objects.deals.sensitive.read.v2',
              'crm.objects.deals.read',
              'crm.objects.deals.highly_sensitive.read.v2',
            ],
          },
        },
      ],
      links: { scopes: 'https://developers.hubspot.com/scopes' },
      category: 'MISSING_SCOPES',
    },
  },
  /** `usage-guidelines`. */
  dailyLimit: {
    status: 429,
    body: {
      status: 'error',
      message: 'You have reached your daily limit.',
      errorType: 'RATE_LIMIT',
      correlationId: 'c033cdaa-2c40-4a64-ae48-b4cec88dad24',
      policyName: 'DAILY',
      requestId: '3d3e35b7-0dae-4b9f-a6e3-9c230cbcf8dd',
    },
  },
};
/** The same page names this other limit, and shows no answer of it. */
const secondsLimit = { status: 429, body: { ...DOCUMENTED.dailyLimit.body, policyName: 'TEN_SECONDLY_ROLLING' } };
/** The pages say that a key that is not valid gets a 401, and nothing of what comes in it. */
export const BAD_KEY = { status: 401, body: undefined };
/** No page says what a record that is not there gets. This is what any API with HTTP does. */
const NOT_THERE = { status: 404, body: undefined };

/** HubSpot looks for a phone by its area code and local number, whatever the way in which it is written. */
const TWO_DIGIT = /^(2[07]|3[0-469]|4[013-9]|5[1-8]|6[0-6]|8[1246]|9[0-58])/;
const localOf = (written = '') => {
  const digits = written.replace(/\D/g, '');
  if (!written.trim().startsWith('+')) return digits.replace(/^0/, '');
  if (/^[17]/.test(digits)) return digits.slice(1);
  return digits.slice(TWO_DIGIT.test(digits) ? 2 : 3);
};

export async function startHubSpot(key: string, { now = Date.now, searchLagMs = 0, limits = true } = {}) {
  let lastId = 1000;
  const newId = () => String((lastId += 7));

  const hubspot = {
    portalId: 123456,
    url: '',
    host: '',
    contacts: new Map<string, Contact>(),
    joined: new Map<string, string>(),
    logged: { communications: [] as Logged[], calls: [] as Logged[] },
    requests: [] as Request[],
    /** What goes wrong with a request, or nothing. */
    trouble: undefined as ((request: Request) => Trouble | undefined) | undefined,
    /** Called when something is written, before the answer goes out. */
    onWrite: undefined as ((request: Request) => void) | undefined,
    addContact(properties: Record<string, string>) {
      const contact = { id: newId(), createdAt: -Infinity, properties };
      hubspot.contacts.set(contact.id, contact);
      return contact;
    },
    /**
     * Somebody joins two contacts: the one that stays has what was in both, and to read the id of the other gives it.
     * No page says what to delete that id does: here it does the worst, which is to delete the one that stays.
     */
    merge(from: string, into: string) {
      hubspot.contacts.delete(from);
      hubspot.joined.set(from, into);
      for (const one of [...hubspot.logged.communications, ...hubspot.logged.calls])
        if (one.contactId === from) one.contactId = into;
    },
    /** How many times it was asked to create this: what is asked twice and written once also counts as two. */
    creates: (type: 'contacts' | RecordType) =>
      hubspot.requests.filter(({ method, path }) => method === 'POST' && path === `${API}/${type}`).length,
    stop: async () => {
      server.closeAllConnections();
      server.close();
      await once(server, 'close');
    },
  };

  function overLimit({ path, at }: Request) {
    if (!limits) return undefined;
    const isSearch = (one: Request) => one.path.endsWith('/search');
    const recent = (ms: number, which: (one: Request) => boolean) =>
      hubspot.requests.filter((one) => one.at > at - ms && which(one)).length;
    const isOver = (isSearch({ path } as Request) && recent(1000, isSearch) > 5) || recent(10_000, () => true) > 100;
    return isOver ? secondsLimit : undefined;
  }

  function search({ query, properties = [], limit = 10 }: any) {
    const seen = [...hubspot.contacts.values()].filter(({ createdAt }) => createdAt <= now() - searchLagMs);
    const has = ({ properties: { phone, mobilephone } }: Contact) =>
      [phone, mobilephone].some((written) => written && localOf(written) === query);
    const results = seen.filter(has).map(({ id, properties: all }) => ({
      id,
      properties: Object.fromEntries(properties.map((name: string) => [name, all[name] ?? null])),
    }));
    return { status: 200, body: { total: results.length, results: results.slice(0, limit) } };
  }

  function createContact({ properties = {} }: any) {
    const unknown = Object.keys(properties).find((name) => !CONTACT_PROPERTIES.includes(name));
    if (unknown) return badProperty(unknown, properties);
    if (!['email', 'firstname', 'lastname'].some((name) => properties[name])) return DOCUMENTED.notValid;
    const contact = { id: newId(), createdAt: now(), properties };
    hubspot.contacts.set(contact.id, contact);
    return { status: 201, body: contact };
  }

  function createRecord(type: RecordType, { properties = {}, associations = [] }: any) {
    const { association, body, properties: allowed, isRight } = RECORDS[type];
    const unknown = Object.keys(properties).find((name) => !(allowed as readonly string[]).includes(name));
    if (unknown) return badProperty(unknown, properties);
    if (!/^\d+$/.test(properties.hs_timestamp ?? '') || !isRight(properties)) return DOCUMENTED.notValid;
    if ((properties[body] ?? '').length > 65_536) return DOCUMENTED.notValid;
    const [{ to, types: [kind] } = { to: {}, types: [] }] = associations;
    if (kind?.associationCategory !== 'HUBSPOT_DEFINED' || kind?.associationTypeId !== association)
      return DOCUMENTED.notValid;
    if (!hubspot.contacts.has(to.id)) return NOT_THERE;
    const record = { id: newId(), contactId: to.id, properties };
    hubspot.logged[type].push(record);
    return { status: 201, body: { id: record.id, properties } };
  }

  function associated(type: RecordType, contactId: string, query: URLSearchParams) {
    if (!hubspot.contacts.has(contactId)) return NOT_THERE;
    const own = hubspot.logged[type].filter((one) => one.contactId === contactId);
    const [start, limit] = [Number(query.get('after') ?? 0), Number(query.get('limit') ?? 500)];
    const next = start + limit < own.length ? { paging: { next: { after: String(start + limit) } } } : {};
    const results = own.slice(start, start + limit).map(({ id }) => ({ toObjectId: Number(id), associationTypes: [] }));
    return { status: 200, body: { results, ...next } };
  }

  function batchRead(type: RecordType, { inputs, properties }: any) {
    if (inputs.length > 100) return DOCUMENTED.notValid;
    const ids = inputs.map(({ id }: { id: string }) => id);
    const results = hubspot.logged[type]
      .filter(({ id }) => ids.includes(id))
      .map((one) => ({
        id: one.id,
        properties: Object.fromEntries(properties.map((p: string) => [p, one.properties[p]])),
      }));
    return { status: 200, body: { status: 'COMPLETE', results } };
  }

  function list(type: 'contacts' | RecordType, query: URLSearchParams) {
    const all = type === 'contacts' ? [...hubspot.contacts.values()] : hubspot.logged[type];
    const results = all.slice(0, Number(query.get('limit') ?? 10)).map(({ id, properties }) => ({ id, properties }));
    return { status: 200, body: { results } };
  }

  function remove(type: 'contacts' | RecordType, id: string) {
    if (type === 'contacts') hubspot.contacts.delete(hubspot.joined.get(id) ?? id);
    else hubspot.logged[type] = hubspot.logged[type].filter((one) => one.id !== id);
    return { status: 204, body: undefined };
  }

  function answerTo({ method, path, body }: Request, query: URLSearchParams): { status: number; body: any } {
    const [type, id, action, other] = path.slice(API.length + 1).split('/');
    const route = `${method} ${type}`;
    if (path === '/account-info/2026-09/details')
      return { status: 200, body: { portalId: hubspot.portalId, uiDomain: 'app.hubspot.com' } };
    if (path === `${API}/contacts/search`) return search(body);
    if (route === 'POST contacts' && !id) return createContact(body);
    if (method === 'GET' && !id && (type === 'contacts' || type in RECORDS)) return list(type as RecordType, query);
    if (route === 'GET contacts' && action === 'associations') return associated(other as RecordType, id, query);
    if (route === 'GET contacts') {
      const contact = hubspot.contacts.get(hubspot.joined.get(id) ?? id);
      return contact ? { status: 200, body: contact } : NOT_THERE;
    }
    if (method === 'DELETE' && id) return remove(type as RecordType, id);
    if (method === 'POST' && id === 'batch') return batchRead(type as RecordType, body);
    if (method === 'POST' && type in RECORDS && !id) return createRecord(type as RecordType, body);
    return NOT_THERE;
  }

  const server = http.createServer(async (req, res) => {
    let text = '';
    for await (const chunk of req) text += chunk;
    const { pathname, searchParams } = new URL(req.url, 'http://hubspot.test');
    const request = { method: req.method, path: pathname, body: JSON.parse(text || 'null'), at: now() };
    hubspot.requests.push(request);

    const trouble = hubspot.trouble?.(request);
    if (trouble === 'ignored') return;
    const isKnown = req.headers.authorization === `Bearer ${key}`;
    const own = typeof trouble === 'object' ? trouble : undefined;
    const answer = own ?? (isKnown ? overLimit(request) : BAD_KEY) ?? answerTo(request, searchParams);
    if (answer.status === 201) hubspot.onWrite?.(request);
    if (trouble === 'lost') return;

    res.writeHead(answer.status, { 'content-type': 'application/json', ...own?.headers });
    res.end(typeof answer.body === 'object' ? JSON.stringify(answer.body) : answer.body);
  });

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  hubspot.host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  hubspot.url = `http://${hubspot.host}`;
  return hubspot;
}

export type HubSpot = Awaited<ReturnType<typeof startHubSpot>>;
