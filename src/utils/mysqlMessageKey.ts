import { Prisma } from '@prisma/client';

/** What the index of MySQL keeps: with the whole text, a key that is too long could not be stored. */
export const MYSQL_KEY_LENGTH = 191;

/** Same number of characters as LEFT in MySQL, which does not count the halves of an emoji. */
export const mysqlKeyStart = (value: string) => [...value].slice(0, MYSQL_KEY_LENGTH).join('');

// Literal: an index on an expression is only used when the query has the same one.
const KEYS = {
  id: Prisma.raw("JSON_UNQUOTE(JSON_EXTRACT(Message.`key`, '$.id'))"),
  remoteJid: Prisma.raw("JSON_UNQUOTE(JSON_EXTRACT(Message.`key`, '$.remoteJid'))"),
};

/** Condition on a field of the key of a message, for the raw queries on MySQL, that uses its index. */
export const mysqlKeyIs = (field: keyof typeof KEYS, value: string) =>
  Prisma.sql`LEFT(${KEYS[field]}, 191) = ${mysqlKeyStart(value)} AND ${KEYS[field]} = ${value}`;
