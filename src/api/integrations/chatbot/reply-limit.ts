import { type Chatbot, configService } from '@config/env.config';
import { Logger } from '@config/logger.config';

const HOUR = 60 * 60 * 1000;

/**
 * Two automatic answers can talk to each other without end, each one with its cost. Over the limit of the hour the bot
 * keeps silent in that chat, and the log says it once. The limit is far above what a person writes.
 */
export class ReplyLimit {
  private readonly logger = new Logger('ChatbotReplyLimit');
  private readonly chats = new Map<string, { since: number; answers: number }>();
  private cleanedAt = 0;

  public allows(instanceId: string, chat: string, participant?: string): boolean {
    const limit = configService.get<Chatbot>('CHATBOT').MAX_REPLIES_PER_HOUR;
    if (limit === 0) return true;

    const now = Date.now();
    this.forgetOld(now);

    const key = `${instanceId}:${chat}:${participant ?? ''}`;
    let count = this.chats.get(key);
    if (!count || now - count.since >= HOUR) {
      count = { since: now, answers: 0 };
      this.chats.set(key, count);
    }

    count.answers += 1;
    if (count.answers === limit + 1)
      this.logger.warn(
        `The bot of instance ${instanceId} stops answering the chat that ends in ${chat.split('@')[0].slice(-4)} for ` +
          `up to an hour: it reached CHATBOT_MAX_REPLIES_PER_HOUR (${limit})`,
      );
    return count.answers <= limit;
  }

  private forgetOld(now: number) {
    if (now - this.cleanedAt < HOUR) return;
    for (const [key, { since }] of this.chats) if (now - since >= HOUR) this.chats.delete(key);
    this.cleanedAt = now;
  }
}
