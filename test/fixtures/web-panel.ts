import { ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { vi } from 'vitest';

import { INSTANCE, KEY } from '../support/simulated-yapyeti.mts';

/** Runs the web panel as in production, between a simulated API of YapYeti and simulated pages. */

export * from '../support/simulated-yapyeti.mts';

export const PASSWORD = 'password-only-for-tests';
export const ORIGIN = 'https://panel.example.test';

const usersFile = join(process.cwd(), 'tools/web-panel/users.mjs');
export const usersOf = async (names: string[]): Promise<string> => {
  const { userLine } = await import(usersFile);
  return (await Promise.all(names.map((name) => userLine(name, PASSWORD)))).join(',');
};
/** `ana` is the owner. */
const users = usersOf(['ana', 'leo']);

export interface Panel {
  url: string;
  logs: string[];
  child: ChildProcess;
  stop(): Promise<void>;
}

/** With `DATA_DIR` it is of whoever starts it, to start another panel with the same cards. */
export const cardsFolder = () => mkdtempSync(join(tmpdir(), 'web-panel-cards-'));

export async function startPanel(env: Record<string, string> = {}): Promise<Panel> {
  const args = ['--import', './test/support/sdk-from-source.mjs', 'tools/web-panel/panel.mjs'];
  const folder = env.DATA_DIR ?? cardsFolder();
  const child = spawn(process.execPath, args, {
    env: {
      DATA_DIR: folder,
      PATH: process.env.PATH,
      INSTANCE,
      INSTANCE_KEY: KEY,
      PANEL_USERS: await users,
      PANEL_OWNERS: 'ana',
      PANEL_URL: ORIGIN,
      TRUST_PROXY: 'false',
      POLL_SECONDS: '0.1',
      PORT: '0',
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (!env.DATA_DIR) child.once('exit', () => rmSync(folder, { recursive: true, force: true }));
  const logs: string[] = [];
  createInterface({ input: child.stderr }).on('line', (line) => logs.push(line));
  const lines = createInterface({ input: child.stdout });
  await new Promise<void>((resolve, reject) => {
    child.once('close', (code) => reject(new Error(`It did not start (${code}): ${logs.join('\n')}`)));
    lines.on('line', (line) => {
      logs.push(line);
      if (line.includes('panel on port')) resolve();
    });
  });
  const [, port] = /panel on port (\d+)/.exec(logs.join('\n'));
  const stop = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill();
    // It waits for the sends that are on their way, which a test can leave without an answer.
    const last = setTimeout(() => child.kill('SIGKILL'), 3_000);
    await once(child, 'exit');
    clearTimeout(last);
  };
  return { url: `http://127.0.0.1:${port}`, logs, child, stop };
}

export const eventually = <T>(test: () => T | Promise<T>, timeout = 10_000) =>
  vi.waitFor(test, { timeout, interval: 10 });

/** Somebody with a browser: their cookie, and the events of an open page. */
export class Person {
  cookie = '';
  readonly events: { type: string; data: any }[] = [];
  /** All that was said to this person, as it came. */
  said = '';
  isOver = false;
  private readonly leaving = new AbortController();

  constructor(readonly panel: Panel) {}

  ask(
    path: string,
    { method, body, headers }: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
  ) {
    const how = method ?? (body === undefined ? 'GET' : 'POST');
    return fetch(`${this.panel.url}/api/${path}`, {
      method: how,
      headers: { cookie: this.cookie, ...(how !== 'GET' && { origin: ORIGIN }), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: this.leaving.signal,
    });
  }

  /** The answer, with its status. */
  async get(path: string, options: Parameters<Person['ask']>[1] = {}): Promise<any> {
    const res = await this.ask(path, options);
    const text = await res.text();
    this.said += `${JSON.stringify([...res.headers])}${text}\n`;
    return { status: res.status, ...JSON.parse(text) };
  }

  async signIn(user = 'ana') {
    const res = await this.ask('login', { body: { user, password: PASSWORD } });
    if (res.status !== 200) throw new Error(`login: ${res.status}`);
    this.cookie = res.headers.get('set-cookie').split(';')[0];
    return this;
  }

  /** Opens a page, and waits until it misses nothing. */
  async open() {
    const res = await this.ask('events');
    if (res.status !== 200) throw new Error(`events: ${res.status}`);
    void this.listen(res);
    await this.event('ready');
    return this;
  }

  private async listen(res: Response) {
    let waiting = '';
    try {
      for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
        this.said += chunk;
        const parts = (waiting + chunk).split('\n\n');
        waiting = parts.pop();
        for (const part of parts) {
          const [, type, data] = /^event: (\w+)\ndata: ([^\r\n]*)$/.exec(part);
          this.events.push({ type, data: JSON.parse(data) });
        }
      }
    } catch {
      // the page was closed, or cut
    }
    this.isOver = true;
  }

  of(type: string) {
    return this.events.filter((event) => event.type === type).map(({ data }) => data);
  }

  /** The first event of a type that passes the test, also if it came before. */
  async event(type: string, test: (data: any) => boolean = () => true) {
    return eventually(() => {
      const found = this.of(type).find(test);
      if (!found) throw new Error(`No "${type}" among ${JSON.stringify(this.events).slice(0, 2_000)}`);
      return found;
    });
  }

  /** The id of the chat with this name. */
  async chat(name = 'Ana'): Promise<string> {
    const { chats } = await this.get('chats');
    return chats.find((chat: any) => chat.name === name).id;
  }

  leave() {
    this.leaving.abort();
  }
}
