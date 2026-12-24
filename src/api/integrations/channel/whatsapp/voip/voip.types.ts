import { Readable } from 'stream';

/*
 * The slice of baileys-voip this integration uses, typed here so the service can be tested with a
 * fake engine and so the WebAssembly calling stack is only loaded when VoIP is enabled.
 */

export type VoipCallStatus = 'offering' | 'ringing' | 'waiting' | 'connecting' | 'active' | 'ended';

export type VoipCallEndReason = { by: string; reason?: string; detail?: string };

export interface VoipCallState {
  status: VoipCallStatus;
  endReason?: VoipCallEndReason;
}

export interface VoipAudioPlayer {
  play(resource: unknown): void;
  stop(): unknown;
  on?(event: 'error', listener: (error: Error) => void): unknown;
  /** It ran out of audio and is waiting for more. */
  on?(event: 'buffering', listener: () => void): unknown;
}

export interface VoipCall {
  readonly id: string;
  readonly peer: string;
  readonly status: VoipCallStatus;
  readonly isGroup?: boolean;
  readonly state: VoipCallState;
  readonly receiver: { subscribe(jid?: string): Readable };
  subscribe(player: VoipAudioPlayer): unknown;
  stats(): Record<string, number | string>;
  hangup(): Promise<void>;
  on(event: 'stateChange', listener: (from: VoipCallState, to: VoipCallState) => void): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
}

export interface VoipIncomingCall {
  readonly id: string;
  readonly from: string;
  readonly caller: string;
  readonly callerPn?: string;
  readonly name?: string;
  readonly isVideo: boolean;
  readonly isGroup: boolean;
  accept(options?: { video?: boolean }): Promise<VoipCall>;
  reject(): Promise<void>;
}

/** `timestamp` is in seconds, when WhatsApp sent one. */
export type VoipCallNotice = { from: string; timestamp?: number };

export interface VoipCallManager {
  readonly ringing: Map<string, VoipIncomingCall>;
  place(jid: string, options?: { video?: boolean }): Promise<VoipCall>;
  destroy(): Promise<void>;
  on(event: 'incoming', listener: (call: VoipIncomingCall) => void): unknown;
  on(event: 'missed', listener: (callId: string, reason: string, info: VoipCallNotice) => void): unknown;
  on(event: 'endedElsewhere', listener: (callId: string, outcome: string, info: VoipCallNotice) => void): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
}

export interface RelaySendStats {
  sentPackets: number;
  sentBytes: number;
  shedAll: number;
  maxBacklog: number;
}

/** Audio being played into a call. */
export interface VoipPcmResource {
  /** Milliseconds played so far. */
  readonly playbackDuration: number;
}

/** What the service needs from baileys-voip. `loadVoipBackend` gives the real one. */
export interface VoipBackend {
  createCallManager(sock: unknown, onRelaySendStats: (stats: RelaySendStats) => void): VoipCallManager;
  createAudioPlayer(): VoipAudioPlayer;
  /** A resource from s16le, mono, 16 kHz PCM. */
  createPcmResource(pcm: Readable): VoipPcmResource;
}

/** The part of a WebSocket the audio bridge needs (Node's built-in WebSocket has it). */
export interface VoipBridgeSocket {
  readonly readyState: number;
  readonly bufferedAmount: number;
  binaryType: string;
  send(data: Uint8Array | string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: 'open' | 'message' | 'close' | 'error', listener: (event: any) => void): void;
}

export type VoipWebhookEvent =
  | 'voip.incoming'
  | 'voip.state'
  | 'voip.ended'
  | 'voip.transfer'
  | 'voip.missed'
  | 'voip.endedElsewhere'
  | 'voip.error';
