import { join } from 'node:path';
import { vi } from 'vitest';

import { SmallDocument } from '../support/small-dom';

/** The page of the web panel without a browser, in front of a service that answers what each test says. */

export const from = (name: string) => import(join(process.cwd(), 'tools/web-panel/page', name));
const PAINTERS = [
  ...['login', 'crown', 'notices', 'filters', 'rows', 'head', 'log', 'compose', 'call', 'card', 'empty', 'page'],
];

export type Asked = { method: string; path: string; body: any };
export type Answer = { status?: number; body?: unknown };

export const ANA = { id: 'c1', name: 'Ana', number: '15550001001', isGroup: false, unread: 0, at: 1_000, last: null };
export const BEA = { ...ANA, id: 'c2', name: 'Bea', number: '15550001002' };

/** A tab with the page. */
export async function openPage() {
  const asked: Asked[] = [];
  let onMessage = (_: { data: unknown }) => {};
  const events = new Map<string, (event: { data?: string }) => void>();
  /** By method and path. What is not here fails as a network that is down. */
  const answers: Record<string, (asked: Asked) => Answer | Promise<Answer>> = {
    'GET about': () => ({ body: {} }),
    'GET chats': () => ({ body: { chats: [ANA], next: null } }),
    'GET sends': () => ({ body: { sends: [] } }),
    'GET labels': () => ({ body: { labels: [] } }),
    // Nobody else, among all the chats that the service knows.
    'POST search': () => ({ body: { chats: [], next: null } }),
  };
  const document = new SmallDocument();
  // The field of the messages is always there.
  const field = document.createElement('textarea');
  field.dataset.key = 'write';
  document.body.append(field);

  vi.resetModules();
  vi.stubGlobal('localStorage', { getItem: () => 'en' });
  vi.stubGlobal('CSS', { escape: String });
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  vi.stubGlobal('history', { pushState() {}, replaceState() {} });
  vi.stubGlobal('addEventListener', () => {});
  vi.stubGlobal('document', document);
  vi.stubGlobal(
    'BroadcastChannel',
    class {
      postMessage() {}
      addEventListener(_: string, listener: typeof onMessage) {
        onMessage = listener;
      }
    },
  );
  vi.stubGlobal(
    'EventSource',
    class {
      constructor() {
        events.clear();
      }
      addEventListener(type: string, listener: (event: { data?: string }) => void) {
        events.set(type, listener);
      }
      close() {}
    },
  );
  vi.stubGlobal('fetch', async (url: string, { method, body }: { method: string; body?: string }) => {
    const one = { method, path: url.replace('/api/', ''), body: body && JSON.parse(body) };
    asked.push(one);
    const answer = answers[`${method} ${one.path}`];
    if (!answer) throw new TypeError('Failed to fetch');
    const { status = 200, body: said = {} } = await answer(one);
    return new Response(JSON.stringify(said), { status });
  });

  const { register, state } = await from('store.js');
  register(Object.fromEntries(PAINTERS.map((name) => [name, () => {}])));
  const { signIn } = await from('session.js');
  const { apply, loadAll, loadMoreFound, openConversation, searchSoon } = await from('load.js');
  const noting = await from('noting.js');
  const { send, sendAgain } = await from('sending.js');
  const { isClash, unsentChats, viewOfSend } = await from('changes.js');
  return {
    /** Paints the card from now on, and gives back the part of the document where it is. */
    async showCard() {
      const { paintCard } = await from('card.js');
      register({ card: paintCard });
      return document.getElementById('card');
    },
    byKey: (key: string) => document.querySelector(`[data-key="${key}"]`),
    noting,
    loadMoreFound,
    openConversation,
    searchSoon,
    isClash,
    answers,
    state,
    apply,
    loadAll,
    send,
    sendAgain,
    unsentChats,
    viewOfSend,
    asked: (method: string, path: string) => asked.filter((one) => one.method === method && one.path === path),
    signIn(user: string) {
      answers['POST login'] = () => ({ body: { user, role: 'team' } });
      return signIn(user, 'a password');
    },
    /** What the service says to every page. */
    event: (type: string, data: unknown = {}) => events.get(type)({ data: JSON.stringify(data) }),
    document,
    register,
    /** What another tab of the same browser says. */
    hear: (data: unknown) => onMessage({ data }),
  };
}
