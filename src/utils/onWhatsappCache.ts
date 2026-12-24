// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { shortErrorReason } from '@api/integrations/channel/whatsapp/helpers/dbError.helper';
import { prismaRepository } from '@api/server.module';
import { configService, Database } from '@config/env.config';
import { Logger } from '@config/logger.config';
import dayjs from 'dayjs';

import { isPersonJid, mayBeTwoPeople, otherWriting } from './createJid';

const logger = new Logger('OnWhatsappCache');

/** Rows per query. A contact sync brings thousands. */
const BATCH_SIZE = 500;
const CLEANUP_GAP_MS = 60 * 60 * 1000;
const DEFAULT_DAYS = 7;

interface CheckedNumber {
  /** The phone number address that WhatsApp delivers to. */
  remoteJid: string;
  /** Other addresses WhatsApp gave for the same person, such as the LID or the number that was asked for. */
  aliases?: (string | undefined)[];
}

/** `guessed`: worked out here from another writing of the number, not given by WhatsApp. */
type AddressRow = { jid: string; remoteJid: string; guessed: boolean };

/**
 * Who wrote a message, as WhatsApp gave it, with the phone number first. A message of our own confirms nothing: it has
 * the address that another device of the account wrote to, and the second one may be ours.
 */
export function senderOf(key: { remoteJid?: string; remoteJidAlt?: string; fromMe?: boolean }): CheckedNumber[] {
  const { remoteJid, remoteJidAlt, fromMe } = key;
  if (fromMe) return [];
  return remoteJidAlt && remoteJid?.endsWith('@lid')
    ? [{ remoteJid: remoteJidAlt, aliases: [remoteJid] }]
    : [{ remoteJid, aliases: [remoteJidAlt] }];
}

/** How long a number is remembered. 0 when this memory is off. */
function hoursRemembered(): number {
  const { IS_ON_WHATSAPP, IS_ON_WHATSAPP_DAYS } = configService.get<Database>('DATABASE').SAVE_DATA;
  if (!IS_ON_WHATSAPP) return 0;
  return Math.max(Number.isFinite(IS_ON_WHATSAPP_DAYS) ? IS_ON_WHATSAPP_DAYS : DEFAULT_DAYS, 0) * 24;
}

const hoursAgo = (hours: number) => dayjs().subtract(hours, 'hours').toDate();

function* inBatches<T>(items: T[]) {
  for (let start = 0; start < items.length; start += BATCH_SIZE) yield items.slice(start, start + BATCH_SIZE);
}

/** Without this memory WhatsApp is asked once more: a failure here never stops a send or a received message. */
async function attempt(step: string, run: () => Promise<void>) {
  try {
    await run();
  } catch (error) {
    logger.error([`${step} failed`, shortErrorReason(error)]);
  }
}

/** One row per address of each person, all pointing to the one WhatsApp delivers to. */
function addressRows(numbers: CheckedNumber[]): AddressRow[] {
  const people = numbers.filter(({ remoteJid }) => remoteJid?.endsWith('@s.whatsapp.net') && isPersonJid(remoteJid));
  const rows = new Map<string, AddressRow>();

  // The writings worked out here go first, so that an address given by WhatsApp replaces them.
  for (const { remoteJid } of people) {
    const other = mayBeTwoPeople(remoteJid) ? undefined : otherWriting(remoteJid);
    if (other) rows.set(other, { jid: other, remoteJid, guessed: true });
  }
  for (const { remoteJid, aliases = [] } of people) {
    for (const jid of [...aliases, remoteJid]) {
      if (jid && isPersonJid(jid)) rows.set(jid, { jid, remoteJid, guessed: false });
    }
  }

  // Always in the same order, so that two syncs at the same time wait for each other instead of deadlocking.
  return [...rows.keys()].sort().map((jid) => rows.get(jid));
}

async function saveRows(instanceId: string, rows: AddressRow[], onlyNew: boolean) {
  const table = prismaRepository.isOnWhatsapp;
  const read = async () => {
    const stored = await table.findMany({ where: { instanceId, jid: { in: rows.map(({ jid }) => jid) } } });
    return new Map(stored.map((row) => [row.jid, row]));
  };
  let byJid = await read();

  const missing = rows.filter(({ jid }) => !byJid.has(jid));
  if (missing.length) {
    const data = missing.map(({ jid, remoteJid }) => ({ instanceId, jid, remoteJid }));
    const { count } = await table.createMany({ data, skipDuplicates: true });
    // Another save has just added some of them, maybe with less to go on than this one.
    if (count < missing.length) byJid = await read();
  }
  if (onlyNew) return;

  // A guess neither changes nor renews what is known of that number, unless both say the same.
  const known = rows.filter((row) => {
    const before = byJid.get(row.jid);
    return before && (!row.guessed || before.remoteJid === row.remoteJid);
  });
  for (const { jid, remoteJid } of known) {
    if (byJid.get(jid).remoteJid === remoteJid) continue;
    await table.updateMany({ where: { instanceId, jid }, data: { remoteJid } });
  }

  // Not on every message: past half of its time is enough to keep a number that WhatsApp goes on confirming.
  const due = hoursAgo(hoursRemembered() / 2);
  const renewed = known.filter(({ jid }) => byJid.get(jid).updatedAt < due).map(({ jid }) => jid);
  if (renewed.length) {
    await table.updateMany({ where: { instanceId, jid: { in: renewed } }, data: { updatedAt: new Date() } });
  }
}

let nextCleanup = 0;

/** Rows past their time are never read again. */
async function deleteExpired() {
  if (Date.now() < nextCleanup) return;
  nextCleanup = Date.now() + CLEANUP_GAP_MS;
  await prismaRepository.isOnWhatsapp.deleteMany({ where: { updatedAt: { lt: hoursAgo(hoursRemembered()) } } });
}

/**
 * Remembers numbers with a WhatsApp account, for this instance only. `onlyNew` leaves the ones already known as they
 * are, for sources that say less than an answer of WhatsApp.
 */
export async function saveOnWhatsappCache(instanceId: string, numbers: CheckedNumber[], { onlyNew = false } = {}) {
  if (!hoursRemembered() || !instanceId) return;

  const rows = addressRows(numbers);
  if (!rows.length) return;

  for (const batch of inBatches(rows)) {
    await attempt('Saving checked numbers', () => saveRows(instanceId, batch, onlyNew));
  }
  await attempt('Deleting expired numbers', deleteExpired);
}

/** Where WhatsApp delivers to each of these JIDs, for the ones this instance has confirmed recently. */
export async function getOnWhatsappCache(instanceId: string, jids: string[]) {
  const checked = new Map<string, string>();
  // Prisma ignores a filter without a value.
  if (!hoursRemembered() || !instanceId) return checked;

  await attempt('Reading checked numbers', async () => {
    for (const batch of inBatches(jids)) {
      const rows = await prismaRepository.isOnWhatsapp.findMany({
        where: { instanceId, jid: { in: batch }, updatedAt: { gte: hoursAgo(hoursRemembered()) } },
      });
      for (const { jid, remoteJid } of rows) checked.set(jid, remoteJid);
    }
  });
  return checked;
}
