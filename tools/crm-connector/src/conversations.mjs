/**
 * When a conversation is over. It is logged whole and once: with the text already in the CRM, to write it again each
 * time that somebody answers would leave it repeated, or changed without anybody knowing.
 */

const MAX_MESSAGES = 200;
const MAX_CHARS = 20_000;
const MAX_SPAN_MS = 24 * 60 * 60_000;

/** The first conversation of these messages, and whether it is full: then it does not wait for more. */
function firstOf(messages, quietMs) {
  let chars = 0;
  for (const [index, { at, size }] of messages.entries()) {
    const previous = messages[index - 1];
    chars += size;
    if (previous && at - previous.at >= quietMs) return { count: index, isOver: true };
    if (index === MAX_MESSAGES || (previous && chars > MAX_CHARS) || at - messages[0].at > MAX_SPAN_MS)
      return { count: index, isOver: true };
  }
  return { count: messages.length, isOver: false };
}

/**
 * @template {{ at: number, seenAt: number, size: number }} M
 * @param {M[]} messages Of one person, not logged yet, in order.
 * @param {{ quietMs: number, settleMs: number, readUpTo: number, now: number }} times `readUpTo`: until when YapYeti has
 *   been read. After that there can be more, although the clock says that a lot of time has passed.
 * @returns {M[][]} The ones that are over.
 */
export function finished(messages, { quietMs, settleMs, readUpTo, now }) {
  const over = [];
  let rest = messages;
  while (rest.length) {
    const { count, isOver } = firstOf(rest, quietMs);
    const group = rest.slice(0, count);
    // The ones that arrive late do it in bursts, and out of order.
    const isSettled = group.every(({ seenAt }) => now - seenAt >= settleMs || seenAt > now);
    const isQuiet = isOver || readUpTo - group[group.length - 1].at >= quietMs;
    if (!isQuiet) break;
    if (isSettled) over.push(group);
    rest = rest.slice(count);
  }
  return over;
}
