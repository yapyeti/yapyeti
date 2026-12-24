import { once } from 'node:events';
import { createServer } from 'node:http';
import { type AddressInfo } from 'node:net';
import { format } from 'node:util';

import { onUnexpectedError } from '@config/error.config';
import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';

const secret = ['never', 'in', 'the', 'log'].join('-');

afterEach(() => void vi.restoreAllMocks());

it.each(['unhandledRejection', 'uncaughtException'] as const)(
  'the log of an %s says the reason, without the request that failed',
  async (name) => {
    const handlers: Record<string, (...args: unknown[]) => void> = {};
    const on = vi.spyOn(process, 'on').mockImplementation(((event: string, handler: any) => {
      handlers[event] = handler;
      return process;
    }) as any);
    onUnexpectedError();
    on.mockRestore();

    const server = createServer((_req, res) => res.writeHead(500).end()).listen(0, '127.0.0.1');
    await once(server, 'listening');
    const failed = axios.post(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, { api_key: secret });
    const error = await failed.catch((reason) => reason);
    server.close();

    const query = new Error(`\nInvalid \`prisma.message.create()\` invocation:\n\n{ data: "${secret}" }\n\nTimed out`);

    let logged = '';
    vi.spyOn(console, 'log').mockImplementation((...args) => void (logged += `${format(...args)}\n`));
    for (const reason of [error, query]) {
      const rejected = Promise.reject(reason);
      rejected.catch(() => undefined);
      handlers[name](reason, name === 'unhandledRejection' ? rejected : name);
    }

    expect(logged).toContain('500');
    expect(logged).toContain('Timed out');
    expect(logged).not.toContain(secret);
  },
);
