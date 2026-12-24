import { IntegrationSession } from '@prisma/client';

/** Whether a conversation has been idle for longer than `expire` minutes. A pause does not expire: only the owner ends it. */
export function isExpired(session: Pick<IntegrationSession, 'status' | 'updatedAt'>, expire?: number | null): boolean {
  if (session.status !== 'opened' || !(expire > 0)) return false;
  return Math.floor((Date.now() - new Date(session.updatedAt).getTime()) / 60_000) > expire;
}
