import { Readable } from 'stream';

import { AgentVoice, AgentVoiceStats, BYTES_PER_MS, VoiceOutput } from './agent-voice';
import { BridgeRecording } from './bridge-recording';
import { TransferView } from './call-transfer';
import {
  ApiMessage,
  ConnectorRequest,
  DialStatus,
  encodeMessage,
  parseConnectorMessage,
  SessionInfo,
  TransferRequest,
} from './connector-protocol';
import { errorText } from './connector-target';
import { EarlyVoice } from './early-voice';
import { VoiceRelay } from './voice-relay';
import { VoipBridgeSocket } from './voip.types';

/** Caller audio queued for the connector past this is dropped: better a few frames short than a second late. */
const MAX_BACKLOG = 960 * BYTES_PER_MS;
/** Largest audio message taken from the connector, two seconds of call PCM. */
const MAX_AUDIO_MESSAGE_BYTES = 64 * 1_024;
/** More than this in ten seconds is a flood: 25 times the voice of a call, or messages no connector needs. */
const FLOOD_WINDOW_MS = 10_000;
const MAX_WINDOW_BYTES = 25 * 10_000 * BYTES_PER_MS;
const MAX_WINDOW_MESSAGES = 5_000;
const MAX_WINDOW_TEXTS = 200;
const FLOOD_CODE = 4008;
const MAX_TEXT_LENGTH = 200;
const MAX_REASON_LENGTH = 120;
const SOCKET_OPEN = 1;

export interface ConnectorView {
  /** The id the connector knows this call by. */
  sessionId: string;
  connected: boolean;
  sentBytes: number;
  receivedBytes: number;
  /** Voice thrown away, both ways. */
  droppedBytes: number;
  /** Messages that were not understood. */
  ignoredMessages: number;
  agentVoice?: AgentVoiceStats;
  closed?: string;
}

/** The connector did not take the call. */
export class ConnectorUnavailableError extends Error {
  readonly status = 503;
  readonly error = 'Service Unavailable';
}

export interface VoiceConnectorOptions {
  session: SessionInfo;
  /** Opens the socket, once its address has been checked. */
  open: () => VoipBridgeSocket | Promise<VoipBridgeSocket>;
  timeoutMs: number;
  /** Never shown, even if the connector sends it back. */
  token?: string;
}

/** The call once it is answered. */
export interface AnsweredCall {
  callId: string;
  /** What the other side says. */
  voice: Readable;
  /** Starts playing a new output into the call. */
  play: () => VoiceOutput;
  cushionMs?: number;
  recording: () => BridgeRecording | undefined;
}

/**
 * One call on a voice connector. It is connected before the call is answered or placed, so nobody picks up a call
 * that no one will speak on. The contract is docs/voice/connector-protocol.md.
 */
export class VoiceConnector {
  readonly view: ConnectorView;

  private socket?: VoipBridgeSocket;
  private readonly early = new EarlyVoice();
  private voice?: AgentVoice;
  /** Once the call is with a phone, its voice, in place of `voice`. */
  private relay?: VoiceRelay;
  private play?: () => VoiceOutput;
  private recording?: () => BridgeRecording | undefined;
  private refuse?: (reason: Error) => void;
  private opened = false;
  private closed = false;
  /** The connector is done with the call: what it sent before is still played. */
  private leaving = false;
  private gone = false;
  private window = { since: 0, bytes: 0, messages: 0, texts: 0 };
  private goneListener?: () => void;
  private leavingListener?: () => void;
  private failureListener?: (message: string) => void;
  private transferListener?: (request: TransferRequest) => void;
  private dialListener?: (status: DialStatus) => void;

  constructor(private readonly options: VoiceConnectorOptions) {
    this.view = {
      sessionId: options.session.sessionId,
      connected: false,
      sentBytes: 0,
      receivedBytes: 0,
      droppedBytes: 0,
      ignoredMessages: 0,
    };
  }

  /** Ready to speak on the call. */
  get available(): boolean {
    return this.opened && !this.closed && !this.leaving;
  }

