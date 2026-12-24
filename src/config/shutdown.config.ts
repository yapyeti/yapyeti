import { pendingWebhooks } from '@api/integrations/event/webhook/pending-webhooks';
import { cancelWaitingSends } from '@api/services/send-pace';
import { within } from '@utils/within';
import type { Server } from 'http';

/** Docker only waits ten seconds before killing the process. What is left of these is for the pending webhooks. */
const STOP_MS = 7000;
/** To close the connections and store what had already arrived. The least is what is left when the calls take longest. */
const LEAVE_MS = { least: 1000, most: 3000 };
/** For the answers of the messages already handed to WhatsApp: one that never comes leaves time for the rest. */
const SENDS_MS = STOP_MS - LEAVE_MS.most;
/** The events of what was stored last still get their chance. */
const LEAST_DRAIN_MS = 1000;

/**
 * Ends the process cleanly on a stop signal. Sends still waiting for their turn are cancelled first, so each
 * caller is told that its message did not leave. `endCalls` hangs up and saves what was being recorded. Then
 * `stopReceiving` closes the connections: a message that arrives from there on would be taken, and its event lost.
 */
export function onStopSignal(
  server: Pick<Server, 'close'>,
  endCalls: () => Promise<unknown> = async () => undefined,
  stopReceiving: () => Promise<unknown> = async () => undefined,
) {
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    const started = Date.now();
    server.close();
    const left = () => STOP_MS - (Date.now() - started);
    await Promise.allSettled([cancelWaitingSends(SENDS_MS), endCalls()]);
    await within(
      stopReceiving().catch(() => undefined),
      Math.min(LEAVE_MS.most, Math.max(LEAVE_MS.least, left())),
    );
    await pendingWebhooks.drain(Math.max(LEAST_DRAIN_MS, left()));
    // Give the error responses time to reach the callers.
    setTimeout(() => process.exit(0), 250);
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
