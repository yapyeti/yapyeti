import { IntegrationSession } from '@prisma/client';

const HOUR = 60 * 60 * 1000;

/**
 * The conversations that were paused or ended through the API while they were open. The bot itself can ask for it, to
 * hand the chat over to a person, so the answer that it was preparing still goes out. The owner can stop it.
 */
class LastReplies {
  private readonly conversations = new Map<string, { session: IntegrationSession; since: number }>();

  public allow(sessions: IntegrationSession[]) {
    const now = Date.now();
    for (const [id, { since }] of this.conversations) if (now - since >= HOUR) this.conversations.delete(id);
    for (const session of sessions) this.conversations.set(session.id, { session, since: now });
  }

  public has(sessionId: string): boolean {
    return this.conversations.has(sessionId);
  }

  public of(instanceId: string, remoteJid: string): IntegrationSession[] {
    return [...this.conversations.values()]
      .map(({ session }) => session)
      .filter((session) => session.instanceId === instanceId && session.remoteJid === remoteJid);
  }

  public stop(sessions: IntegrationSession[]) {
    for (const { id } of sessions) this.conversations.delete(id);
  }
}

export const lastReplies = new LastReplies();
