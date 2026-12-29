import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ANA, ANA_HIDDEN } from '../fixtures/web-panel';

// What the web panel does and nobody sees from outside: when it stops reading, and how much it writes.

const from = (name: string) => import(join(process.cwd(), 'tools/web-panel', name));
const SECOND = 1_000;

let folder: string;
let cards: any;
const logs: string[] = [];

async function open(more = {}) {
  const [{ Cards }, { People }] = await Promise.all([from('cards.mjs'), from('people.mjs')]);
  const log = (line: string) => logs.push(line);
  return (cards = new Cards({ folder, instance: 'support', people: new People(), log, ...more }));
}

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'web-panel-inside-'));
  logs.length = 0;
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  cards.close();
  rmSync(folder, { recursive: true, force: true });
});

describe('the file of the cards of the web panel', () => {
  const write = (id: string, text: string) => cards.addNote(ANA, { id: id.padEnd(16, '-'), text, by: 'ana' });

  it('has a size that it does not pass, so that nobody fills the disk, and there is room again after deleting', async () => {
    const maxBytes = 200_000;
    await open({ maxBytes });
    const fill = () => {
      for (let i = 0; i < 100; i++) write(`note-${i}`, 'x'.repeat(10_000));
    };
    expect(fill).toThrow(expect.objectContaining({ status: 503, code: 'notSaved' }));
    expect(statSync(join(folder, 'cards.sqlite')).size).toBeLessThanOrEqual(maxBytes);
    expect(logs.join()).toMatch(/a card was not written/);
    const { notes } = cards.notesOf(ANA);
    expect(notes.length).toBeGreaterThan(10);
    expect(cards.deleteNote(ANA, notes[0].id, 1)).toBe(true);
    expect(write('after', 'There is room again')).toMatchObject({ version: 1 });
  });
});

describe('the chats of the web panel', () => {
  const line = (address: string, name: string, at: number) => ({
    address,
    name,
    unread: 0,
    last: { id: `m-${address}`, address, at, type: 'text', text: 'hello', isMine: true },
  });
  /** What the panel asks YapYeti for. */
  const yapyeti = {
    connection: async () => 'connected',
    isStopped: async () => false,
    history: async () => ({ isArriving: true }),
    account: async (): Promise<undefined> => undefined,
    newest: vi.fn(),
    chats: vi.fn(),
  };
  const told: string[] = [];
  const page = { write: (event: string) => told.push(event) };
  const reloads = () => told.filter((type) => type === 'reload').length;
  let inbox: any;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    told.length = 0;
    await open();
    const { Inbox } = await from('inbox.mjs');
    yapyeti.newest.mockReset().mockResolvedValue({ rows: [], others: [], total: 0, read: 0 });
    yapyeti.chats.mockReset().mockResolvedValue({ rows: [], read: 0, oldest: 0 });
    inbox = new Inbox(yapyeti, { cards, pollMs: 1, encode: (type: string) => type, log: () => {} });
  });
  afterEach(() => inbox.leave(page));

  /** Lets the panel look a few times more. */
  async function looks() {
    const { length } = yapyeti.newest.mock.calls;
    await vi.waitFor(() => expect(yapyeti.newest.mock.calls.length).toBeGreaterThan(length + 5), { interval: 1 });
  }
  const wait = async (ms: number) => {
    vi.setSystemTime(Date.now() + ms);
    await looks();
  };

  it('are not read any more for somebody who went away', async () => {
    const gone = new AbortController();
    yapyeti.chats.mockImplementation(async (skip: number, take: number) => {
      if (yapyeti.chats.mock.calls.length === 3) gone.abort();
      return { rows: [line(`1555${skip}@s.whatsapp.net`, 'Bea', 9_000 - skip)], read: take, oldest: 9_000 - skip };
    });
    await expect(inbox.list({ query: 'nobody', signal: gone.signal })).rejects.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(yapyeti.chats).toHaveBeenCalledTimes(3);
  });

  it('are not started again each few seconds while somebody waits for them, as with many old ones coming', async () => {
    let total = 0;
    // Each time there are more, with an earlier date.
    yapyeti.newest.mockImplementation(async () => ({ rows: [], others: [], total: ++total, read: 0 }));
    inbox.enter(page);
    await vi.waitFor(() => expect(reloads()).toBe(1));
    let answer = (_: unknown) => {};
    yapyeti.chats.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const waiting = inbox.list({ query: 'ana' });
    await wait(20 * SECOND);
    expect(reloads()).toBe(1);
    // But not without end either: the other pages wait for it.
    await wait(41 * SECOND);
    expect(reloads()).toBe(2);
    yapyeti.chats.mockResolvedValue({ rows: [line(ANA, 'Ana', 10)], read: 1, oldest: 10 });
    answer({ rows: [], read: 0, oldest: 0 });
    expect((await waiting).chats).toMatchObject([{ name: 'Ana' }]);
    await wait(20 * SECOND);
    expect(reloads()).toBe(3);
  });

  it('ask WhatsApp once for the other address, and only of who has nothing here, again', async () => {
    // YapYeti says the same when there is none and when it could not look.
    const hiddenAddressOf = vi.fn().mockResolvedValue(undefined);
    // As while the list is read again.
    let rows: object[] = [line(ANA, 'Ana', 10).last];
    Object.assign(yapyeti, {
      hiddenAddressOf,
      messagesOf: async () => ({ rows, read: rows.length, oldest: 10 }),
      chatOf: async () => undefined,
    });
    const id = inbox.idOf(ANA);
    const open = async () => {
      vi.setSystemTime(Date.now() + 11 * SECOND);
      for (let i = 0; i < 3; i++) await inbox.messages(id);
    };
    for (let i = 0; i < 3; i++) await open();
    expect(hiddenAddressOf).toHaveBeenCalledTimes(1);

    rows = [];
    await open();
    expect(hiddenAddressOf).toHaveBeenCalledTimes(2);
    expect(await inbox.isThere(id)).toBe(false);
    expect(hiddenAddressOf).toHaveBeenCalledTimes(3);
  });

  it('of a person with a name in each address do not write in the file each time that they are read', async () => {
    for (const address of [ANA, ANA_HIDDEN])
      cards.addNote(address, { id: `note-of-${address}`.replace(/[^\w-]/g, '-'), text: 'x', by: 'ana', name: 'Ana' });
    cards.people.join(ANA, ANA_HIDDEN);
    yapyeti.chats.mockResolvedValue({
      rows: [line(ANA, 'Ana María', 20), line(ANA_HIDDEN, 'Ana M', 10)],
      read: 2,
      oldest: 10,
    });
    inbox.enter(page);
    await vi.waitFor(() => expect(cards.nameOf(ANA)).toBe('Ana María'));
    const writes = vi.spyOn(DatabaseSync.prototype, 'exec');
    const { length } = yapyeti.chats.mock.calls;
    for (let i = 0; i < 3; i++) await wait(61 * SECOND);
    expect(yapyeti.chats.mock.calls.length).toBeGreaterThan(length + 1);
    expect(writes).not.toHaveBeenCalled();
    expect((await inbox.list({})).chats).toMatchObject([{ name: 'Ana María' }]);
  });
});
