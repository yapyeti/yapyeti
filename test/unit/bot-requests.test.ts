import { validate } from 'jsonschema';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { server } = vi.hoisted(() => ({ server: {} as Record<string, any> }));
vi.mock('@api/server.module', () => server);

import * as schemas from '@validate/validate.schema';

import { BOT_NAMES, BotName, BOTS, startBots } from '../support/bots';

afterEach(() => vi.restoreAllMocks());

/** What the seven bots do with a request, over their real controllers. */
function open(name: BotName) {
  const bots = startBots(server);
  const controller = bots.controllers[name];
  controller.integrationEnabled = true;
  return { ...bots, controller, table: bots.db[BOTS[name].bots].rows, settings: bots.db[BOTS[name].settings].rows };
}

const a = { instanceName: 'a' };
/** `fallbackId` in the validator of each bot. */
const oldName = (name: BotName) =>
  Object.keys((schemas as any)[`${name}SettingSchema`].properties).find((field) => field.endsWith('IdFallback'));

describe.each(BOT_NAMES)('%s', (name) => {
  const column = BOTS[name].fallback;

  it('takes the fallback bot by its two names, and empty takes it away', async () => {
    const { controller, add, settings } = open(name);
    add(name, { id: 'one' });
    add(name, { id: 'two' });

    expect(oldName(name)).toBeDefined();
    await controller.settings(a, { [oldName(name)]: 'one' });
    expect(settings[0][column]).toBe('one');
    await controller.settings(a, { fallbackId: 'two', [oldName(name)]: 'one' });
    expect(settings[0][column]).toBe('two');
    await controller.settings(a, { expire: 5 });
    expect(settings[0][column]).toBe('two');
    // Nobody read the old name before: templates that always send it empty do not take the bot away.
    await controller.settings(a, { [oldName(name)]: '' });
    expect(settings[0][column]).toBe('two');
    await controller.settings(a, { fallbackId: '' });
    expect(settings[0][column]).toBeNull();
  });

  it('does not ask for a message that only Typebot sends', () => {
    const { required, properties } = (schemas as any)[`${name}SettingSchema`];
    expect(properties).toHaveProperty('unknownMessage');
    expect(required).not.toContain('unknownMessage');
    expect(validate({ unknownMessage: '' }, { ...(schemas as any)[`${name}SettingSchema`], required: [] }).valid).toBe(true);
  });

  it('says that the fallback bot is not of this instance', async () => {
    const { controller, add } = open(name);
    add(name, { id: 'other', instanceId: 'id-b' });
    await expect(controller.settings(a, { fallbackId: 'other' })).rejects.toMatchObject({ status: 400 });
  });

  it('saves the rest when only the old name brings a bot that is gone', async () => {
    const { controller, add, settings } = open(name);
    add(name, { id: 'one' });
    await controller.settings(a, { fallbackId: 'one' });
    await controller.settings(a, { [oldName(name)]: 'gone', expire: 7 });
    expect(settings[0]).toMatchObject({ [column]: 'one', expire: 7 });
  });

  it('takes the fallback bot in the first settings, together with the key', async () => {
    const { controller, add, settings } = open(name);
    add(name, { id: 'one' });
    settings.length = 0;
    const key = name === 'openai' ? { openaiCredsId: 'creds' } : {};
    await controller.settings(a, { fallbackId: 'one', expire: 5, ...key });
    await controller.settings(a, { fallbackId: 'one', expire: 6, ...key });
    expect(settings).toEqual([expect.objectContaining({ instanceId: 'id-a', [column]: 'one', expire: 6, ...key })]);
  });
});

it('n8n takes a bot without a password, also when it says it with null', () => {
  const bot = { enabled: true, triggerType: 'none', webhookUrl: 'https://n8n.example/one', basicAuthPass: null };
  expect(validate(bot, (schemas as any).n8nSchema).errors).toEqual([]);
});

it('n8n takes the password by its two names', async () => {
  const { controller, table } = open('n8n');
  const bot = { enabled: true, triggerType: 'none', webhookUrl: 'https://n8n.example/one', basicAuthUser: 'user' };

  const { id } = await controller.createBot(a, { ...bot, basicAuthPassword: 'old name' });
  expect(table[0].basicAuthPass).toBe('old name');
  await controller.updateBot(a, id, { ...bot, basicAuthPass: 'new name', basicAuthPassword: 'old name' });
  expect(table[0].basicAuthPass).toBe('new name');
  await controller.updateBot(a, id, { ...bot, basicAuthPassword: 'old name' });
  expect(table[0].basicAuthPass).toBe('old name');
});

it('n8n takes the password away with null, and only then', async () => {
  const { controller, table } = open('n8n');
  const bot = { enabled: true, triggerType: 'none', webhookUrl: 'https://n8n.example/one', basicAuthUser: 'user' };

  const { id } = await controller.createBot(a, { ...bot, basicAuthPass: 'secret' });
  await controller.updateBot(a, id, bot);
  expect(table[0].basicAuthPass).toBe('secret');
  // One without a password is another bot.
  await controller.createBot(a, { ...bot, basicAuthPass: null });
  expect(table.map((row: any) => row.basicAuthPass)).toEqual(['secret', null]);

  await controller.updateBot(a, id, { ...bot, webhookUrl: 'https://n8n.example/two', basicAuthPass: null });
  expect(table[0].basicAuthPass).toBeNull();
});

