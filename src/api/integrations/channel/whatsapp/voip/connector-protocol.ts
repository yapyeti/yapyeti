import { TransferTarget } from './call-limits';

/** Text messages of the voice connector protocol, version 1. The contract is docs/voice/connector-protocol.md. */
export const PROTOCOL_VERSION = 1;

const MAX_TEXT_BYTES = 8 * 1024;
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const NUMBER = /^[1-9][0-9]{4,14}$/;
const DIGITS = /^[0-9A-D*#]{1,32}$/;

export interface TransferRequest {
  type: 'transfer';
  id: string;
  target: TransferTarget;
}

/** Why a transfer did not happen. The connector may say others, and they become `unavailable`. */
const DIAL_FAILURES = ['busy', 'declined', 'no_answer', 'unavailable'] as const;
export type TransferFailure = (typeof DIAL_FAILURES)[number] | 'not_allowed' | 'abandoned';

/** How the phone that the API asked to dial is doing. */
export interface DialStatus {
  type: 'dial_status';
  id: string;
  status: 'ringing' | 'answered' | 'failed';
  reason?: TransferFailure;
}

export type ConnectorRequest =
  | { type: 'clear' }
  | { type: 'hangup'; reason?: string }
  | { type: 'dtmf'; digits: string }
  | TransferRequest
  | DialStatus;

export interface Peer {
  number?: string;
  name?: string;
}

export interface SessionInfo {
  instance: string;
  instanceName?: string;
  sessionId: string;
  direction: 'incoming' | 'outgoing';
  peer?: Peer;
}

export type ApiMessage =
  | ({ type: 'start'; audio: { encoding: 'pcm_s16le'; sampleRate: 16000; channels: 1 } } & SessionInfo)
  | { type: 'answered'; callId: string }
  | { type: 'ended'; by: string; reason?: string }
  | {
      type: 'transfer_status';
      id: string;
      status: 'accepted' | 'in_progress' | 'completed' | 'failed';
      reason?: TransferFailure;
    }
  | { type: 'dial'; id: string; number: string; ringSeconds: number; maxSeconds: number }
  | { type: 'dial_confirmed'; id: string }
  | { type: 'error'; request: string; code: 'unavailable' };

export function encodeMessage(message: ApiMessage): string {
  return JSON.stringify({ v: PROTOCOL_VERSION, ...message });
}

function parseObject(text: string): Record<string, any> | undefined {
  try {
    const value = JSON.parse(text);
    return value && typeof value === 'object' ? value : undefined;
  } catch {
    return undefined;
  }
}

/** What the connector asks for, or nothing when the message has to be ignored. */
export function parseConnectorMessage(text: string): ConnectorRequest | undefined {
  if (Buffer.byteLength(text) > MAX_TEXT_BYTES) return undefined;
  const message = parseObject(text);
  if (message?.v !== PROTOCOL_VERSION) return undefined;

  const { type, reason, digits, id, target, status } = message;
  switch (type) {
    case 'clear':
      return { type };
    case 'hangup':
      if (reason !== undefined && typeof reason !== 'string') return undefined;
      return { type, reason };
    case 'dtmf':
      return typeof digits === 'string' && DIGITS.test(digits) ? { type, digits } : undefined;
    case 'transfer':
      if (typeof id !== 'string' || !ID.test(id)) return undefined;
      if (target?.type !== 'whatsapp' && target?.type !== 'phone') return undefined;
      if (typeof target.number !== 'string' || !NUMBER.test(target.number)) return undefined;
      return { type, id, target: { type: target.type, number: target.number } };
    case 'dial_status':
      if (typeof id !== 'string' || !ID.test(id)) return undefined;
      if (status === 'ringing' || status === 'answered') return { type, id, status };
      if (status !== 'failed') return undefined;
      return { type, id, status, reason: DIAL_FAILURES.find((known) => known === reason) ?? 'unavailable' };
    default:
      return undefined;
  }
}
