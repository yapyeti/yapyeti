// What the team writes down of each person: labels and notes. It is of the panel, and nothing of it goes to YapYeti nor to
// WhatsApp. It is one file of SQLite, which comes with Node.js: a change is whole in it or is not there, also if the power
// goes off.
//
// A person can have two addresses, and people.mjs knows which two. Each thing is kept with the address that named the person
// when it was written, and a card has what there is of both. So nothing is moved when two chats are found to be the same
// person, and if that is ever contradicted, each one is left with what was written in it.
import { randomBytes } from 'node:crypto';
import { closeSync, fchmodSync, mkdirSync, openSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { hideKeys } from './keys.mjs';
import { Refusal } from './refusal.mjs';
import { nameOf } from './rows.mjs';

export const MAX_NOTE = 10_000;
const MAX_LABEL = 40;
const MAX_LABELS = 200;
const MAX_NOTES_PER_PERSON = 1_000;
const NOTES_PER_PAGE = 50;
/** The whole file: so nobody fills the disk, which can be the one of YapYeti too. */
const MAX_BYTES = 1_073_741_824;
const PAGE_BYTES = 4_096;
/** Whoever stops a panel and starts another one at once finds the file still taken. */
const BUSY_MS = 5_000;
const LOCKED = 5; // SQLITE_BUSY
const NOTE_ID = /^[\w-]{16,64}$/;

/** Each one takes the file to the next version. The ones that were published do not change: another one goes after. */
const STEPS = [
  `
  CREATE TABLE about (name TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
  -- Only who has something written. \`other\` is the other address, and \`is_doubtful\` that WhatsApp contradicted it.
  CREATE TABLE people (
    address TEXT PRIMARY KEY, name TEXT, other TEXT, is_doubtful INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE TABLE notes (
    id TEXT PRIMARY KEY,
    address TEXT NOT NULL REFERENCES people ON DELETE CASCADE,
    text TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    made_by TEXT NOT NULL,
    made_at INTEGER NOT NULL,
    changed_by TEXT,
    changed_at INTEGER
  ) STRICT;
  CREATE INDEX notes_of ON notes (address, made_at, id);
  CREATE TABLE labels (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, plain TEXT NOT NULL UNIQUE, version INTEGER NOT NULL DEFAULT 1
  ) STRICT;
  CREATE TABLE labelled (
    address TEXT NOT NULL REFERENCES people ON DELETE CASCADE,
    label TEXT NOT NULL REFERENCES labels ON DELETE CASCADE,
    PRIMARY KEY (address, label)
  ) STRICT, WITHOUT ROWID;
  CREATE INDEX labelled_with ON labelled (label);
  `,
];

/** To compare what people write: without accents nor capitals. */
export const plain = (text) => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();

/** The file, only for this panel: another one that wrote in it would not be seen here. */
function openFile(folder, { instance, maxBytes, log }) {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const path = join(folder, 'cards.sqlite');
  // SQLite would make them readable for every user of the computer, and so can be the ones that come from a copy.
  for (const name of [path, `${path}-journal`]) {
    const file = openSync(name, 'a', 0o600);
    try {
      fchmodSync(file, 0o600);
    } catch (error) {
      log(`the file of the cards keeps the permissions that it had: ${error.code}`); // some shared folders have none
    }
    closeSync(file);
  }
  const db = new DatabaseSync(path);
  // What is deleted is written over. The file beside it has pages of before, so it is emptied each time and not only marked.
  db.exec(`
    PRAGMA busy_timeout = ${BUSY_MS};
    PRAGMA page_size = ${PAGE_BYTES};
    PRAGMA max_page_count = ${Math.floor(maxBytes / PAGE_BYTES)};
    PRAGMA locking_mode = EXCLUSIVE;
    PRAGMA journal_mode = TRUNCATE;
    PRAGMA secure_delete = ON;
    PRAGMA temp_store = MEMORY;
    PRAGMA foreign_keys = ON;
    BEGIN EXCLUSIVE;
  `);
  const { user_version: version } = db.prepare('PRAGMA user_version').get();
  if (version > STEPS.length) throw new Error('its cards are of a newer version of the panel');
  for (const step of STEPS.slice(version)) db.exec(step);
  db.exec(`PRAGMA user_version = ${STEPS.length}`);
  db.prepare("INSERT OR IGNORE INTO about VALUES ('instance', ?)").run(instance);
  const { value: owner } = db.prepare("SELECT value FROM about WHERE name = 'instance'").get();
  if (owner !== instance) throw new Error('its cards are of another instance: each one needs its own folder');
  db.exec('COMMIT');
  return db;
}

const viewOf = ({ id, text, version, made_by, made_at, changed_by, changed_at }) => ({
  id,
  text,
  version,
  by: made_by,
  at: made_at,
  ...(changed_at && { changedBy: changed_by, changedAt: changed_at }),
});

export class Cards {
  #db;
  #log;
  #statements = new Map();
  /** By id: `{ id, name, version }`. In memory because every chat of the list has its labels. */
  #labels = new Map();
  /** Who has something written, by address: `{ name, labels }`. */
  #people = new Map();

  constructor({ folder, instance, people, log, maxBytes = MAX_BYTES }) {
    Object.assign(this, { people });
    this.#log = log;
    try {
      this.#db = openFile(folder, { instance, maxBytes, log });
    } catch (error) {
      const why =
        error.errcode === LOCKED ? 'another panel is using it' : (error.errstr ?? error.code ?? error.message);
      throw new Error(`DATA_DIR cannot be used: ${why}`);
    }
    for (const { id, name, version } of this.#all('SELECT * FROM labels')) this.#labels.set(id, { id, name, version });
    for (const { address, name, other, is_doubtful } of this.#all('SELECT * FROM people')) {
      this.#people.set(address, { name, labels: new Set() });
      people.restore(address, other, is_doubtful === 1);
    }
    for (const { address, label } of this.#all('SELECT * FROM labelled')) this.#people.get(address).labels.add(label);
    people.isKept = (address) => this.#people.has(address);
    people.onChange = (addresses) => this.#keepPairs(addresses);
  }

  close() {
    this.#db.close();
  }

  // ---- the file

  #statement(sql) {
    if (!this.#statements.has(sql)) this.#statements.set(sql, this.#db.prepare(sql));
    return this.#statements.get(sql);
  }

  #all(sql, ...values) {
    return this.#statement(sql).all(...values);
  }

  #get(sql, ...values) {
    return this.#statement(sql).get(...values);
  }

  #run(sql, ...values) {
    return this.#statement(sql).run(...values);
  }

  /** All of it, or nothing. What is in the memory changes after, so it never has what the file has not. */
  #write(work) {
    try {
      this.#db.exec('BEGIN');
      const result = work();
      this.#db.exec('COMMIT');
      return result;
    } catch (error) {
      try {
        this.#db.exec('ROLLBACK');
      } catch {
        // with some failures, as a full disk, it is already undone
      }
      if (error instanceof Refusal) throw error;
      this.#log(`a card was not written: ${error.errstr ?? error.code ?? error.name}`);
      throw new Refusal(503, 'notSaved');
    }
  }

  // ---- the people

  /** The address to write with. Its row has to be there before what is written. */
  #rowFor(address, name) {
    const main = this.people.mainOf(address);
    this.#run(
      `INSERT INTO people (address, name, other, is_doubtful) VALUES (?, ?, ?, ?)
       ON CONFLICT (address) DO UPDATE SET name = coalesce(excluded.name, name)`,
      main,
      name ?? null,
      this.people.otherOf(main) ?? null,
      Number(this.people.isDoubtful(main)),
    );
    return main;
  }

  #know(address, name) {
    const known = this.#people.get(address) ?? { labels: new Set() };
    this.#people.set(address, { ...known, name: name ?? known.name });
    return this.#people.get(address);
  }

  /** Who has nothing left is not kept: neither the name nor the number. */
  #sweep(addresses) {
    return addresses.filter(
      (address) =>
        this.#run(
          // Three times, and not `?1`, which the first versions of Node.js 22 do not take.
          `DELETE FROM people WHERE address = ?
             AND NOT EXISTS (SELECT 1 FROM notes WHERE address = ?)
             AND NOT EXISTS (SELECT 1 FROM labelled WHERE address = ?)`,
          address,
          address,
          address,
        ).changes > 0,
    );
  }

  /** Two addresses that are now the same person, or no longer. */
  #keepPairs(addresses) {
    const known = addresses.filter((address) => this.#people.has(address));
    if (!known.length) return;
    this.#quietly(() => {
      for (const address of known)
        this.#run(
          'UPDATE people SET other = ?, is_doubtful = ? WHERE address = ?',
          this.people.otherOf(address) ?? null,
          Number(this.people.isDoubtful(address)),
          address,
        );
    });
  }

  /** The name of today, for when the chat is no longer among the ones that the panel has. The next start tries again. */
  seeName(address, name) {
    for (const one of name ? this.people.addressesOf(address) : []) {
      const known = this.#people.get(one);
      if (!known || known.name === name) continue;
      this.#quietly(() => this.#run('UPDATE people SET name = ? WHERE address = ?', name, one));
      known.name = name;
    }
  }

  /** For what comes with the messages, which go on although it is not written. It is in the log. */
  #quietly(work) {
    try {
      this.#write(work);
    } catch {
      // already told
    }
  }

  nameOf(address) {
    const names = this.people.addressesOf(address).map((one) => this.#people.get(one)?.name);
    return names.find(Boolean);
  }

  /** The main address of everybody with something written. */
  addresses() {
    return new Set([...this.#people.keys()].map((address) => this.people.mainOf(address)));
  }

  /** Everything of a person, for ever. */
  forget(address) {
    const addresses = this.people.addressesOf(this.people.mainOf(address));
    this.#write(() => addresses.forEach((one) => this.#run('DELETE FROM people WHERE address = ?', one)));
    for (const one of addresses) this.#people.delete(one);
  }

  // ---- the labels

  labels() {
    const people = new Map([...this.#labels.keys()].map((id) => [id, new Set()]));
    for (const [address, { labels }] of this.#people)
      for (const id of labels) people.get(id).add(this.people.mainOf(address));
    return [...this.#labels.values()]
      .map((label) => ({ ...label, people: people.get(label.id).size }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /** The ids of the labels of a person, by any of the two addresses. */
  labelsOf(address) {
    return [...new Set(this.people.addressesOf(address).flatMap((one) => [...(this.#people.get(one)?.labels ?? [])]))];
  }

  #labelNamed(name) {
    const found = this.#get('SELECT id FROM labels WHERE plain = ?', plain(name));
    return found && this.#labels.get(found.id);
  }

  /** With a name that there is already, it is that one: two people can make the same one at once. */
  makeLabel(given) {
    const name = labelName(given);
    const known = this.#labelNamed(name);
    if (known) return known;
    if (this.#labels.size >= MAX_LABELS) throw new Refusal(409, 'tooManyLabels');
    const label = { id: randomBytes(12).toString('base64url'), name, version: 1 };
    this.#write(() => this.#run('INSERT INTO labels (id, name, plain) VALUES (?, ?, ?)', label.id, name, plain(name)));
    this.#labels.set(label.id, label);
    return label;
  }

  #label(id) {
    const label = this.#labels.get(id);
    if (!label) throw new Refusal(404, 'noLabel');
    return label;
  }

  renameLabel(id, { name: given, version }) {
    const label = this.#label(id);
    const name = labelName(given);
    if (name === label.name) return label;
    if (versionOf(version) !== label.version) throw new Refusal(409, 'changedBefore', undefined, { label });
    if ((this.#labelNamed(name) ?? label) !== label) throw new Refusal(409, 'labelExists');
    const next = { id, name, version: version + 1 };
    this.#write(() =>
      this.#run('UPDATE labels SET name = ?, plain = ?, version = ? WHERE id = ?', name, plain(name), next.version, id),
    );
    this.#labels.set(id, next);
    return next;
  }

  /** From everybody who had it. One that is no longer there is what was asked for. */
  deleteLabel(id, version) {
    const label = this.#labels.get(id);
    if (!label) return;
    if (versionOf(version) !== label.version) throw new Refusal(409, 'changedBefore', undefined, { label });
    const had = [...this.#people].filter(([, { labels }]) => labels.has(id)).map(([address]) => address);
    const left = this.#write(() => {
      this.#run('DELETE FROM labels WHERE id = ?', id);
      return this.#sweep(had);
    });
    this.#labels.delete(id);
    for (const address of had) this.#people.get(address).labels.delete(id);
    for (const address of left) this.#people.delete(address);
  }

  putLabel(address, id, name) {
    this.#label(id);
    const main = this.#write(() => {
      const row = this.#rowFor(address, name);
      this.#run('INSERT OR IGNORE INTO labelled (address, label) VALUES (?, ?)', row, id);
      return row;
    });
    this.#know(main, name).labels.add(id);
  }

  takeLabel(address, id) {
    const addresses = this.people.addressesOf(this.people.mainOf(address));
    const left = this.#write(() => {
      for (const one of addresses) this.#run('DELETE FROM labelled WHERE address = ? AND label = ?', one, id);
      return this.#sweep(addresses);
    });
    for (const one of addresses) this.#people.get(one)?.labels.delete(id);
    for (const one of left) this.#people.delete(one);
  }

  // ---- the notes

  /** The newest first. The two addresses are always two, so that it is the same question. */
  notesOf(address, cursor) {
    const [, at, id] = /^(\d{1,15})\.([\w-]{16,64})$/.exec(cursor ?? '') ?? [];
    if (cursor && !id) throw new Refusal(400, 'badRequest');
    const [one, other = one] = this.people.addressesOf(address);
    const rows = this.#all(
      `SELECT * FROM notes WHERE address IN (?, ?) AND (made_at, id) < (?, ?)
       ORDER BY made_at DESC, id DESC LIMIT ?`,
      one,
      other,
      at ? Number(at) : Number.MAX_SAFE_INTEGER,
      id ?? '',
      NOTES_PER_PAGE + 1,
    );
    const page = rows.slice(0, NOTES_PER_PAGE).map(viewOf);
    const last = page.at(-1);
    return { notes: page, next: rows.length > page.length ? `${last.at}.${last.id}` : null };
  }

  #note(address, id) {
    const found = this.#get('SELECT * FROM notes WHERE id = ?', id);
    return found && this.people.addressesOf(address).includes(found.address) ? found : undefined;
  }

  /** `id` is of whoever asks: the same one again, because the answer was lost, is not another note. */
  addNote(address, { id, text: given, by, name }) {
    if (typeof id !== 'string' || !NOTE_ID.test(id)) throw new Refusal(400, 'badRequest');
    const text = noteText(given);
    const known = this.#get('SELECT * FROM notes WHERE id = ?', id);
    if (known) {
      if (known.made_by !== by || !this.#note(address, id)) throw new Refusal(400, 'badRequest');
      return viewOf(known);
    }
    const [one, other = one] = this.people.addressesOf(address);
    const { count } = this.#get('SELECT count(*) AS count FROM notes WHERE address IN (?, ?)', one, other);
    if (count >= MAX_NOTES_PER_PERSON) throw new Refusal(409, 'tooManyNotes');
    const main = this.#write(() => {
      const row = this.#rowFor(address, name);
      this.#run(
        'INSERT INTO notes (id, address, text, made_by, made_at) VALUES (?, ?, ?, ?, ?)',
        id,
        row,
        text,
        by,
        Date.now(),
      );
      return row;
    });
    this.#know(main, name);
    return viewOf(this.#note(address, id));
  }

  /** Over the version that the person was reading. If there is another one, it is given back, and nothing changes. */
  changeNote(address, id, { text: given, version, by }) {
    const text = noteText(given);
    const known = this.#note(address, id);
    if (!known) throw new Refusal(404, 'noNote');
    if (known.text === text) return viewOf(known);
    if (versionOf(version) !== known.version)
      throw new Refusal(409, 'changedBefore', undefined, { note: viewOf(known) });
    this.#write(() =>
      this.#run(
        'UPDATE notes SET text = ?, version = version + 1, changed_by = ?, changed_at = ? WHERE id = ?',
        text,
        by,
        Date.now(),
        id,
      ),
    );
    return viewOf(this.#note(address, id));
  }

  /** One that is no longer there is what was asked for. @returns whether it was there */
  deleteNote(address, id, version) {
    const known = this.#note(address, id);
    // Of another person, it stays.
    if (!known && this.#get('SELECT id FROM notes WHERE id = ?', id)) throw new Refusal(404, 'noNote');
    if (!known) return false;
    if (versionOf(version) !== known.version)
      throw new Refusal(409, 'changedBefore', undefined, { note: viewOf(known) });
    const left = this.#write(() => {
      this.#run('DELETE FROM notes WHERE id = ?', id);
      return this.#sweep([known.address]);
    });
    for (const one of left) this.#people.delete(one);
    return true;
  }
}

function versionOf(value) {
  if (!Number.isSafeInteger(value) || value < 1) throw new Refusal(400, 'badRequest');
  return value;
}

/** As it was written. A text of SQLite ends at the first zero, and half a character is not text. */
function noteText(value) {
  if (typeof value !== 'string') throw new Refusal(400, 'badRequest');
  const text = hideKeys(value.replaceAll('\0', '').toWellFormed());
  if (!text.trim()) throw new Refusal(400, 'noText');
  if (text.length > MAX_NOTE) throw new Refusal(413, 'textTooLong');
  return text;
}

function labelName(value) {
  if (typeof value !== 'string') throw new Refusal(400, 'badRequest');
  const name = nameOf(value.toWellFormed());
  if (!name) throw new Refusal(400, 'noText');
  if (name.length > MAX_LABEL) throw new Refusal(400, 'labelTooLong');
  return name;
}
