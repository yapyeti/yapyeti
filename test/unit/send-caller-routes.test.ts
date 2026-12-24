import { EventEmitter } from 'events';
import { expect, it, vi } from 'vitest';

vi.mock('@api/server.module', () => ({ sendMessageController: {}, chatController: {}, groupController: {} }));
// The routers import the status codes from the index, which imports the routers.
vi.mock('@api/routes/index.router', () => ({ HttpStatus: {} }));

// A route that sends messages without this would make its caller wait 10 minutes instead of getting 429.
it.each([
  ['sendMessage', 'MessageRouter', 'dataValidate'],
  ['chat', 'ChatRouter', 'dataValidate'],
  ['group', 'GroupRouter', 'groupNoValidate'],
  ['group', 'GroupRouter', 'groupValidate'],
])('%s router: %s.%s ties the sends to their caller', async (file, name, method) => {
  const { hasCaller } = await import('@api/services/send-pace');
  const router = new (await import(`../../src/api/routes/${file}.router.ts`))[name]();
  const request = {
    params: { instanceName: 'x' },
    query: {},
    body: { groupJid: '1203@g.us' },
    res: Object.assign(new EventEmitter(), { writableEnded: false }),
  };
  const execute = vi.fn(async () => hasCaller());
  expect(await router[method]({ request, schema: { type: 'object' }, ClassRef: Object, execute })).toBe(true);
});
