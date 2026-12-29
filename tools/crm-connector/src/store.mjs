import { createHmac, randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * The memory of the connector: what it has read, what it has logged and what is left. It is what makes that each thing
 * is logged once, so what is written here is on the disk before the CRM is asked for anything.
 */

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;

  -- A person is a LID, a phone or both. The LID does not change; the phone can.
  CREATE TABLE IF NOT EXISTS people (
    id INTEGER PRIMARY KEY,
    lid TEXT UNIQUE,
    phone TEXT UNIQUE,
    name TEXT,
    contact_id TEXT,
    -- The contacts that could be, for a person to decide, and the ones that they said are not.
    candidates TEXT,
    declined TEXT,
    -- Their phone was of somebody else before, and the CRM can still have it there.
    is_new_owner INTEGER NOT NULL DEFAULT 0,
    maybe_since INTEGER,
    next_try_at INTEGER NOT NULL DEFAULT 0
  ) STRICT;

  -- The phones that they had, and the last time that something of them came while they had it: what comes later from that
  -- phone is of somebody else.
  CREATE TABLE IF NOT EXISTS former_phones (
    person_id INTEGER NOT NULL REFERENCES people(id),
    phone TEXT NOT NULL,
    until INTEGER NOT NULL,
    PRIMARY KEY (person_id, phone)
  ) STRICT;

  -- The contacts that the connector created, which are the only ones that it can delete. It is not sure when the CRM did
  -- not answer, and later the contact was there.
  CREATE TABLE IF NOT EXISTS created_contacts (
    person_id INTEGER NOT NULL REFERENCES people(id),
    contact_id TEXT NOT NULL,
    is_sure INTEGER NOT NULL,
    PRIMARY KEY (person_id, contact_id)
  ) STRICT;

  -- Without entry_id it is not logged yet. Then the text goes, and the row stays: it is what tells a repeated message.
  CREATE TABLE IF NOT EXISTS messages (
    person_id INTEGER NOT NULL REFERENCES people(id),
    from_me INTEGER NOT NULL,
    wa_id TEXT NOT NULL,
    at INTEGER NOT NULL,
    seen_at INTEGER NOT NULL,
    text TEXT,
    ad TEXT,
    entry_id INTEGER REFERENCES entries(id),
    PRIMARY KEY (person_id, from_me, wa_id)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS messages_waiting ON messages (person_id, at) WHERE entry_id IS NULL;
  CREATE INDEX IF NOT EXISTS messages_entry ON messages (entry_id);
  CREATE INDEX IF NOT EXISTS messages_id ON messages (wa_id);

  -- The calls that are not over: their end is looked for later.
  CREATE TABLE IF NOT EXISTS open_calls (id TEXT PRIMARY KEY, at INTEGER NOT NULL) STRICT;

  CREATE TABLE IF NOT EXISTS entries (
    id INTEGER PRIMARY KEY,
    ref TEXT NOT NULL UNIQUE,
    kind TEXT NOT NULL,
    person_id INTEGER NOT NULL REFERENCES people(id),
    -- What is going to be written. It goes when it is written.
    data TEXT,
    crm_id TEXT,
    -- The CRM was asked to write it in this contact, and nobody knows whether it did.
    maybe_since INTEGER,
    contact_id TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    next_try_at INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    ended_at INTEGER NOT NULL,
    last_error TEXT
  ) STRICT;
  CREATE INDEX IF NOT EXISTS entries_waiting ON entries (next_try_at, id) WHERE data IS NOT NULL;
  CREATE INDEX IF NOT EXISTS entries_person ON entries (person_id);

  -- What is left to take out of the CRM of somebody who asked for it: only the ids that it takes to find it there.
  CREATE TABLE IF NOT EXISTS removals (
    id INTEGER PRIMARY KEY,
    kind TEXT NOT NULL,
    contact_id TEXT NOT NULL,
    ref TEXT,
    crm_id TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    next_try_at INTEGER NOT NULL DEFAULT 0,
    last_error TEXT
  ) STRICT;

  -- Who was erased, so that what is still in YapYeti does not bring them back.
  CREATE TABLE IF NOT EXISTS erased (hash TEXT PRIMARY KEY, until INTEGER NOT NULL) STRICT;
`;

/** Refuses a second connector on the same memory: both would log everything. */
function openFile(file) {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(file);
  try {
    db.exec(`
      PRAGMA busy_timeout = 0;
      PRAGMA locking_mode = EXCLUSIVE;
      PRAGMA journal_mode = DELETE;
      PRAGMA synchronous = FULL;
      PRAGMA secure_delete = ON;
      PRAGMA foreign_keys = ON;
      PRAGMA temp_store = MEMORY;
      BEGIN EXCLUSIVE; COMMIT;
    `);
  } catch (error) {
    db.close();
    throw new Error(`The memory "${file}" cannot be opened: another connector is using it, or it is not one`, {
      cause: error,
    });
  }
  // It has messages and phone numbers.
  if (file !== ':memory:') chmodSync(file, 0o600);
  return db;
}

const DAY_MS = 24 * 60 * 60_000;

export class Store {
  /** @param {string} file */
  constructor(file) {
    this.db = openFile(file);
    this.db.exec(SCHEMA);
    /** @type {Map<string, import('node:sqlite').StatementSync>} */
    this.statements = new Map();
    this.salt = this.meta('salt') ?? this.setMeta('salt', randomBytes(32).toString('hex'));
  }

  close() {
    this.db.close();
  }

  prepared(sql) {
    let statement = this.statements.get(sql);
    if (!statement) this.statements.set(sql, (statement = this.db.prepare(sql)));
    return statement;
  }

  /** @returns {any} */
  get(sql, ...values) {
    return this.prepared(sql).get(...values);
  }

  /** @returns {any[]} */
  all(sql, ...values) {
    return this.prepared(sql).all(...values);
  }

  run(sql, ...values) {
    return this.prepared(sql).run(...values);
  }

  /** All of it or nothing. What it does cannot wait for anything. */
  together(change) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = change();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  meta(key) {
    return this.get('SELECT value FROM meta WHERE key = ?', key)?.value;
  }

  /** How many of the entries that were removed can have left their text in the CRM. */
  textMayRemain() {
    return Number(this.meta('text_may_remain') ?? 0);
  }

  setMeta(key, value) {
    this.run('INSERT INTO meta VALUES (?, ?) ON CONFLICT DO UPDATE SET value = excluded.value', key, String(value));
    return String(value);
  }

  /** The memory of an instance or of a CRM says nothing of another. */
  bindTo(owner) {
    const known = this.meta('owner') ?? this.setMeta('owner', owner);
    if (known === owner) return;
    throw new Error(`This memory is of "${known}", and now it would be of "${owner}". Use another DATABASE_FILE`);
  }

  // People

  person(id) {
    return this.get('SELECT * FROM people WHERE id = ?', id);
  }

  /** @param {{ phone?: string, lid?: string }} person */
  findPerson({ phone, lid }) {
    return (
      (lid && this.get('SELECT * FROM people WHERE lid = ?', lid)) ||
      (phone && this.get('SELECT * FROM people WHERE phone = ?', phone)) ||
      undefined
    );
  }

  /**
   * The person of an address, with what this message or call says that is new of them.
   * @param {{ phone?: string, lid?: string, name?: string }} person
   * @returns {number}
   */
  knowPerson({ phone, lid, name }) {
    const byLid = lid && this.get('SELECT * FROM people WHERE lid = ?', lid);
    const byPhone = phone && this.get('SELECT * FROM people WHERE phone = ?', phone);
    if (byLid && byPhone && byLid.id !== byPhone.id) this.joinPeople(byLid, byPhone);

    // A phone that already has another LID changed hands: whoever had it keeps their record without it.
    const isAnother = byPhone && lid && byPhone.lid && byPhone.lid !== lid;
    if (isAnother) {
      this.addFormerPhone(byPhone);
      this.run('UPDATE people SET phone = NULL WHERE id = ?', byPhone.id);
    }
    const known = byLid || (isAnother ? undefined : byPhone);
    const isNewOwner =
      isAnother || (phone ? byPhone : known)?.is_new_owner || this.formerOwners(phone).some((id) => id !== known?.id);
    const values = [lid ?? null, phone ?? null, name ?? null, isNewOwner ? 1 : 0];
    if (!known) {
      const sql = 'INSERT INTO people (lid, phone, name, is_new_owner) VALUES (?, ?, ?, ?)';
      return Number(this.run(sql, ...values).lastInsertRowid);
    }
    if (known.phone && phone && known.phone !== phone) this.addFormerPhone(known);

    this.run(
      `UPDATE people SET lid = COALESCE(?, lid), phone = COALESCE(?, phone), name = COALESCE(?, name),
         is_new_owner = ? WHERE id = ?`,
      ...values,
      known.id,
    );
    return known.id;
  }

  addFormerPhone({ id, phone }) {
    this.run(
      `INSERT INTO former_phones VALUES (?1, ?2, MAX(
         COALESCE((SELECT MAX(at) FROM messages WHERE person_id = ?1), 0),
         COALESCE((SELECT MAX(ended_at) FROM entries WHERE person_id = ?1), 0)))
       ON CONFLICT DO UPDATE SET until = excluded.until`,
      id,
      phone,
    );
  }

  /**
   * Whose a message is. One that was already read stays with who sent it: their phone can have changed since, or be of
   * somebody else. And if it came once with only a LID and once with only a phone, both are the same person.
   * @param {import('./messages.mjs').ReadMessage} message
   */
  senderOf({ waId, fromMe, at, person }) {
    const known = this.get(
      `SELECT p.* FROM messages m JOIN people p ON p.id = m.person_id
       WHERE m.wa_id = ? AND m.from_me = ? AND m.at = ?`,
      waId,
      fromMe ? 1 : 0,
      at,
    );
    if (!known) return this.knowPerson(person);

    const { lid, phone } = person;
    const same = [known, this.findPerson({ lid }), this.findPerson({ phone }), person];
    const all = (field) => [...new Set(same.map((one) => one?.[field]).filter(Boolean))];
    const [lids, phones] = [all('lid'), all('phone')];
    if (lids.length > 1 || phones.length > 1) return known.id;
    return this.knowPerson({ lid: lids[0], phone: phones[0], name: person.name });
  }

  /** A chat that came with only a LID and another with only a phone were the same person. */
  joinPeople(kept, other) {
    if (other.lid) return;
    // A message that came twice, once for each: if one is logged, both are.
    this.run(
      `DELETE FROM messages WHERE person_id = ? AND entry_id IS NULL AND EXISTS (SELECT 1 FROM messages o
         WHERE o.person_id = ? AND o.from_me = messages.from_me AND o.wa_id = messages.wa_id AND o.entry_id IS NOT NULL)`,
      kept.id,
      other.id,
    );
    this.run('UPDATE OR IGNORE messages SET person_id = ? WHERE person_id = ?', kept.id, other.id);
    this.run('DELETE FROM messages WHERE person_id = ?', other.id);
    this.run('UPDATE entries SET person_id = ? WHERE person_id = ?', kept.id, other.id);
    for (const table of ['created_contacts', 'former_phones']) {
      this.run(`UPDATE OR IGNORE ${table} SET person_id = ? WHERE person_id = ?`, kept.id, other.id);
      this.run(`DELETE FROM ${table} WHERE person_id = ?`, other.id);
    }
    this.run('DELETE FROM people WHERE id = ?', other.id);
    if (kept.contact_id || kept.maybe_since) return;
    this.run(
      `UPDATE people SET contact_id = ?, candidates = ?, declined = ?, maybe_since = ?, name = COALESCE(name, ?) WHERE id = ?`,
      other.contact_id,
      other.candidates,
      other.declined,
      other.maybe_since,
      other.name,
      kept.id,
    );
  }

  /** @param {number} personId @param {string} contactId @param {'yes' | 'maybe' | 'no'} created */
  setContact(personId, contactId, created) {
    this.run(
      `UPDATE people SET contact_id = ?, candidates = NULL, declined = NULL, maybe_since = NULL, next_try_at = 0
       WHERE id = ?`,
      contactId,
      personId,
    );
    if (created !== 'no') this.addCreatedContact(personId, contactId, created === 'yes');
  }

  addCreatedContact(personId, contactId, isSure) {
    this.run('INSERT OR IGNORE INTO created_contacts VALUES (?, ?, ?)', personId, contactId, isSure ? 1 : 0);
  }

  /** @returns {number[]} */
  peopleOfContact(contactId) {
    return this.all('SELECT id FROM people WHERE contact_id = ?', contactId).map(({ id }) => id);
  }

  createdContacts(personId) {
    return this.all('SELECT contact_id, is_sure FROM created_contacts WHERE person_id = ?', personId);
  }

  forgetContact(personId) {
    this.run('UPDATE people SET contact_id = NULL WHERE id = ?', personId);
  }

  setCandidates(personId, candidates, nextTryAt) {
    this.run(
      'UPDATE people SET candidates = ?, maybe_since = NULL, next_try_at = ? WHERE id = ?',
      JSON.stringify(candidates),
      nextTryAt,
      personId,
    );
  }

  /** Somebody said that this person is none of the contacts that were found until now. */
  declineCandidates(personId, ids) {
    this.run(
      'UPDATE people SET declined = ?, candidates = NULL, next_try_at = 0 WHERE id = ?',
      JSON.stringify(ids),
      personId,
    );
  }

  /** @param {number} personId @param {number | null} since */
  setMaybeContact(personId, since) {
    this.run('UPDATE people SET maybe_since = ? WHERE id = ?', since, personId);
  }

  /**
   * The ones that wait for a person to say who they are: also who lost their phone to somebody else before they had a
   * contact, because they may never write again. What they said and is not an entry yet counts as one.
   */
  undecided() {
    return this.all(
      `
      SELECT * FROM (
        SELECT p.id, p.phone, p.name, p.candidates,
          (SELECT COUNT(*) FROM entries e WHERE e.person_id = p.id AND e.data IS NOT NULL)
            + (p.phone IS NULL AND EXISTS (SELECT 1 FROM messages m WHERE m.person_id = p.id AND m.entry_id IS NULL))
            AS waiting
        FROM people p WHERE p.contact_id IS NULL AND (p.candidates IS NOT NULL
          OR (p.phone IS NULL AND EXISTS (SELECT 1 FROM former_phones f WHERE f.person_id = p.id)))
      ) WHERE waiting > 0 ORDER BY id LIMIT 500`,
    ).map(({ candidates, ...person }) => ({ ...person, candidates: JSON.parse(candidates ?? '[]') }));
  }

  // Messages and calls

  /** @param {import('./messages.mjs').ReadMessage} message @param {{ now: number, withText: boolean }} how */
  addMessage(message, { now, withText }) {
    const { waId, fromMe, at, text, ad } = message;
    const personId = this.senderOf(message);
    // A message that is not logged yet can have been edited or deleted since.
    this.run(
      `INSERT INTO messages (person_id, from_me, wa_id, at, seen_at, text, ad) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT DO UPDATE SET text = excluded.text WHERE entry_id IS NULL`,
      personId,
      fromMe ? 1 : 0,
      waId,
      at,
      now,
      withText ? text : null,
      ad ? JSON.stringify(ad) : null,
    );
  }

  /**
   * The messages that are not logged, by person and in order. The ones of somebody without a phone yet stay as they
   * are: they can be repeated in the chat with their phone, and that is only known when both are the same person.
   */
  waitingMessages() {
    const rows = this.all(`
      SELECT person_id, from_me, wa_id, at, seen_at AS seenAt, COALESCE(LENGTH(text), 0) AS size
      FROM messages m JOIN people p ON p.id = m.person_id
      WHERE m.entry_id IS NULL AND (p.phone IS NOT NULL OR p.contact_id IS NOT NULL)
      ORDER BY person_id, at, seen_at, wa_id`);
    return Map.groupBy(rows, (row) => row.person_id);
  }

  messageContent({ person_id: personId, from_me: fromMe, wa_id: waId }) {
    const key = [personId, fromMe, waId];
    return this.get('SELECT text, ad FROM messages WHERE person_id = ? AND from_me = ? AND wa_id = ?', ...key);
  }

  addEntry({ ref, kind, personId, data, now }) {
    const { lastInsertRowid } = this.run(
      'INSERT INTO entries (ref, kind, person_id, data, created_at, ended_at) VALUES (?, ?, ?, ?, ?, ?)',
      ref,
      kind,
      personId,
      JSON.stringify(data),
      now,
      data.endedAt,
    );
    return Number(lastInsertRowid);
  }

  /** From here on, the messages are only what tells that they were already logged. */
  assignMessages(messages, entryId) {
    for (const { person_id: personId, from_me: fromMe, wa_id: waId } of messages) {
      this.run(
        'UPDATE messages SET entry_id = ?, text = NULL, ad = NULL WHERE person_id = ? AND from_me = ? AND wa_id = ?',
        entryId,
        personId,
        fromMe,
        waId,
      );
    }
  }

  /** @returns {{ id: number, ended_at: number } | undefined} */
  entryOf(ref) {
    return this.get('SELECT id, ended_at FROM entries WHERE ref = ?', ref);
  }

  setOpenCall({ id, at }) {
    this.run('INSERT OR IGNORE INTO open_calls VALUES (?, ?)', id, at);
  }

  endCall(id) {
    this.run('DELETE FROM open_calls WHERE id = ?', id);
  }

  oldestOpenCall(since) {
    return this.get('SELECT MIN(at) AS at FROM open_calls WHERE at >= ?', since)?.at ?? undefined;
  }

  // What is left to write

  /**
   * The next one that can be written. It leaves out who has no phone yet, who waits for a person to decide, and what
   * may be in the CRM already since so little that the CRM would not find it.
   */
  nextEntry(now, settleMs) {
    return this.get(
      `SELECT e.* FROM entries e JOIN people p ON p.id = e.person_id
       WHERE e.data IS NOT NULL AND e.next_try_at <= ? AND p.next_try_at <= ?
         AND (p.contact_id IS NOT NULL OR p.phone IS NOT NULL)
         AND COALESCE(e.maybe_since, 0) <= ? AND COALESCE(p.maybe_since, 0) <= ?
       ORDER BY e.next_try_at, e.id LIMIT 1`,
      now,
      now,
      now - settleMs,
      now - settleMs,
    );
  }

  /** @param {number} id @param {{ contactId?: string, since: number } | undefined} maybe */
  setMaybeWritten(id, maybe) {
    this.run(
      'UPDATE entries SET maybe_since = ?, contact_id = ? WHERE id = ?',
      maybe?.since ?? null,
      maybe?.contactId ?? null,
      id,
    );
  }

  dropEntry(id) {
    this.run('UPDATE entries SET data = NULL, maybe_since = NULL WHERE id = ?', id);
  }

  setWritten(id, crmId) {
    this.run(
      'UPDATE entries SET crm_id = ?, data = NULL, maybe_since = NULL, last_error = NULL WHERE id = ?',
      crmId,
      id,
    );
  }

  /** @param {'entries' | 'removals'} table */
  postpone(table, id, nextTryAt, lastError) {
    this.run(
      `UPDATE ${table} SET attempts = attempts + 1, next_try_at = ?, last_error = ? WHERE id = ?`,
      nextTryAt,
      lastError,
      id,
    );
  }

  // To erase somebody

  hashOf(kind, value) {
    return createHmac('sha256', this.salt).update(`${kind}:${value}`).digest('hex');
  }

  isErased({ phone, lid }, at) {
    const until = ([kind, value]) =>
      value ? (this.get('SELECT until FROM erased WHERE hash = ?', this.hashOf(kind, value))?.until ?? 0) : 0;
    return Math.max(...Object.entries({ phone, lid }).map(until)) >= at;
  }

  /** @param {{ phone?: string, lid?: string }} person @param {number} until */
  setErased({ phone, lid }, until) {
    for (const [kind, value] of Object.entries({ phone, lid }))
      if (value)
        this.run(
          'INSERT INTO erased VALUES (?, ?) ON CONFLICT DO UPDATE SET until = MAX(until, excluded.until)',
          this.hashOf(kind, value),
          until,
        );
  }

  formerPhones(personId) {
    return this.all('SELECT phone, until FROM former_phones WHERE person_id = ?', personId);
  }

  /** @param {string | undefined} phone @returns {number[]} */
  formerOwners(phone) {
    return this.all('SELECT person_id FROM former_phones WHERE phone = ?', phone ?? null).map((row) => row.person_id);
  }

  entriesInCrm(personId) {
    return this.all(
      `SELECT kind, ref, crm_id, contact_id, maybe_since FROM entries
       WHERE person_id = ? AND (crm_id IS NOT NULL OR maybe_since IS NOT NULL)`,
      personId,
    );
  }

  /** @param {{ kind: string, contactId: string, ref?: string, crmId?: string, nextTryAt?: number }} removal */
  addRemoval({ kind, contactId, ref, crmId, nextTryAt = 0 }) {
    this.run(
      'INSERT INTO removals (kind, contact_id, ref, crm_id, next_try_at) VALUES (?, ?, ?, ?, ?)',
      kind,
      contactId,
      ref ?? null,
      crmId ?? null,
      nextTryAt,
    );
  }

  /** The contact goes last: without it, its entries are not found. */
  nextRemoval(now) {
    return this.get(
      `SELECT * FROM removals r WHERE next_try_at <= ? AND (kind <> 'contact' OR NOT EXISTS
         (SELECT 1 FROM removals o WHERE o.contact_id = r.contact_id AND o.kind <> 'contact'))
       ORDER BY next_try_at, id LIMIT 1`,
      now,
    );
  }

  endRemoval(id, textMayRemain = false) {
    // At once: a removal that is tried again is not counted twice.
    this.together(() => {
      if (textMayRemain) this.setMeta('text_may_remain', this.textMayRemain() + 1);
      this.run('DELETE FROM removals WHERE id = ?', id);
    });
  }

  deletePerson(id) {
    this.run('DELETE FROM messages WHERE person_id = ?', id);
    this.run('DELETE FROM entries WHERE person_id = ?', id);
    this.run('DELETE FROM created_contacts WHERE person_id = ?', id);
    this.run('DELETE FROM former_phones WHERE person_id = ?', id);
    this.run('DELETE FROM people WHERE id = ?', id);
  }

  // Housekeeping

  /** What is noted for later than it can be, because the clock went back, starts to wait now. */
  mendTimes(now) {
    for (const table of ['entries', 'people'])
      this.run(`UPDATE ${table} SET maybe_since = ?1 WHERE maybe_since > ?1`, now);
    for (const table of ['entries', 'people', 'removals'])
      this.run(`UPDATE ${table} SET next_try_at = ? WHERE next_try_at > ?`, now, now + DAY_MS);
  }

  /**
   * What nobody will read again, and what waited too long for a phone that never appeared or a choice that nobody made.
   * `readUpTo` and not the clock: after a long stop, what was read before it is read again.
   */
  tidy(now, readUpTo, { memoryDays, waitDays }) {
    const old = readUpTo - memoryDays * DAY_MS;
    this.run('DELETE FROM messages WHERE entry_id IS NOT NULL AND at < ? AND seen_at < ?', old, old);
    this.run('DELETE FROM open_calls WHERE at < ?', now - memoryDays * DAY_MS);
    const waited = now - waitDays * DAY_MS;
    const messages = this.run(
      `DELETE FROM messages WHERE entry_id IS NULL AND seen_at < ?
         AND person_id IN (SELECT id FROM people WHERE contact_id IS NULL AND phone IS NULL)`,
      waited,
    );
    const entries = this.run(
      `UPDATE entries SET data = NULL WHERE data IS NOT NULL AND created_at < ? AND maybe_since IS NULL
         AND person_id IN (SELECT id FROM people WHERE contact_id IS NULL AND (phone IS NULL OR candidates IS NOT NULL))`,
      waited,
    );
    return Number(messages.changes) + Number(entries.changes);
  }

  counts() {
    return this.get(`
      SELECT
        (SELECT COUNT(*) FROM entries WHERE crm_id IS NOT NULL) AS logged,
        (SELECT COUNT(*) FROM entries WHERE data IS NOT NULL) AS waiting,
        (SELECT COUNT(*) FROM people p WHERE p.contact_id IS NULL AND p.phone IS NULL AND (
          EXISTS (SELECT 1 FROM messages m WHERE m.person_id = p.id AND m.entry_id IS NULL)
          OR EXISTS (SELECT 1 FROM entries e WHERE e.person_id = p.id AND e.data IS NOT NULL))) AS peopleWithoutPhone,
        (SELECT COUNT(*) FROM entries WHERE data IS NOT NULL AND attempts >= 3) AS failing,
        (SELECT COUNT(*) FROM removals) AS toRemove`);
  }

  lastErrors() {
    return this.all(`
      SELECT ref, kind, attempts, last_error AS error FROM entries WHERE data IS NOT NULL AND last_error IS NOT NULL
      ORDER BY attempts DESC, id LIMIT 20`);
  }
}
