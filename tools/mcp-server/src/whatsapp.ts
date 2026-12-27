import { type RequestOptions, YapYeti, YapYetiApiError } from '@yapyeti/sdk';

import type { Config } from './config.js';
import { phoneIn } from './numbers.js';

/** `findChats` only looks for a whole address, so a name is looked for among these. */
export const RECENT_CHATS = 500;
const CHECK_MS = 10_000;

function clientOf(url: string, apiKey: string) {
  try {
    return new YapYeti({ url, apiKey });
  } catch (error) {
    // The client offers its programmers an option that is not here.
    const reason = (error as Error).message.replace(/, or `allowHttp.*/, ', or the tunnel of the guide');
    throw new Error(`YAPYETI_URL or YAPYETI_KEY is not right: ${reason}`);
  }
}

const isPrivate = (address: unknown): address is string => String(address).endsWith('@lid');
const either = (address: string) => ({ remoteJid: address, remoteJidAlt: address });

/** The other address of a person, by what they wrote. In what the account wrote, it can be the one of the account. */
const otherIn = (rows: Row[], address: string) =>
  rows
    .filter(({ key }) => !key?.fromMe && [key?.remoteJid, key?.remoteJidAlt].includes(address))
    .map(({ key }) => (key?.remoteJid === address ? key?.remoteJidAlt : key?.remoteJid))
    .find((other) => isPrivate(other) || phoneIn(other)) as string | undefined;

/**
 * All that this server asks YapYeti for. The client can do much more, such as deleting, unlinking or reading settings:
 * it does not go out of here, so no tool reaches that.
 */
export function whatsappOf({ url, key, instance }: Config) {
  const yapyeti = clientOf(url, key);

  return {
    /** Ends well only with the key of this instance. */
    async checkKey(): Promise<void> {
      const answer = await yapyeti.server.verifyKey({ timeoutMs: CHECK_MS }).then(
        // What it answers has keys inside, so nobody looks at it.
        () => 'global' as const,
        (error: unknown) => error as Error,
      );
      if (answer === 'global') {
        throw new Error('YAPYETI_KEY is the global key, which opens every account. Use the key of the instance');
      }
      if (!(answer instanceof YapYetiApiError && answer.status === 401)) {
        throw new Error(`It is not known whether YAPYETI_KEY is the global key: ${answer.message}`);
      }
      await yapyeti.instances.connectionState(instance, { timeoutMs: CHECK_MS }).catch((error: Error) => {
        throw new Error(`YAPYETI_KEY does not open the instance of YAPYETI_INSTANCE: ${error.message}`);
      });
    },

    async state(options: RequestOptions) {
      return (await yapyeti.instances.connectionState(instance, options)).instance?.state;
    },

    async recentChats(options: RequestOptions) {
      return (await yapyeti.chats.findChats(instance, { take: RECENT_CHATS }, options)) ?? [];
    },

    /**
     * The last ones of a chat, the newest first, and the number of the person. They have two addresses, the number and a
     * private id (LID), and YapYeti keeps what they write under one and what it sends under the other. With only one of
     * them, a message that left would seem not to be there.
     */
    async lastMessages(address: string, most: number, options: RequestOptions) {
      const rowsOf = async (key: object, offset: number): Promise<Row[]> =>
        // `offset` is how many come in each page.
        (await yapyeti.chats.findMessages(instance, { where: { key }, offset }, options)).messages?.records ?? [];
      const found = new Map<unknown, Row>();
      const add = async (one: string) => {
        for (const row of await rowsOf(either(one), most)) found.set(row.id, row);
      };
      const otherOf = async (one: string) =>
        otherIn([...found.values()], one) ?? otherIn(await rowsOf({ ...either(one), fromMe: false }, 10), one);

      await add(address);
      const phone = isPrivate(address) ? await otherOf(address) : address;
      if (phone && phone !== address) await add(phone);

      // The number of the account can be in what it wrote to somebody else, whose messages are not of this chat.
      const strangers = new Set<unknown>();
      const ids = new Set(
        [...found.values()].flatMap(({ key }) => [key?.remoteJid, key?.remoteJidAlt].filter(isPrivate)),
      );
      ids.delete(address);
      for (const id of ids) {
        // Nobody has two private ids, so in a chat that was opened by one, the rest are other people.
        const other = phone && (await otherOf(id));
        if (other && other === phone) await add(id);
        else if (other || isPrivate(address)) strangers.add(id);
      }

      const messages = [...found.values()]
        .filter(({ key }) => !strangers.has(key?.remoteJid))
        .sort(
          (a, b) => Number(b.messageTimestamp) - Number(a.messageTimestamp) || (String(a.id) < String(b.id) ? 1 : -1),
        );
      return { phone: phoneIn(phone), messages: messages.slice(0, most) };
    },

    /** By the id of its row. The one of WhatsApp is chosen by whoever sends, and two messages can have the same. */
    async message(id: string, options: RequestOptions) {
      const { messages } = await yapyeti.chats.findMessages(instance, { where: { id }, offset: 2 }, options);
      const found = messages?.records ?? [];
      return found.length === 1 && found[0]?.id === id ? found[0] : undefined;
    },

    async sendText(number: string, text: string, quoted: Quoted | undefined, options: RequestOptions) {
      // To make the preview, YapYeti opens the first link of the text: whoever wrote it could take data out in it.
      const data = { number, text, linkPreview: false, ...(quoted && { quoted: { key: quoted } }) };
      return (await yapyeti.messages.sendText(instance, data, options)).key?.id;
    },

    async placeCall(number: string, options: RequestOptions) {
      return (await yapyeti.calls.place(instance, { number, bridge: true }, options)).callId;
    },
  };
}

type Row = NonNullable<
  NonNullable<Awaited<ReturnType<YapYeti['chats']['findMessages']>>['messages']>['records']
>[number];
export type WhatsApp = ReturnType<typeof whatsappOf>;
export type Chat = Awaited<ReturnType<WhatsApp['recentChats']>>[number];
export type Message = Row;
export type Quoted = { id: string; remoteJid: string; fromMe: boolean };
