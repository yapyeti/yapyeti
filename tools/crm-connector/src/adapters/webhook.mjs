import { createHmac } from 'node:crypto';
import { restClient } from '../rest.mjs';

/**
 * A signed notice for n8n, Make, Zapier or a program of your own, which are the ones that know the CRM. Here nobody can
 * look at whether something was already written: a notice whose answer was lost goes again with the same `id`, and
 * whoever receives it leaves it out.
 */

/** The value of `contact.phone` in what is sent, or `null`. */
const valueAt = (notice, path) =>
  path.split('.').reduce((value, key) => (Object.hasOwn(Object(value), key) ? value[key] : undefined), notice) ?? null;

/** Only the fields that were asked for, with their names: tools without code read a flat object better. */
const chosen = (notice, fields) => ({
  id: notice.id,
  type: notice.type,
  ...Object.fromEntries(Object.entries(fields).map(([name, path]) => [name, valueAt(notice, path)])),
  // Without it, nobody would know what to take out.
  ...(notice.removed && { removed: notice.removed }),
});

export const signatureOf = (secret, timestamp, body) =>
  `sha256=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;

const iso = (at) => new Date(at).toISOString();

/**
 * A 404 is a flow of n8n that is off: it is the same for all the notices, and not only for this one.
 * @returns {import('../rest.mjs').Explained}
 */
function explain(_answer, status) {
  return [404, 410].includes(status) ? { reason: 'key' } : {};
}

/** @param {import('../settings.mjs').Settings} settings */
export function fromSettings(settings) {
  const options = {
    url: settings.address('WEBHOOK_URL'),
    secret: settings.token('WEBHOOK_SECRET'),
    fields: settings.fields('WEBHOOK_FIELDS'),
    recordUrl: settings.optional('WEBHOOK_RECORD_URL'),
    allowedHosts: settings.allowedHosts,
  };
  return { secrets: [options.secret, options.url], create: (parts) => webhook({ ...options, ...parts }) };
}

/**
 * @param {{ url: string, secret: string, fields?: Record<string, string>, recordUrl?: string, allowedHosts?: string[],
 *   timeoutMs?: number, now?: () => number }} options `recordUrl`: with `{phone}` where the number goes.
 * @returns {import('../contract.mjs').Adapter}
 */
export function webhook({ url, secret, fields, recordUrl, allowedHosts, timeoutMs, now = Date.now }) {
  const call = restClient({ name: 'The receiver of the notices', url, explain, allowedHosts, timeoutMs });

  async function send(notice) {
    const body = JSON.stringify(fields ? chosen(notice, fields) : notice);
    const timestamp = String(Math.floor(now() / 1000));
    const headers = {
      'x-yapyeti-id': notice.id,
      'x-yapyeti-timestamp': timestamp,
      'x-yapyeti-signature': signatureOf(secret, timestamp, body),
    };
    await call('POST', '', { body, headers, writes: true, anyAnswer: true });
    return { id: notice.id };
  }

  const noticeOf = (type, { id, person }, { ref, instance, title, lines, startedAt, endedAt }, details) => ({
    id: ref,
    type,
    instance,
    contact: { phone: person.phone ?? id, name: person.name ?? null },
    startedAt: iso(startedAt),
    endedAt: iso(endedAt),
    title,
    text: lines.join('\n'),
    ...details,
  });

  return {
    name: 'webhook',
    // The rest of the address can have a key.
    account: new URL(url).host,
    accountId: async () => new URL(url).host,

    /**
     * Whoever receives the notices finds or creates the contact: here it is its number. It counts as created, so that
     * whoever asks to erase it is heard there.
     */
    findOrCreateContact: async ({ phone }) => ({ contact: { id: phone, created: true } }),

    logConversation(contact, conversation) {
      const { received, sent, ad } = conversation;
      const details = { conversation: { received, sent }, ad: ad ?? null };
      return send(noticeOf('conversation', contact, conversation, details));
    },

    logCall(contact, call) {
      const { direction, outcome, durationMs = null, ownNumber = null } = call;
      return send(noticeOf('call', contact, call, { call: { direction, outcome, durationMs, ownNumber } }));
    },

    // To know whether the notices arrive, one has to be sent.
    check: async () => [{ what: 'use the address, without sending anything' }],

    recordUrl: async ({ id }) => recordUrl?.replaceAll('{phone}', encodeURIComponent(id)),

    async removeEntry(contact, { kind, ref }) {
      await send({ id: `${ref}-removed`, type: 'removed', removed: { type: kind, id: ref } });
    },

    async removeContact({ id }, { ref }) {
      await send({ id: `${ref}-removed`, type: 'removed', removed: { type: 'contact', phone: id } });
    },
  };
}
