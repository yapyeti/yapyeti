import { CrmError } from '../contract.mjs';
import { compareNumber, localNumbersOf } from '../phones.mjs';
import { codeOf } from '../redact.mjs';
import { orMissing, paceOf, restClient } from '../rest.mjs';

/**
 * HubSpot, with its API of objects. The key is the one of a service key or a private app that can read and write
 * contacts, and nothing else. Made from its documentation, and **not tried with a real account**: `docs/crm.md` has the
 * pages, the date and what they do not say.
 */

const HUBSPOT_URL = 'https://api.hubapi.com';
const API = '/crm/objects/2026-09';

/** 100 requests in 10 seconds in the smallest account, and 5 searches a second: others also use them. */
const REQUEST_GAP_MS = 125;
const SEARCH_GAP_MS = 300;
/** The most that HubSpot takes in a text. */
const MAX_BODY = 65_536;
const PAGE = 500;
/** More than anybody has in a contact. */
const MAX_PAGES = 200;
const BATCH = 100;

const KINDS = {
  conversation: { type: 'communications', body: 'hs_communication_body', association: 81 },
  call: { type: 'calls', body: 'hs_call_body', association: 194 },
};

const CALL_STATUS = {
  answered: 'COMPLETED',
  elsewhere: 'COMPLETED',
  missed: 'NO_ANSWER',
  rejected: 'BUSY',
  failed: 'FAILED',
  unknown: 'NO_ANSWER',
};

const ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escaped = (text) => text.replace(/[&<>"']/g, (char) => ENTITIES[char]);

/** HubSpot shows the text as HTML. What does not fit is taken from the middle: the reference at the end has to stay. */
export function bodyOf(lines) {
  const html = lines.map(escaped);
  const cut = '[There is more in WhatsApp]';
  let size = html.join('<br>').length;
  if (size <= MAX_BODY) return html.join('<br>');

  const last = html.pop();
  size += cut.length + 8;
  while (size > MAX_BODY && html.length) size -= (html.pop()?.length ?? 0) + 4;
  return [...html, cut, last].join('<br>');
}

/** Whether a text that HubSpot gives back is of this entry: it can have tidied the HTML, but not the end. */
const endsWith = (body, ref) =>
  String(body ?? '')
    .replace(/<[^>]*>|&nbsp;/g, ' ')
    .trimEnd()
    .endsWith(ref);

const newestFirst = (ids) => ids.sort((a, b) => b.length - a.length || (a < b ? 1 : -1));

/** @returns {import('../rest.mjs').Explained} */
function explain({ category, errorType, policyName, errors, correlationId }, status) {
  // The code of each error, or the permissions that would have been enough.
  const codes = (Array.isArray(errors) ? errors : [])
    .flatMap((error) => [error?.code, error?.context?.requiredGranularScopes].flat())
    .slice(0, 5)
    .map(codeOf);
  const id = codeOf(correlationId);
  const said = [codeOf(category) ?? codeOf(errorType), codeOf(policyName), ...codes, id && `correlation id ${id}`];
  // The daily limit ends at midnight in the account, which is not known here.
  if (policyName === 'DAILY') return { said, waitMs: 60 * 60_000 };
  return { said, waitMs: { 423: 2_000, 429: 10_000 }[status] };
}

/** @param {import('../settings.mjs').Settings} settings */
export function fromSettings(settings) {
  const token = settings.text('HUBSPOT_ACCESS_TOKEN');
  const options = { token, url: settings.address('HUBSPOT_URL', HUBSPOT_URL), allowedHosts: settings.allowedHosts };
  return { secrets: [token], create: (parts) => hubspot({ ...options, ...parts }) };
}

/**
 * @param {{ token: string, url?: string, allowedHosts?: string[], timeoutMs?: number, now?: () => number,
 *   sleep?: (ms: number) => Promise<unknown> }} options
 * @returns {import('../contract.mjs').Adapter}
 */
export function hubspot({ token, url = HUBSPOT_URL, allowedHosts, timeoutMs, now, sleep }) {
  const call = restClient({
    name: 'HubSpot',
    url,
    headers: { authorization: `Bearer ${token}` },
    turn: paceOf(REQUEST_GAP_MS, { now, sleep }),
    explain,
    allowedHosts,
    timeoutMs,
  });
  const searchTurn = paceOf(SEARCH_GAP_MS, { now, sleep });

  async function create(type, body) {
    const { id } = await call('POST', `${API}/${type}`, { body, writes: true });
    if (id) return String(id);
    throw new CrmError('wait', 'HubSpot did not say what it created', { mayBeWritten: true });
  }

  /** The contacts whose number looks like this one. HubSpot compares it without the country code. */
  async function search(phone) {
    const found = new Map();
    // Also whole, for the ones that somebody wrote with the country and without the +.
    for (const query of [...localNumbersOf(phone), phone]) {
      const body = { query, limit: BATCH, properties: ['firstname', 'lastname', 'phone', 'mobilephone'] };
      await searchTurn();
      const { results } = await call('POST', `${API}/contacts/search`, { body });
      // To take it for nobody would create a contact that is already there.
      if (!Array.isArray(results)) throw new CrmError('wait', 'HubSpot did not say which contacts there are');
      for (const { id, properties = {} } of results) found.set(String(id), properties);
    }
    return [...found].map(([id, properties]) => ({ id, properties }));
  }

  const candidateOf = ({ id, properties: { firstname, lastname } }) => ({
    id,
    name: [firstname, lastname].filter(Boolean).join(' ') || undefined,
  });

  async function findOrCreateContact(person, { except = [] } = {}) {
    const matches = (await search(person.phone))
      .filter(({ id }) => !except.includes(id))
      .map((contact) => {
        const { phone, mobilephone } = contact.properties;
        const how = [phone, mobilephone].map((written) => compareNumber(written, person.phone, person.homeCode));
        return { contact, how: how.includes('exact') ? 'exact' : how.includes('possible') ? 'possible' : 'no' };
      });
    const exact = matches.filter(({ how }) => how === 'exact');
    if (exact.length === 1) return { contact: { id: exact[0].contact.id, created: false } };

    const possible = matches.filter(({ how }) => how !== 'no');
    if (possible.length) return { candidates: possible.map(({ contact }) => candidateOf(contact)) };

    const phone = `+${person.phone}`;
    const properties = { firstname: person.name ?? `WhatsApp ${phone}`, phone };
    return { contact: { id: await create('contacts', { properties }), created: true } };
  }

  async function associatedIds(contactId, type) {
    const ids = [];
    let after;
    for (let pages = 0; pages < MAX_PAGES; pages++) {
      const query = new URLSearchParams({ limit: String(PAGE), ...(after && { after }) });
      const page = await call('GET', `${API}/contacts/${encodeURIComponent(contactId)}/associations/${type}?${query}`);
      ids.push(...(page.results ?? []).map((one) => String(one.toObjectId ?? one.id)));
      after = page.paging?.next?.after;
      if (!after) return newestFirst([...new Set(ids)]);
    }
    throw new CrmError('refused', 'HubSpot does not end the list of what a contact has');
  }

  /**
   * The entry with this reference, if it is in the contact. By the contact, and not with the search of HubSpot: that
   * one takes a while to find what is new, and to have a property for the reference needs a key that can change the
   * account.
   */
  async function findLogged(contactId, { kind, ref }) {
    const { type, body } = KINDS[kind];
    const ids = await associatedIds(contactId, type);
    for (let start = 0; start < ids.length; start += BATCH) {
      const inputs = ids.slice(start, start + BATCH).map((id) => ({ id }));
      const { results = [] } = await call('POST', `${API}/${type}/batch/read`, {
        body: { properties: [body], inputs },
      });
      const own = results.find(({ properties }) => endsWith(properties?.[body], ref));
      if (own) return String(own.id);
    }
    return undefined;
  }

  /** Somebody can have deleted the contact, or joined it with another one: then its id gives the one that stays. */
  async function isGone(contactId) {
    const contact = await orMissing(call('GET', `${API}/contacts/${encodeURIComponent(contactId)}`));
    return !contact || (contact.id !== undefined && String(contact.id) !== contactId);
  }

  const gone = () => new CrmError('gone', 'The contact is no longer in HubSpot');

  async function log(kind, contact, { ref, lines }, properties, mayExist) {
    const { type, body, association } = KINDS[kind];
    if (mayExist) {
      const id = await orMissing(findLogged(contact.id, { kind, ref }));
      if (id) return { id };
    }

    const types = [{ associationCategory: 'HUBSPOT_DEFINED', associationTypeId: association }];
    try {
      const id = await create(type, {
        properties: { ...properties, [body]: bodyOf(lines) },
        associations: [{ to: { id: contact.id }, types }],
      });
      return { id };
    } catch (error) {
      if (error instanceof CrmError && error.reason === 'refused' && (await isGone(contact.id))) throw gone();
      throw error;
    }
  }

  const account = () => call('GET', '/account-info/2026-09/details');

  return {
    name: 'hubspot',
    account: new URL(url).host,

    async accountId() {
      try {
        const { portalId } = await account();
        return portalId === undefined ? undefined : String(portalId);
      } catch (error) {
        // Its documentation does not say whether every key can ask for it.
        if (error instanceof CrmError && [403, 404].includes(error.status ?? 0)) return undefined;
        throw error;
      }
    },

    findOrCreateContact,

    logConversation: (contact, conversation, { mayExist = false } = {}) =>
      log(
        'conversation',
        contact,
        conversation,
        {
          hs_communication_channel_type: 'WHATS_APP',
          hs_communication_logged_from: 'CRM',
          hs_timestamp: String(conversation.startedAt),
        },
        mayExist,
      ),

    logCall(contact, call, { mayExist = false } = {}) {
      const { phone } = contact.person;
      const [theirs, ours] = [phone && `+${phone}`, call.ownNumber && `+${call.ownNumber}`];
      const [from, to] = call.direction === 'incoming' ? [theirs, ours] : [ours, theirs];
      const properties = {
        hs_timestamp: String(call.startedAt),
        hs_call_title: call.title,
        hs_call_direction: call.direction === 'incoming' ? 'INBOUND' : 'OUTBOUND',
        hs_call_status: CALL_STATUS[call.outcome],
        ...(call.durationMs !== undefined && { hs_call_duration: String(call.durationMs) }),
        ...(from && { hs_call_from_number: from }),
        ...(to && { hs_call_to_number: to }),
      };
      return log('call', contact, call, properties, mayExist);
    },

    async recordUrl({ id }) {
      const contact = await orMissing(call('GET', `${API}/contacts/${encodeURIComponent(id)}`));
      if (!contact) return undefined;
      if (typeof contact.url === 'string' && contact.url.startsWith('https://')) return contact.url;
      const { portalId, uiDomain = 'app.hubspot.com' } = await account();
      return `https://${uiDomain}/contacts/${portalId}/record/0-1/${contact.id ?? id}`;
    },

    async removeEntry(contact, { kind, ref, id }) {
      const written = id ?? (await orMissing(findLogged(contact.id, { kind, ref })));
      if (written) await orMissing(call('DELETE', `${API}/${KINDS[kind].type}/${encodeURIComponent(written)}`));
    },

    async removeContact({ id }) {
      // The one that stays is not only of the connector.
      if (await isGone(id)) return;
      await orMissing(call('DELETE', `${API}/contacts/${encodeURIComponent(id)}`));
    },

    async check() {
      const reads = { contacts: 'contacts', communications: 'logged messages', calls: 'logged calls' };
      const results = [];
      for (const [type, what] of Object.entries(reads)) {
        const problem = await call('GET', `${API}/${type}?limit=1`).then(
          () => undefined,
          (error) => error.message,
        );
        results.push({ what: `read the ${what}`, problem });
      }
      return results;
    },
  };
}
