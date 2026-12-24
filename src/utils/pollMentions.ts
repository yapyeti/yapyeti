import type { proto } from 'baileys';

const POLLS = ['pollCreationMessage', 'pollCreationMessageV2', 'pollCreationMessageV3'] as const;

/**
 * Baileys leaves the mentions in the first part of the message. In a poll that is its secret, which has no place for
 * them: they are lost when it is written.
 */
export function mentionInPoll(message: proto.IMessage): void {
  const poll = POLLS.map((kind) => message[kind]).find(Boolean);
  const secret = message.messageContextInfo as { contextInfo?: proto.IContextInfo } | undefined;
  if (!poll || !secret?.contextInfo) return;

  poll.contextInfo = { ...secret.contextInfo, ...poll.contextInfo };
  delete secret.contextInfo;
}
