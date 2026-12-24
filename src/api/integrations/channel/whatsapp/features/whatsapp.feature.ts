import { cancellation } from '@api/services/send-pace';
import { BadRequestException } from '@exceptions';
import { Boom } from '@hapi/boom';
import { answeredInTime } from '@utils/answeredInTime';
import { throwBeforeChange, throwWhatsAppError, whatsappFailure } from '@utils/whatsappError';
import type { GroupMetadata } from 'baileys';
import {
  AnyMessageContent,
  BinaryNode,
  generateMessageIDV2,
  getBinaryNodeChild,
  MiscMessageGenerationOptions,
  proto,
  WAMessage,
  WASocket,
} from 'baileys';

/** For requests WhatsApp may leave unanswered, instead of the minute Baileys waits. */
export const ANSWER_TIMEOUT_MS = 15_000;

/** A message normally gets its answer in well under a second. */
const ACK_TIMEOUT_MS = 10_000;

export type FeatureDependencies = {
  /** Read on every call: the socket is replaced on each reconnection. */
  client: () => WASocket | undefined;
  whatsappNumber: (data: { numbers: string[] }) => Promise<{ jid: string; exists: boolean; number: string }[]>;
  groupMetadata: (groupJid: string) => Promise<GroupMetadata | null>;
  /** Stores and announces a message already sent. It never fails: an error here would invite sending it twice. */
  recordSent: (message: WAMessage, options: { chatwoot: boolean }) => Promise<Record<string, any>>;
};

export type Confirmation = {
  message: WAMessage;
  /** False: WhatsApp did not answer in time, so the message may or may not have been accepted. */
  confirmed: boolean;
};

/** WhatsApp functions of Baileys instances. Nothing here retries: a refusal reaches the caller as it came. */
export abstract class WhatsAppFeature {
  constructor(protected readonly deps: FeatureDependencies) {}

  protected async run<T>(action: string, operation: (client: WASocket) => Promise<T>): Promise<T> {
    const client = this.connectedClient();
    try {
      return await operation(client);
    } catch (error) {
      // Suspended by the send limits: nothing was asked to WhatsApp.
      if (/^Envio suspenso/.test(error?.message)) throw new BadRequestException(action, error.message);
      throwWhatsAppError(action, error);
    }
  }

  protected update(action: string, change: (client: WASocket) => Promise<unknown>) {
    return this.run(action, async (client) => {
      await change(client);
      return { update: 'success' };
    });
  }

  /** The check before a permanent change. A failure here says that nothing was sent. */
  protected readBefore<T>(action: string, read: Promise<T>): Promise<T> {
    return answeredInTime(read, ANSWER_TIMEOUT_MS).catch((error) => throwBeforeChange(action, error));
  }

  /** Right before a permanent change: whoever asked for it may have hung up during the check. */
  protected assertStillWanted() {
    if (cancellation().aborted) throw new BadRequestException('The request was cancelled, so nothing was sent');
  }

  /** Read once after a permanent change. null: it could not be read, or WhatsApp still shows it. */
  protected isGone(read: Promise<unknown>): Promise<true | null> {
    return answeredInTime(read, ANSWER_TIMEOUT_MS).then(
      (found) => (found ? null : true),
      (error) => (whatsappFailure(error).code === 404 ? true : null),
    );
  }

  protected connectedClient(): WASocket {
    const client = this.deps.client();
    if (!client) throw new BadRequestException('The instance is not connected to WhatsApp');
    return client;
  }

  /**
   * `client.sendMessage` ends when the message leaves, before WhatsApp accepts it, and Baileys only reports a
   * refusal later in `messages.update`. This waits for that answer, so that the caller gets the real error.
   */
  protected async sendConfirmed(
    client: WASocket,
    jid: string,
    content: AnyMessageContent,
    options: MiscMessageGenerationOptions = {},
  ): Promise<Confirmation> {
    // The same id Baileys would generate.
    const messageId = generateMessageIDV2(client.user?.id);
    const event = `TAG:${messageId}`;
    let timer: NodeJS.Timeout;
    let accept: (ack: BinaryNode | undefined) => void;
    const answer = new Promise<BinaryNode | undefined>((resolve) => (accept = resolve));
    // Delivery receipts carry the id of the message too.
    const readAnswer = (node: BinaryNode) => node.tag === 'ack' && accept(node);

    client.ws.on(event, readAnswer);
    try {
      const message = await client.sendMessage(jid, content, { ...options, messageId });
      timer = setTimeout(() => accept(undefined), ACK_TIMEOUT_MS);
      const ack = await answer;
      const refusal = ack && getBinaryNodeChild(ack, 'error');
      if (refusal || ack?.attrs.error) {
        throw new Boom(refusal?.attrs.text || 'WhatsApp refused the message', {
          data: Number(ack.attrs.error ?? refusal.attrs.code),
        });
      }
      if (ack) message.status = proto.WebMessageInfo.Status.SERVER_ACK;
      if (ack?.attrs.server_id) (message.key as { server_id?: string }).server_id = ack.attrs.server_id;
      return { message, confirmed: !!ack };
    } finally {
      clearTimeout(timer);
      client.ws.off(event, readAnswer);
    }
  }
}
