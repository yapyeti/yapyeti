import { lookup as lookupName } from 'node:dns';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP } from 'node:net';

/**
 * Requests to an address that somebody wrote: the CRM, or the one of the signed notice. It cannot be used to reach the
 * network where the connector lives, which is also the one of YapYeti and its database.
 *
 * The ranges are the ones of `src/utils/publicHttpAgents.ts`: a test compares them.
 */

const TIMEOUT_MS = 20_000;
const MAX_ANSWER_BYTES = 8 * 1024 * 1024;

const IPV4 = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
];
const IPV6 = [
  // Unspecified, loopback and the ones that carry an IPv4 address inside.
  ['::', 96],
  ['64:ff9b::', 96],
  ['64:ff9b:1::', 48],
  ['2002::', 16],
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8],
];

const internal = new BlockList();
for (const [network, prefix] of IPV4) internal.addSubnet(String(network), Number(prefix), 'ipv4');
for (const [network, prefix] of IPV6) internal.addSubnet(String(network), Number(prefix), 'ipv6');

export function isInternalAddress(address) {
  const family = isIP(address);
  return family !== 0 && internal.check(address, family === 4 ? 'ipv4' : 'ipv6');
}

/**
 * There was no answer. `sent`: the request left, and nobody knows how it ended. `blocked`: the address cannot be used,
 * and it will not be able to until somebody changes it.
 */
export class OutboundError extends Error {
  /** @param {string} message @param {{ sent?: boolean, blocked?: boolean }} [details] */
  constructor(message, { sent = false, blocked = false } = {}) {
    super(message);
    this.name = 'OutboundError';
    this.sent = sent;
    this.blocked = blocked;
  }
}

const blocked = (message) => new OutboundError(message, { blocked: true });
const blockedError = (host) =>
  blocked(`"${host}" is in an internal network. If it is yours, add it to OUTBOUND_ALLOWED_HOSTS`);

/** What was looked up is what is connected to: to look it up twice would let the name change in between. */
const publicLookup = (hostname, options, callback) =>
  lookupName(hostname, { ...options, all: true }, (error, /** @type {any} */ addresses) => {
    if (error) return callback(error);
    if (addresses.some(({ address }) => isInternalAddress(address))) return callback(blockedError(hostname));
    if (options.all) return callback(null, addresses);
    return callback(null, addresses[0].address, addresses[0].family);
  });

const portOf = ({ port, protocol }) => port || (protocol === 'https:' ? '443' : '80');

/**
 * @param {string} address
 * @param {string[]} allowedHosts `host:port` that can be internal, and go without encryption.
 */
function checkedTarget(address, allowedHosts) {
  const url = URL.parse(address);
  if (!url || !['https:', 'http:'].includes(url.protocol)) throw blocked('The address has to be https://');
  if (url.username || url.password) throw blocked('The address cannot have a user or a password');

  const isAllowed = allowedHosts.includes(`${url.hostname}:${portOf(url)}`);
  if (isAllowed) return { url, isAllowed };
  if (url.protocol === 'http:') throw blocked('The address has to be https://');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  // An address that is already a number is never looked up.
  if (isInternalAddress(host)) throw blockedError(host);
  return { url, isAllowed };
}

/** Says early, when the connector starts, what every request would say later. */
export function checkAddress(address, allowedHosts = []) {
  checkedTarget(address, allowedHosts);
}

async function readText(answer, maxBytes) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of answer) {
    bytes += chunk.length;
    if (bytes > maxBytes) throw new OutboundError('the answer is too large', { sent: true });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** With these the request did not even leave. */
const NEVER_LEFT = ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'CERT_HAS_EXPIRED'];

function errorOf(error, signal) {
  if (error instanceof OutboundError) return error;
  if (signal.aborted) return new OutboundError('there was no answer in time', { sent: true });
  // The message of the system has the address: its code says enough.
  const code = typeof error?.code === 'string' ? error.code : 'unknown error';
  return new OutboundError(`the server was not reached, or it cut the connection (${code})`, {
    sent: !NEVER_LEFT.includes(code),
  });
}

/**
 * One request. It does not follow redirects, which would take the key to another place, and gives any status.
 * @param {string} address
 * @param {{ method?: string, headers?: Record<string, string>, body?: string, allowedHosts?: string[],
 *   timeoutMs?: number, maxBytes?: number }} [options]
 * @returns {Promise<{ status: number, headers: import('node:http').IncomingHttpHeaders, text: string }>}
 */
export async function ask(address, options = {}) {
  const { method = 'GET', headers = {}, body, allowedHosts = [] } = options;
  const { url, isAllowed } = checkedTarget(address, allowedHosts);
  const signal = AbortSignal.timeout(options.timeoutMs ?? TIMEOUT_MS);
  const request = url.protocol === 'https:' ? httpsRequest : httpRequest;

  try {
    const answer = await new Promise((resolve, reject) => {
      const sent = request(url, {
        method,
        signal,
        headers: { ...headers, ...(body !== undefined && { 'content-length': String(Buffer.byteLength(body)) }) },
        // A connection that is kept can be cut by the other side just when it is used again, and then nobody knows
        // whether what was sent arrived.
        agent: false,
        ...(!isAllowed && { lookup: publicLookup }),
      });
      sent.on('response', resolve).on('error', reject);
      // A 101 closes the request without an answer and without an error.
      sent.on('close', () => reject(new OutboundError('it ended without an answer', { sent: true })));
      sent.end(body);
    });
    const text = await readText(answer, options.maxBytes ?? MAX_ANSWER_BYTES);
    return { status: answer.statusCode ?? 0, headers: answer.headers, text };
  } catch (error) {
    throw errorOf(error, signal);
  }
}