  /** Resolves when the connector takes the call. */
  async connect(): Promise<void> {
    const { timeoutMs } = this.options;
    const refused = new Promise<never>((_resolve, reject) => (this.refuse = reject));
    const timer = setTimeout(() => this.refuse(new Error(`no answer in ${timeoutMs} ms`)), timeoutMs);
    try {
      await Promise.race([this.open(), refused]);
    } catch (error) {
      const message = `The voice connector did not take the call: ${this.safeText(errorText(error))}`;
      this.close(message);
      throw new ConnectorUnavailableError(message);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Calls `listener` when the connector is no longer on the call and everything it said has been played. */
  onGone(listener: () => void): void {
    this.goneListener = listener;
    if (this.gone) listener();
  }

  /** Calls `listener` as soon as the connector is done with the call, even if its goodbye is still to be played. */
  onLeaving(listener: () => void): void {
    this.leavingListener = listener;
  }

  /** Calls `listener` when the connector asks for a transfer. Until there is one, there is no call to transfer. */
  onTransfer(listener: (request: TransferRequest) => void): void {
    this.transferListener = listener;
  }

  /** Calls `listener` with what the connector says of the phone it was asked to dial. */
  onDialStatus(listener: (status: DialStatus) => void): void {
    this.dialListener = listener;
  }

  transferStatus({ transferId: id, status, reason }: Pick<TransferView, 'transferId' | 'status' | 'reason'>): void {
    this.send({ type: 'transfer_status', id, status, reason });
  }

  /** Asks the connector to dial a phone on its own line. */
  dial(id: string, number: string, ringSeconds: number, maxSeconds: number): void {
    this.send({ type: 'dial', id, number, ringSeconds, maxSeconds });
  }

  /** From now on the connector brings the voice of the phone it dialled. */
  confirmDial(id: string): void {
    this.send({ type: 'dial_confirmed', id });
    this.clear();
    this.voice.stop();
    this.voice = undefined;
    this.relay = new VoiceRelay(this.play, (pcm) => this.recording()?.push('agent', pcm));
  }

  /** Calls `listener` when the connection breaks during the call. */
  onFailure(listener: (message: string) => void): void {
    this.failureListener = listener;
  }

  /** The call was answered: audio starts to flow both ways. */
  answered(call: AnsweredCall): void {
    if (this.closed) return;
    this.send({ type: 'answered', callId: call.callId });
    this.recording = call.recording;
    this.play = call.play;
    this.voice = new AgentVoice(call.play, call.cushionMs);
    this.view.agentVoice = this.voice.stats;

    const greeting = this.early.take();
    if (greeting.length) {
      this.voice.pushEarly(greeting);
      this.recording()?.pushGreeting(greeting);
    }
    call.voice.on('data', (chunk: Buffer) => this.hear(chunk));
  }

  /** The player has nothing left to play. */
  ranDry(): void {
    this.voice?.ranDry();
  }

  /** Ends the session. Safe to call more than once. */
  close(why: string, ended: { by: string; reason?: string } = { by: 'local', reason: why }): void {
    if (this.closed) return;
    this.closed = true;
    this.voice?.stop();
    this.relay?.stop();
    this.early.clear();
    this.view.connected = false;
    this.view.closed ??= why;
    this.refuse?.(new Error(why));
    this.send({ type: 'ended', by: ended.by, reason: ended.reason });
    try {
      this.socket?.close(1000, why.slice(0, 100));
    } catch {
      // Already closing: nothing left to do.
    }
    this.socket = undefined;
  }

  private async open(): Promise<void> {
    const socket = await this.options.open();
    // It gave up while the address was being looked up.
    if (this.closed) return socket.close(1000, 'too late');

    this.socket = socket;
    const opened = new Promise<void>((resolve) => {
      const onOpen = () => {
        if (this.closed || this.opened) return;
        this.opened = true;
        this.view.connected = true;
        this.send({
          type: 'start',
          ...this.options.session,
          audio: { encoding: 'pcm_s16le', sampleRate: 16_000, channels: 1 },
        });
        resolve();
      };
      if (socket.readyState === SOCKET_OPEN) onOpen();
      else socket.addEventListener('open', onOpen);
    });
    socket.addEventListener('message', (event: { data: unknown }) => this.receive(event.data));
    socket.addEventListener('error', (event: { message?: string; error?: Error }) =>
      this.socketFailed(event?.error?.message || event?.message || 'socket error'),
    );
    socket.addEventListener('close', (event: { code?: number; reason?: string }) => this.socketClosed(event));
    await opened;
  }

  private socketFailed(message: string) {
    // Closing a socket that has not opened yet also fires an error: not a failure.
    if (this.closed) return;
    if (this.opened) this.failureListener?.(this.safeText(message));
    else this.refuse?.(new Error(message));
  }

  private socketClosed({ code, reason }: { code?: number; reason?: string } = {}) {
    if (this.closed) return;
    this.socket = undefined;
    this.view.connected = false;
    const why = `bridge closed (${code ?? 'no code'}${reason ? `: ${this.safeText(reason)}` : ''})`;
    if (!this.opened) return this.refuse?.(new Error(why));
    this.view.closed ??= why;
    this.leave();
  }

  /** The agent leaves right after saying goodbye, and the end of it may still be waiting to be played. */
  private leave() {
    if (this.leaving) return;
    this.leaving = true;
    this.leavingListener?.();
    const done = () => {
      this.gone = true;
      this.goneListener?.();
    };
    if (this.voice) this.voice.finish(done);
    else done();
  }

  private hear(chunk: Buffer) {
    if (this.closed) return;
    this.recording()?.push('caller', chunk);
    const cutShort = this.voice?.callerAudio(chunk) ?? 0;
    this.view.droppedBytes += cutShort;
    this.view.receivedBytes -= cutShort;
    if (this.socket?.readyState !== SOCKET_OPEN) return;
    if (this.socket.bufferedAmount > MAX_BACKLOG) {
      this.view.droppedBytes += chunk.length;
      return;
    }
    this.socket.send(chunk);
    this.view.sentBytes += chunk.length;
  }

  private receive(data: unknown) {
    if (this.closed || this.leaving) return;
    if (this.floods(data)) return this.dropFlood();
    if (data instanceof ArrayBuffer) return this.speak(Buffer.from(data));
    const request = typeof data === 'string' ? parseConnectorMessage(data) : undefined;
    if (request) this.handle(request);
    else this.view.ignoredMessages++;
  }

  private floods(data: unknown): boolean {
    const now = performance.now();
    if (now - this.window.since >= FLOOD_WINDOW_MS) this.window = { since: now, bytes: 0, messages: 0, texts: 0 };
    this.window.messages++;
    if (data instanceof ArrayBuffer) this.window.bytes += data.byteLength;
    else this.window.texts++;
    const { bytes, messages, texts } = this.window;
    return bytes > MAX_WINDOW_BYTES || messages > MAX_WINDOW_MESSAGES || texts > MAX_WINDOW_TEXTS;
  }

  private dropFlood() {
    this.view.closed = 'closed for flooding';
    this.view.connected = false;
    this.socket?.close(FLOOD_CODE, 'too many messages');
    this.socket = undefined;
    this.leave();
  }

  private speak(pcm: Buffer) {
    if (pcm.length > MAX_AUDIO_MESSAGE_BYTES) {
      this.view.droppedBytes += pcm.length;
      return;
    }
    const lost = (this.relay ?? this.voice ?? this.early).push(pcm);
    this.view.droppedBytes += lost;
    this.view.receivedBytes += pcm.length - lost;
    // A relay records what is heard by itself.
    if (!this.relay && !lost) this.recording?.()?.push('agent', pcm);
  }

  private handle(request: ConnectorRequest) {
    switch (request.type) {
      case 'clear':
        return this.clear();
      case 'hangup':
        this.view.closed = `hung up by the connector${request.reason ? `: ${this.safeText(request.reason, MAX_REASON_LENGTH)}` : ''}`;
        return this.leave();
      case 'transfer':
        if (this.transferListener) return this.transferListener(request);
        return this.transferStatus({ transferId: request.id, status: 'failed', reason: 'unavailable' });
      case 'dial_status':
        return this.dialListener?.(request);
      case 'dtmf':
        // baileys-voip has no tones.
        return this.send({ type: 'error', request: 'dtmf', code: 'unavailable' });
    }
  }

  private clear() {
    this.early.clear();
    // What a relay has recorded is already in the player, and will be heard.
    if (!this.relay) this.recording?.()?.clearAgent();
    const dropped = (this.relay ?? this.voice)?.clear() ?? 0;
    this.view.droppedBytes += dropped;
    this.view.receivedBytes -= dropped;
  }

  private send(message: ApiMessage) {
    if (this.socket?.readyState !== SOCKET_OPEN) return;
    // The rest say how the call or a transfer goes: without them the connector could leave a phone line open.
    if (message.type === 'error' && this.socket.bufferedAmount > MAX_BACKLOG) return;
    this.socket.send(encodeMessage(message));
  }

  /** Text from outside, without the token, whole phone numbers or line breaks. */
  private safeText(text: string, maxLength = MAX_TEXT_LENGTH): string {
    const { token } = this.options;
    const withoutToken = token ? text.split(token).join('[redacted]') : text;
    return withoutToken
      .replace(/\d(?:[ ()-]{0,2}\d){4,}/g, (number) => `…${number.replace(/\D/g, '').slice(-4)}`)
      .replace(/\p{Cc}/gu, ' ')
      .slice(0, maxLength);
  }
}
