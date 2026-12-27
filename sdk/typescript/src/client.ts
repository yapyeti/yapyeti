import { type Api, routes } from './generated.js';
import { callerOf, type Route, type YapYetiOptions } from './request.js';

type Methods = Record<string, (...args: unknown[]) => Promise<unknown>>;

class Client {
  constructor(options: YapYetiOptions) {
    const call = callerOf(options);
    for (const [area, methods] of Object.entries<Record<string, Route>>(routes)) {
      const own: Methods = {};
      for (const [name, route] of Object.entries(methods)) own[name] = (...args) => call(route, args);
      Object.assign(this, { [area]: own });
    }
  }
}

/**
 * A client of one server, with the methods in areas: `messages`, `chats`, `groups`, `calls`, `events`…
 *
 * ```ts
 * const yapyeti = new YapYeti({ url: 'https://whatsapp.example.com', apiKey });
 * await yapyeti.messages.sendText('support', { number: '15550100001', text: 'Hello' });
 * ```
 */
export const YapYeti = Client as new (options: YapYetiOptions) => Api;
export type YapYeti = Api;
