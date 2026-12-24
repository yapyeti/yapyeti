import { ChildProcess, spawn } from 'child_process';
import { once } from 'events';
import { createServer } from 'http';
import type { AddressInfo } from 'net';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

import { API_PORT, GLOBAL_API_KEY } from './env';
import { apiEnv, waitForHttp } from './global-setup';

// What a server gives to whoever runs it, and to the address that gets its errors. It has a name of its own, so that it
// does not load the instances of the other one.
const PORT = API_PORT + 3;
const API = `http://127.0.0.1:${PORT}`;
const notices: any[] = [];
let output = '';
let api: ChildProcess;

const receiver = createServer(async (req, res) => {
  let body = '';
  for await (const part of req) body += part;
  notices.push({ headers: req.headers, body });
  res.end();
});

beforeAll(async () => {
  receiver.listen(0, '127.0.0.1');
  await once(receiver, 'listening');
  const env = {
    ...apiEnv(),
    SERVER_PORT: String(PORT),
    SERVER_URL: API,
    DATABASE_CONNECTION_CLIENT_NAME: 'server-output',
    CACHE_REDIS_PREFIX_KEY: 'server-output',
    LOG_LEVEL: 'ERROR',
    WEBHOOK_EVENTS_ERRORS: 'true',
    WEBHOOK_EVENTS_ERRORS_WEBHOOK: `http://127.0.0.1:${(receiver.address() as AddressInfo).port}/errors`,
  };
  api = spawn(process.execPath, ['dist/main.js'], { env, stdio: ['ignore', 'pipe', 'inherit'] });
  api.stdout.on('data', (data) => (output += data));
  await waitForHttp(`${API}/`, api, 120_000);
});

afterAll(async () => {
  if (api?.exitCode === null) {
    api.kill('SIGTERM');
    await once(api, 'exit');
  }
  receiver.close();
});

it('says at start that the system uses Evolution API, also when only the errors are logged', () => {
  expect(output).toMatch(/^YapYeti v\d+\.\d+\.\d+\. This system uses Evolution API\.$/m);
});

it('the errors webhook gets the error, and no key of the server', async () => {
  const response = await fetch(`${API}/instance/connectionState/nobody`, { headers: { apikey: GLOBAL_API_KEY } });
  expect(response.status).toBe(404);
  await vi.waitFor(() => expect(notices).toHaveLength(1), 10_000);

  const [{ headers, body }] = notices;
  expect(JSON.parse(body)).toMatchObject({ event: 'error', data: { status: 404 }, server_url: API });
  expect(JSON.stringify(headers) + body).not.toContain(GLOBAL_API_KEY);
  expect(body).not.toMatch(/api_?key/i);
  expect(output).not.toContain(GLOBAL_API_KEY);
});

it('the log says the status and the kind of an error, and only the webhook gets its message', async () => {
  const phone = '15550100001';
  const response = await fetch(`${API}/instance/connectionState/${phone}`, { headers: { apikey: GLOBAL_API_KEY } });
  expect(response.status).toBe(404);
  await vi.waitFor(() => expect(notices.some(({ body }) => body.includes(phone))).toBe(true), 10_000);

  // First: with the whole notice in the log, this is what must fail.
  expect(output).not.toContain(phone);
  expect(output).toMatch(/status: \S*404\S*,\s+error: \S*'Not Found'/);
});
