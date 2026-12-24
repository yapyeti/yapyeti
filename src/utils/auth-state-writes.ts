import { shortErrorReason } from '@api/integrations/channel/whatsapp/helpers/dbError.helper';
import { Logger } from '@config/logger.config';

const logger = new Logger('AuthState');

/**
 * Waits until the keys of a session are stored. A failure is logged once for all of them and thrown: Baileys tries
 * again, and a message whose keys were not stored is not taken for received. What is thrown has only the reason,
 * because Baileys writes the whole error to the log, and the one of a request carries its key and the keys it sent.
 */
export async function keysStored(sessionId: string, writes: Promise<unknown>): Promise<void> {
  try {
    await writes;
  } catch (error) {
    // Not the ids of the keys: they carry phone numbers.
    const reason = shortErrorReason(error);
    logger.error(`The encryption keys of the session ${sessionId} were not stored: ${reason}`);
    throw new Error(`Keys not stored: ${reason}`);
  }
}

/**
 * The keys to store, and then the ones to delete. When a store fails nothing is deleted: Baileys goes on with the old
 * keys, such as the ones of a chat whose address changed, and they have to be there.
 */
export function storedFirst(data: object): { stores: [string, any][]; deletes: string[] } {
  const all = Object.entries(data).flatMap(([type, values]) =>
    Object.entries(values ?? {}).map(([id, value]): [string, any] => [`${type}-${id}`, value]),
  );
  return { stores: all.filter(([, value]) => value), deletes: all.filter(([, value]) => !value).map(([key]) => key) };
}