describe.each(BOT_NAMES)('%s says what is wrong with a bot', (name) => {
  const why = (message: RegExp) => ({ status: 400, message: [expect.stringMatching(message)] });
  const { bot } = BOTS[name];
  // Each one with an address of its own: two equal bots are another error.
  const other = Object.fromEntries(Object.entries(bot).map(([field, value]) => [field, /url|^model/i.test(field) ? `${value}/2` : value]));
  const complete = { enabled: true, maxTokens: 10, ...bot };

  it.each([
    ['a keyword without its operator', { triggerType: 'keyword', triggerValue: 'help' }, /operator and value/],
    ['a keyword without its value', { triggerType: 'keyword', triggerOperator: 'equals' }, /operator and value/],
    ['a condition without its value', { triggerType: 'advanced' }, /value is required/],
  ])('%s', async (_case, trigger, message) => {
    const { controller, add, table, settings } = open(name);
    await expect(controller.createBot(a, { ...complete, ...trigger })).rejects.toMatchObject(why(message));
    expect([table, settings]).toEqual([[], []]);

    add(name);
    await expect(controller.updateBot(a, `${name}-bot`, { ...complete, ...trigger })).rejects.toMatchObject(why(message));
  });

  it.each([
    ['the same trigger', { triggerType: 'keyword', triggerOperator: 'equals', triggerValue: 'help' }, /already exists/],
    ['the same condition', { triggerType: 'advanced', triggerValue: 'text == "help"' }, /already exists/],
    ['two that take everything', { triggerType: 'all' }, /"All" trigger/],
  ])('%s', async (_case, trigger, message) => {
    const { controller, table, settings } = open(name);
    await controller.createBot(a, { ...complete, ...trigger });
    settings.length = 0;
    await expect(controller.createBot(a, { ...complete, ...other, ...trigger })).rejects.toMatchObject(why(message));
    expect(table).toHaveLength(1);
    expect(settings).toEqual([]);

    const { id } = await controller.createBot(a, { ...complete, ...other, triggerType: 'none' });
    await expect(controller.updateBot(a, id, { ...complete, ...other, ...trigger })).rejects.toMatchObject(why(message));
    // With its own trigger, it is not repeated.
    await controller.updateBot(a, table[0].id, { ...complete, ...trigger, description: 'changed' });
    expect(table[0].description).toBe('changed');
  });

  it('a bot that is not of this instance answers as one that does not exist', async () => {
    const { controller, add, table } = open(name);
    add(name, { id: 'other', instanceId: 'id-b' });
    for (const id of ['other', 'nobody']) {
      const missing = { status: 404, message: [expect.stringMatching(/not found/)] };
      await expect(controller.updateBot(a, id, { ...complete, triggerType: 'none' })).rejects.toMatchObject(missing);
      await expect(controller.deleteBot(a, id)).rejects.toMatchObject(missing);
      expect(await controller.fetchSessions(a, id)).toEqual([]);
    }
    expect(table).toHaveLength(1);
  });
});

it('a key of OpenAI is deleted only when the settings do not use it', async () => {
  const { controller, db } = open('openai');
  db.openaiSetting.rows.push({ id: 'settings', instanceId: 'id-a', openaiCredsId: 'creds' });
  const missing = { status: 404, message: ['Openai Creds not found'] };

  const inUse = { status: 400, message: [expect.stringMatching(/key of the settings/)] };
  await expect(controller.deleteCreds(a, 'creds')).rejects.toMatchObject(inUse);
  await expect(controller.deleteCreds(a, 'creds-b')).rejects.toMatchObject(missing);
  await expect(controller.deleteCreds(a, 'nothing')).rejects.toMatchObject(missing);
  expect(db.openaiCreds.rows).toHaveLength(2);

  db.openaiSetting.rows[0].openaiCredsId = 'another';
  expect(await controller.deleteCreds(a, 'creds')).toEqual({ openaiCreds: { id: 'creds' } });
});

it.each(BOT_NAMES)('%s ignores a chat before it has settings', async (name) => {
  const { controller, settings } = open(name);
  const change = (action: string) => controller.ignoreJid(a, { remoteJid: '@g.us', action });

  expect(await change('remove')).toEqual({ ignoreJids: [] });
  expect(settings).toEqual([]);
  if (name === 'openai') {
    // Its settings cannot be stored without a key.
    await expect(change('add')).rejects.toMatchObject({ status: 400 });
    expect(settings).toEqual([]);
    return;
  }
  expect(await change('add')).toEqual({ ignoreJids: ['@g.us'] });
  expect(settings).toHaveLength(1);
  expect(await change('remove')).toEqual({ ignoreJids: [] });
});
