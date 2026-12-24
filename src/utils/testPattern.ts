import { Logger } from '@config/logger.config';
import { createContext, Script } from 'vm';

const logger = new Logger('TriggerPattern');

/** The longest that one try of an expression, of two, can keep the server, which attends every instance, waiting. */
const MAX_MS = 100;
/** What the expressions of one instance can take of each window. An ordinary one takes hundredths of a millisecond. */
const WINDOW_MS = 10_000;
const MAX_MS_PER_WINDOW = 500;
/** An ordinary expression can be slow with a text of tens of thousands. Those have a time apart, so they only stop each other. */
const LONG_TEXT = 2000;
/** Reading an expression has no limit of time. The ones saved before there was one of length can be longer. */
const MAX_LENGTH = 10_000;

const test = new Script('new RegExp(pattern).test(text)');
const context = createContext(Object.assign(Object.create(null), { pattern: '', text: '' }));

const spent = new Map<string, { since: number; ms: number; slow: Set<string> }>();

/**
 * Whether the expression that the owner of an instance wrote matches a text that a contact wrote. One that cannot be
 * read, or that takes too long, does not match.
 */
export function testPattern(pattern: string, text: string, instanceId: string): boolean {
  if (pattern.length > MAX_LENGTH) {
    logger.warn(`An expression of the triggers of the instance ${instanceId} is too long: it does not match`);
    return false;
  }

  const start = performance.now();
  const owner = text.length > LONG_TEXT ? `${instanceId} long` : instanceId;
  let usage = spent.get(owner);
  if (!usage || start - usage.since > WINDOW_MS) {
    for (const [id, { since }] of spent) if (start - since > WINDOW_MS) spent.delete(id);
    spent.set(owner, (usage = { since: start, ms: 0, slow: new Set() }));
  }
  // Once per window, so that a slow one does not use up the time of the good ones.
  if (usage.ms >= MAX_MS_PER_WINDOW || usage.slow.has(pattern)) return false;

  for (let tries = 1; ; tries++) {
    const before = performance.now();
    let isLate = false;
    Object.assign(context, { pattern, text });
    try {
      return test.runInContext(context, { timeout: MAX_MS }) === true;
    } catch (error) {
      isLate = error?.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT';
      // The clock goes on when the machine stops, so only one that is late twice is slow.
      if (isLate && tries < 2 && usage.ms + MAX_MS < MAX_MS_PER_WINDOW) continue;

      if (isLate) usage.slow.add(pattern);
      const reason = isLate ? 'takes too long' : 'cannot be read';
      logger.warn(`An expression of the triggers of the instance ${instanceId} ${reason}: it does not match`);
      return false;
    } finally {
      Object.assign(context, { pattern: '', text: '' });
      // One that is slow ends at the limit: what goes over it is the time that the machine was stopped.
      const ms = performance.now() - before;
      usage.ms += isLate ? Math.min(ms, MAX_MS) : ms;
      if (usage.ms >= MAX_MS_PER_WINDOW)
        logger.warn(
          `The expressions of the instance ${instanceId} took too long: none matches${owner === instanceId ? '' : ' a long text'} for some seconds`,
        );
    }
  }
}
