import { EventEmitter } from 'events';
import { readdirSync } from 'fs';
import { join } from 'path';
import { PassThrough, Readable } from 'stream';
import { vi } from 'vitest';

import type { VoipCallState, VoipCallStatus } from '@api/integrations/channel/whatsapp/voip/voip.types';

export const CALL_ID = 'A1B2C3D4E5F60718293A4B5C6D7E8F90';

/** The only recording of a call in the folder of its instance. */
export function recordingOf(folder: string, callId = CALL_ID): string {
  const names = readdirSync(folder).filter((name) => name.startsWith(`${callId}.`) && name.endsWith('.wav'));
  if (names.length !== 1) throw new Error(`${names.length} recordings of ${callId}`);
  return join(folder, names[0]);
}

/** The error the call threw or rejected with (Evolution's HTTP exceptions throw plain objects). */
export async function caught(run: () => unknown): Promise<any> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error('expected a throw');
}

export class FakeCall extends EventEmitter {
  state: VoipCallState;
  readonly receiverStream = new PassThrough();
  readonly receiver = { subscribe: vi.fn(() => this.receiverStream as Readable) };
  readonly subscribe = vi.fn();
  readonly hangup = vi.fn(async () => this.move('ended', { by: 'local' }));
  readonly stats = vi.fn(() => ({ codec: 'mlow', rtpReceived: 120, audioFramesDecoded: 118 }));

  constructor(
    readonly id: string,
    readonly peer: string,
    status: VoipCallStatus,
  ) {
    super();
    this.state = { status };
  }

  get status() {
    return this.state.status;
  }

  /** The other side declines it. */
  decline() {
    this.move('ended', { by: 'peer', reason: 'declined' });
  }

  move(status: VoipCallStatus, endReason?: VoipCallState['endReason']) {
    const from = this.state;
    this.state = { status, endReason };
    if (status === 'ended') this.receiverStream.end();
    this.emit('stateChange', from, this.state);
  }
}

export class FakeManager extends EventEmitter {
  readonly ringing = new Map<string, any>();
  readonly placed: FakeCall[] = [];
  readonly place = vi.fn(async (jid: string) => {
    // As in WhatsApp, no two calls share an id, not even with one that is ringing.
    const others = this.placed.length + this.ringing.size;
    const call = new FakeCall(others ? `${CALL_ID}${others}` : CALL_ID, jid, 'offering');
    this.placed.push(call);
    return call;
  });
  readonly destroy = vi.fn(async () => undefined);
}

export class FakeSocket extends EventEmitter {
  readyState = 0;
  bufferedAmount = 0;
  binaryType = 'blob';
  /** Audio, and control messages apart. */
  readonly sent: Buffer[] = [];
  readonly messages: any[] = [];
  readonly send = vi.fn((data: Uint8Array | string) => {
    if (typeof data === 'string') this.messages.push(JSON.parse(data));
    else this.sent.push(Buffer.from(data));
  });
  readonly close = vi.fn(() => this.closeFromServer(1000, 'closed by Evolution'));

  constructor(
    readonly url: string,
    readonly headers: Record<string, string>,
  ) {
    super();
  }

  addEventListener(type: string, listener: (event: any) => void) {
    this.on(type, listener);
  }

  open() {
    this.readyState = 1;
    this.emit('open', {});
  }

  receive(pcm: Buffer) {
    this.emit('message', { data: pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.length) });
  }

  say(message: unknown) {
    this.emit('message', { data: typeof message === 'string' ? message : JSON.stringify({ v: 1, ...(message as object) }) });
  }

  closeFromServer(code: number, reason: string) {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.emit('close', { code, reason });
  }
}

export function ring(manager: FakeManager, options: { isGroup?: boolean } = {}) {
  const answered = new FakeCall(CALL_ID, '34600000000:3@s.whatsapp.net', 'connecting');
  const incoming = {
    id: CALL_ID,
    from: '34600000000:3@s.whatsapp.net',
    caller: '111@lid',
    callerPn: '34600000000@s.whatsapp.net',
    name: 'Ana',
    isVideo: false,
    isGroup: !!options.isGroup,
    accept: vi.fn(async () => answered),
    reject: vi.fn(async () => undefined),
  };
  manager.ringing.set(CALL_ID, incoming);
  manager.emit('incoming', incoming);
  return { incoming, answered };
}
