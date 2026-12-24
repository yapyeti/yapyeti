// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { lookup as lookupCallback, type LookupAddress } from 'node:dns';
import { lookup } from 'node:dns/promises';
import { Agent as HttpAgent, type ClientRequestArgs } from 'node:http';
import { Agent as HttpsAgent } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import type { Duplex } from 'node:stream';

import { configService, type Outbound, type S3 } from '@config/env.config';

// This file must not import @exceptions: that loads the whole server module, which already needs these agents.

const internalRanges = new BlockList();

const ipv4Ranges: Array<[string, number]> = [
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

const ipv6Ranges: Array<[string, number]> = [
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

for (const [network, prefix] of ipv4Ranges) internalRanges.addSubnet(network, prefix, 'ipv4');
for (const [network, prefix] of ipv6Ranges) internalRanges.addSubnet(network, prefix, 'ipv6');

export class InternalAddressError extends Error {
  constructor(host: string) {
    super(`The host "${host}" points to a private or internal network address`);
    this.name = 'InternalAddressError';
  }
}

export function isInternalAddressError(error: any): boolean {
  return error instanceof InternalAddressError || error?.cause instanceof InternalAddressError;
}

export function allowsInternalNetwork(): boolean {
  return configService.get<Outbound>('OUTBOUND')?.ALLOW_PRIVATE_NETWORK === true;
}

export function bareHost(host: string): string {
  return host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
}

export function isInternalAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 0) return false;
  return internalRanges.check(address, family === 4 ? 'ipv4' : 'ipv6');
}

/** Whether what is sent to that URL would be stopped. A name that cannot be looked up now is not taken for internal. */
export async function isInternalUrl(url: string): Promise<boolean> {
  if (allowsInternalNetwork() || !URL.canParse(url)) return false;

  const host = bareHost(new URL(url).hostname);
  if (isIP(host)) return isInternalAddress(host);
  const addresses = await lookup(host, { all: true }).catch((): LookupAddress[] => []);
  return addresses.some(({ address }) => isInternalAddress(address));
}

export const publicLookup: LookupFunction = (hostname, options, callback) => {
  lookupCallback(hostname, { ...options, all: true }, (error, addresses: LookupAddress[]) => {
    if (error) return callback(error, '', 0);

    const internal = addresses.find(({ address }) => isInternalAddress(address));
    if (internal) return callback(new InternalAddressError(hostname), '', 0);

    if (options.all) return (callback as unknown as (err: null, all: LookupAddress[]) => void)(null, addresses);
    return callback(null, addresses[0].address, addresses[0].family);
  });
};

type ConnectionCallback = (error: Error | null, socket: Duplex) => void;

function rejectInternalLiteral(options: ClientRequestArgs, callback: ConnectionCallback): boolean {
  const host = bareHost(String(options.host ?? options.hostname ?? ''));
  if (!isInternalAddress(host)) return false;
  process.nextTick(callback, new InternalAddressError(host));
  return true;
}

class PublicHttpAgent extends HttpAgent {
  override createConnection(options: ClientRequestArgs, callback: ConnectionCallback): Duplex | null | undefined {
    if (rejectInternalLiteral(options, callback)) return undefined;
    return super.createConnection({ ...options, lookup: publicLookup }, callback);
  }
}

class PublicHttpsAgent extends HttpsAgent {
  override createConnection(options: ClientRequestArgs, callback: ConnectionCallback): Duplex | null | undefined {
    if (rejectInternalLiteral(options, callback)) return undefined;
    return super.createConnection({ ...options, lookup: publicLookup }, callback);
  }
}

const publicAgents = { httpAgent: new PublicHttpAgent(), httpsAgent: new PublicHttpsAgent() };

export function publicHttpAgents(): { httpAgent?: HttpAgent; httpsAgent?: HttpsAgent } {
  return allowsInternalNetwork() ? {} : publicAgents;
}

/** The host alone is not enough: other services can live on the same one. */
function isOwnStorage(url: string): boolean {
  const s3 = configService.get<S3>('S3');
  if (!s3?.ENABLE || !s3.BUCKET_NAME || !URL.canParse(url)) return false;

  const { protocol, hostname, port, pathname } = new URL(url);
  const secure = protocol === 'https:';
  return (
    secure === !!s3.USE_SSL &&
    bareHost(hostname) === s3.ENDPOINT?.toLowerCase() &&
    Number(port || (secure ? 443 : 80)) === s3.PORT &&
    pathname.startsWith(`/${s3.BUCKET_NAME}/`)
  );
}

/** For media the API stored itself: the S3 server of the deployment is often on the internal network. */
export function storedMediaAgents(url: string): ReturnType<typeof publicHttpAgents> {
  return isOwnStorage(url) ? {} : publicHttpAgents();
}
