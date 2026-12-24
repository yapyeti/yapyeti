import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';

const { server } = vi.hoisted(() => ({ server: {} as Record<string, any> }));
vi.mock('@api/server.module', () => server);

import { startBots } from '../support/bots';

afterEach(() => vi.restoreAllMocks());

const flow = { remoteJid: '2001@s.whatsapp.net', url: 'https://typebot.example', typebot: 'my-flow' };

function open() {
  const bots = startBots(server);
  bots.controllers.typebot.integrationEnabled = true;
  return { ...bots, typebot: bots.controllers.typebot };
}

it.each([false, true])('says that the flow did not start (goes on: %s)', async (startSession) => {
  const { typebot } = open();
  vi.spyOn(axios, 'post').mockRejectedValue(Object.assign(new Error('Not Found'), { response: { status: 404 } }));
  await expect(typebot.startBot({ instanceName: 'a' }, { ...flow, startSession })).rejects.toMatchObject({
    status: 400,
    message: expect.arrayContaining([expect.stringMatching(/did not start/)]),
  });
});

it('leaves no bot behind when the flow it was created for did not start, and keeps the one there was', async () => {
  const { typebot, db } = open();
  vi.spyOn(axios, 'post').mockRejectedValue(new Error('Not Found'));
  const start = () => typebot.startBot({ instanceName: 'a' }, { ...flow, startSession: true });

  await expect(start()).rejects.toMatchObject({ status: 400 });
  expect(db.typebot.rows).toEqual([]);
  db.typebot.rows.push({ id: 'mine', instanceId: 'id-a', enabled: true, url: flow.url, typebot: flow.typebot });
  await expect(start()).rejects.toMatchObject({ status: 400 });
  expect(db.typebot.rows).toHaveLength(1);
});

it('keeps the bot that another start is using', async () => {
  const { typebot, db, sessions } = open();
  vi.spyOn(axios, 'post').mockImplementation(async () => {
    sessions.rows.push({ id: 'other', instanceId: 'id-a', remoteJid: '2002@s.whatsapp.net', botId: db.typebot.rows[0].id });
    throw new Error('Too Many Requests');
  });
  await expect(typebot.startBot({ instanceName: 'a' }, { ...flow, startSession: true })).rejects.toMatchObject({ status: 400 });
  expect(db.typebot.rows).toHaveLength(1);
});

const text = (words: string) => ({ id: words, type: 'text', content: { richText: [{ children: [{ text: words }] }] } });
const image = { id: 'image', type: 'image', content: { url: 'https://files.example/too-big.png' } };
const refusal = { status: 400, message: ['too big'] };

it.each(['WHATSAPP-BUSINESS', 'EVOHUB'])('goes on with the flow when %s refuses one message', async (integration) => {
  const { typebot, waInstance, sent, sessions } = open();
  Object.assign(waInstance, { integration });
  waInstance.mediaMessage.mockRejectedValue(refusal);
  waInstance.textMessage.mockRejectedValueOnce(refusal);
  const messages = [text('long'), image, text('one'), text('two')];
  vi.spyOn(axios, 'post').mockResolvedValue({ data: { sessionId: 's', messages, input: { type: 'text input' } } });

  await typebot.startBot({ instanceName: 'a' }, { ...flow, startSession: true });
  expect(sent).toEqual(['one', 'two']);
  expect(sessions.rows).toMatchObject([{ status: 'opened', awaitUser: true }]);
});

it.each(['EVOLUTION', 'WHATSAPP-BAILEYS'])('in %s, what fails ends the flow', async (integration) => {
  const { typebot, waInstance, sent } = open();
  Object.assign(waInstance, { integration });
  waInstance.textMessage.mockRejectedValueOnce(refusal);
  vi.spyOn(axios, 'post').mockResolvedValue({ data: { sessionId: 's', messages: [text('one'), text('two')] } });
  await typebot.startBot({ instanceName: 'a' }, { ...flow, startSession: true }).catch(() => undefined);
  expect(sent).toEqual([]);
});

it.each([false, true])('answers as before when it starts (goes on: %s)', async (startSession) => {
  const { typebot } = open();
  vi.spyOn(axios, 'post').mockResolvedValue({ data: { sessionId: 's', messages: [] } });
  expect(await typebot.startBot({ instanceName: 'a' }, { ...flow, startSession })).toMatchObject({
    typebot: { typebot: { remoteJid: flow.remoteJid, typebot: 'my-flow' } },
  });
});
