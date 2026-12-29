import { readAddress } from './phones.mjs';

/** From a call of the history of YapYeti to what is logged of it. */

/** The end of a call that the server did not see can still arrive, when WhatsApp connects again. */
const INTERRUPTED_WAIT_MS = 60 * 60_000;

/** @returns {import('./contract.mjs').Outcome} */
function outcomeOf({ status, activeAt, endReason }) {
  if (activeAt) return 'answered';
  if (status === 'answeredElsewhere') return endReason?.reason === 'rejected' ? 'rejected' : 'elsewhere';
  if (status === 'rejected' || status === 'failed') return status;
  return status === 'interrupted' ? 'unknown' : 'missed';
}

/**
 * @typedef {object} ReadCall
 * @property {string} id The one of the history: the one of WhatsApp can be repeated.
 * @property {number} at
 * @property {boolean} isOver
 * @property {{ phone?: string, lid?: string }} person
 * @property {{ direction: 'incoming' | 'outgoing', outcome: import('./contract.mjs').Outcome, startedAt: number,
 *   endedAt: number, durationMs?: number, ownNumber?: string }} data
 *
 * @param {any} call
 * @param {number} now
 * @returns {ReadCall | undefined} Nothing for the call that takes another one to a colleague, or without a person.
 */
export function readCall(call, now) {
  const at = Date.parse(call?.createdAt);
  if (!call?.id || !at || call.transferOfId) return undefined;
  const address = readAddress(call.peer);
  const confirmed = /^\d{5,20}$/.test(call.peerNumber ?? '') ? { phone: call.peerNumber } : {};
  const person = { ...address, ...confirmed };
  if (!person.phone && !person.lid) return undefined;

  const wasInterrupted = call.status === 'interrupted';
  const endedAt = Date.parse(call.endedAt ?? '') || Date.parse(call.activeAt ?? '') || at;
  return {
    id: String(call.id),
    at,
    isOver: wasInterrupted ? now - at > INTERRUPTED_WAIT_MS : Boolean(call.endedAt),
    person,
    data: {
      direction: call.direction === 'outgoing' ? 'outgoing' : 'incoming',
      outcome: outcomeOf(call),
      startedAt: at,
      endedAt,
      durationMs: typeof call.durationMs === 'number' ? call.durationMs : undefined,
      ownNumber: /^\d{5,20}$/.test(call.ownNumber ?? '') ? call.ownNumber : undefined,
    },
  };
}
