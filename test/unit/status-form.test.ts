import express from 'express';
import { type AddressInfo } from 'node:net';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const { server: api } = vi.hoisted(() => ({ server: {} as Record<string, any> }));
vi.mock('@api/server.module', () => api);

import { SendMessageController } from '@api/controllers/sendMessage.controller';
import { BaileysStartupService } from '@api/integrations/channel/whatsapp/whatsapp.baileys.service';
import { MessageRouter } from '@api/routes/sendMessage.router';

const FILE = Buffer.from('a picture');
const statusMessage = vi.fn();
api.sendMessageController = new SendMessageController({ waInstances: { support: { statusMessage } } } as any);
const PEOPLE = ['2001@s.whatsapp.net', '7001@lid'];
let server: any;
let url: string;

beforeEach(async () => {
  statusMessage.mockReset().mockResolvedValue({ key: {} });
  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use('/message', new MessageRouter().router);
  app.use((error: any, _req: any, res: any, _next: any) => void res.status(error.status ?? 500).json(error));
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/message/sendStatus/support`;
});
afterEach(() => server.close());

async function publish(fields: [string, string][]) {
  const body = new FormData();
  for (const [name, value] of fields) body.append(name, value);
  body.append('file', new Blob([FILE]), 'a.png');
  return fetch(url, { method: 'POST', body });
}

it.each<[string, [string, string][], object]>([
  ['one person', [['statusJidList', PEOPLE[0]]], { statusJidList: [PEOPLE[0]] }],
  ['the field repeated', PEOPLE.map((person) => ['statusJidList', person]), { statusJidList: PEOPLE }],
  ['several in a field', [['statusJidList', PEOPLE.join(', ')]], { statusJidList: PEOPLE }],
  ['all the contacts', [['allContacts', 'true'], ['statusJidList', '']], { allContacts: true }],
])('a file that is uploaded goes to %s', async (_case, fields, expected) => {
  const res = await publish([['type', 'image'], ['caption', ''], ...fields]);
  expect(res.status, await res.text()).toBe(201);
  const [data, file] = statusMessage.mock.calls[0];
  expect(data).toEqual({ type: 'image', content: undefined, ...expected });
  expect(file.buffer).toEqual(FILE);
});

it('still refuses what is not valid', async () => {
  expect((await publish([['type', 'image'], ['allContacts', 'perhaps']])).status).toBe(400);
  expect((await publish([['type', 'image'], ['statusJidList', 'nobody']])).status).toBe(400);
  expect(statusMessage).not.toHaveBeenCalled();
});

it('refuses a list that is too long without comparing them all', async () => {
  const people = Array.from({ length: 100_000 }, (_, i) => `${i}`);
  expect((await publish([['type', 'image'], ['statusJidList', people.join(',')]])).status).toBe(400);
  const body = JSON.stringify({ type: 'text', content: 'hi', statusJidList: people });
  expect((await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body })).status).toBe(400);
  expect(statusMessage).not.toHaveBeenCalled();
}, 4_000);

it('the channel sends the file, and finds the people by their number', async () => {
  const service: any = Object.assign(Object.create(BaileysStartupService.prototype), {
    downloadMediaBuffer: vi.fn(async () => Buffer.from('downloaded')),
    sendMessageWithTyping: async (_jid: string, message: object) => message,
  });
  const statusJidList = ['2001', ...PEOPLE.slice(1), '120363000000000001@g.us'];
  const list = [...PEOPLE, '120363000000000001@g.us'];

  const { status } = await service.statusMessage({ type: 'image', statusJidList }, { buffer: FILE });
  expect(status).toMatchObject({ content: { image: FILE }, option: { statusJidList: list } });

  const byUrl = await service.statusMessage({ type: 'video', content: 'https://example.com/a.mp4', statusJidList });
  expect(byUrl.status.content.video).toEqual(Buffer.from('downloaded'));
  await expect(service.statusMessage({ type: 'video', content: 'not a file', statusJidList })).rejects.toMatchObject({
    status: 400,
  });
});

it('takes the first of the fonts', async () => {
  const service: any = Object.create(BaileysStartupService.prototype);
  const status = { type: 'text', content: 'hi', backgroundColor: '#000000', statusJidList: PEOPLE };
  expect((await service.formatStatusMessage({ ...status, font: 0 })).option.font).toBe(0);
  await expect(service.formatStatusMessage(status)).rejects.toMatchObject({ status: 400 });
});
