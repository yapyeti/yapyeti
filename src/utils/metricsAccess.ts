import { BlockList, isIP } from 'node:net';

const familyOf = (address: string) => (isIP(address) === 6 ? 'ipv6' : 'ipv4');

// Node reports IPv4 clients of a dual-stack socket as "::ffff:10.0.0.1".
const plainAddress = (address: string) => address.replace(/^::ffff:(?=\d+\.)/i, '');

/** Checks the `Authorization: Basic` header. The password can have colons: only the first one splits the two. */
export function isMetricsUser(authorization: string, user: string, password: string): boolean {
  const credentials = Buffer.from(authorization.replace(/^Basic /, ''), 'base64').toString();
  const colon = credentials.indexOf(':');
  return colon >= 0 && credentials.slice(0, colon) === user && credentials.slice(colon + 1) === password;
}

/** Checks the address of the connection, never a header. `allowed` takes addresses and CIDR ranges. */
export function isMetricsAddressAllowed(allowed: string, remoteAddress: string | undefined): boolean {
  const address = plainAddress(remoteAddress ?? '');
  if (!isIP(address)) return false;

  const list = new BlockList();
  for (const entry of allowed.split(',').map((item) => plainAddress(item.trim()))) {
    const [network, prefix] = entry.split('/');
    if (!isIP(network)) continue;

    const maxPrefix = isIP(network) === 6 ? 128 : 32;
    const bits = prefix === undefined ? maxPrefix : Number(prefix);
    if (!prefix?.trim() && prefix !== undefined) continue;
    if (Number.isInteger(bits) && bits >= 0 && bits <= maxPrefix) list.addSubnet(network, bits, familyOf(network));
  }
  return list.check(address, familyOf(address));
}
