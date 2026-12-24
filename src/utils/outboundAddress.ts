// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import type { LookupAddress } from 'node:dns';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

import { BadRequestException } from '@exceptions';
import { withoutDataUrl } from '@utils/mediaFile';
import { allowsInternalNetwork, bareHost, InternalAddressError, isInternalAddress } from '@utils/publicHttpAgents';

export { InternalAddressError, isInternalAddress, publicHttpAgents } from '@utils/publicHttpAgents';

export async function resolvePublicHost(host: string): Promise<string> {
  const target = bareHost(host?.trim() ?? '');
  if (allowsInternalNetwork()) return target;

  if (isIP(target)) {
    if (isInternalAddress(target)) throw new BadRequestException(new InternalAddressError(target).message);
    return target;
  }

  let addresses: LookupAddress[];
  try {
    addresses = await lookup(target, { all: true, verbatim: true });
  } catch {
    throw new BadRequestException(`The host "${target}" could not be resolved`);
  }

  if (addresses.length === 0 || addresses.some(({ address }) => isInternalAddress(address))) {
    throw new BadRequestException(new InternalAddressError(target).message);
  }

  return (addresses.find(({ family }) => family === 4) ?? addresses[0]).address;
}

export async function assertPublicUrl(value: string): Promise<void> {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new BadRequestException('The url is not valid');
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new BadRequestException('Only http and https urls are accepted');
  }

  await resolvePublicHost(url.hostname);
}

export async function assertPublicMediaUrl(media: unknown): Promise<void> {
  // Without what a browser puts before a file: it is taken away later, and an address could come behind it.
  const file = withoutDataUrl(media);
  if (typeof file === 'string' && /^https?:\/\//i.test(file.trim())) await assertPublicUrl(file.trim());
}
