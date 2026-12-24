import { join } from 'path';

/** The names come from messages, so a path inside them must not leave the folder of the instance. */
export function mediaObjectName(instanceId: string, ...parts: string[]): string {
  const safeParts = parts.map((part) => String(part).replace(/[\\/]/g, '_')).filter((part) => !/^\.{0,2}$/.test(part));
  return join(instanceId, ...safeParts);
}
