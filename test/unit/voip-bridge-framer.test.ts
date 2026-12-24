import { describe, expect, it, vi } from 'vitest';

import { parseConnectorMessage } from '@api/integrations/channel/whatsapp/voip/connector-protocol';
// Plain ES module of the separate bridge process (tools/voip-livekit-bridge), with no type declarations.
import { answeredOnce, reasonOf, transferMessage } from '../../tools/voip-livekit-bridge/control.mjs';
import { closeReason, FRAME_BYTES, Framer } from '../../tools/voip-livekit-bridge/framer.mjs';

describe('LiveKit bridge framer', () => {
  it('gives every 20 ms frame its own buffer, even when the chunk is a view into a bigger one', () => {
    // A pooled Buffer: the call audio sits at an offset inside a larger allocation.
    const pool = Buffer.alloc(8_192, 0xee);
    for (let i = 0; i < 2 * FRAME_BYTES + 100; i++) pool[512 + i] = i % 251;
    const chunk = pool.subarray(512, 512 + 2 * FRAME_BYTES + 100);

    const framer = new Framer();
    const frames: Int16Array[] = framer.push(chunk);

    expect(frames).toHaveLength(2);
    frames.forEach((frame, n) => {
      // rtc-node reads `frame.buffer` from its start, so the frame must be the whole buffer.
      expect(frame.byteOffset).toBe(0);
      expect(frame.buffer.byteLength).toBe(FRAME_BYTES);
      expect(Buffer.from(frame.buffer)).toEqual(chunk.subarray(n * FRAME_BYTES, (n + 1) * FRAME_BYTES));
    });
  });

  it('keeps the remainder for the next chunk', () => {
    const framer = new Framer();
    const first = Buffer.alloc(FRAME_BYTES - 40, 1);
    const second = Buffer.alloc(80, 2);
    expect(framer.push(first)).toHaveLength(0);
    const [frame] = framer.push(second);
    expect(Buffer.from(frame.buffer)).toEqual(Buffer.concat([first, second.subarray(0, 40)]));
    expect(framer.pending).toEqual(second.subarray(40));
  });

  it('keeps close reasons short and ASCII, as WebSocket requires', () => {
    const reason = closeReason(`socket error: ${'ñ'.repeat(200)}`);
    expect(Buffer.byteLength(reason)).toBeLessThanOrEqual(123);
    expect(reason).toMatch(/^[\x20-\x7e]*$/);
  });
});

describe('LiveKit bridge control messages', () => {
  const text = (message: unknown) => Buffer.from(JSON.stringify(message));

  it('asks for the agent once, when somebody answers and not while the phone rings', () => {
    const asked = vi.fn();
    const listen = answeredOnce(asked);
    listen(text({ v: 1, type: 'start' }), false);
    listen(Buffer.from('garbage'), false);
    listen(text({ v: 2, type: 'answered' }), false);
    expect(asked).not.toHaveBeenCalled();
    listen(text({ v: 1, type: 'answered' }), false);
    listen(Buffer.alloc(640), true);
    expect(asked).toHaveBeenCalledOnce();
  });

  it('takes the first audio as the answer from an Evolution without messages', () => {
    const asked = vi.fn();
    answeredOnce(asked)(Buffer.alloc(640), true);
    expect(asked).toHaveBeenCalledOnce();
  });

  it('says why LiveKit failed, without addresses, tokens or its own keys', () => {
    const token = 'eyJhbGciOiJIUzI1NiJ9.eyJpc3MiOiJhIn0.c2ln';
    const error = new Error(`invalid API key: key-1\nat wss://livekit.example/rtc?access_token=${token} with ${token}`);
    expect(reasonOf(error, ['key-1', 'secret-1'])).toBe('invalid API key: *** at (address) with ***');
    expect(reasonOf(undefined)).toBe('undefined');
    expect(reasonOf(new Error('x'.repeat(5_000)))).toHaveLength(300);
  });

  it.each([
    ['connect ECONNREFUSED 10.0.0.5:7880', 'connect ECONNREFUSED (address)'],
    ['connect ECONNREFUSED ::1:7880', 'connect ECONNREFUSED (address)'],
    ['getaddrinfo ENOTFOUND livekit', 'getaddrinfo ENOTFOUND (address)'],
    ['no route to 192.0.2.7', 'no route to (address)'],
    ['no answer from [2001:db8::1]:443', 'no answer from (address)'],
    ['no answer from livekit.example.test:443 in 10 s', 'no answer from (address) in 10 s'],
    ['the call ended at 10:00:42 with code 1006', 'the call ended at 10:00:42 with code 1006'],
  ])('the reason %j leaves the address out', (said, logged) => {
    expect(reasonOf(new Error(said))).toBe(logged);
  });

  it('turns what the agent sends to the room into a transfer that Evolution understands', () => {
    const target = { type: 'whatsapp', number: '15550100001' };
    const message = transferMessage(JSON.stringify({ id: 't1', target: { ...target, other: 1 }, type: 'hangup' }));
    expect(JSON.parse(message)).toEqual({ v: 1, type: 'transfer', id: 't1', target });
    expect(parseConnectorMessage(message)).toEqual({ type: 'transfer', id: 't1', target });
    for (const wrong of [
      'garbage',
      'null',
      '{}',
      '{"id":"t1"}',
      '{"id":1,"target":{"type":"phone","number":"1"}}',
      '{"id":"t1","target":{"type":"phone","number":1}}',
    ]) {
      expect(transferMessage(wrong)).toBeUndefined();
    }
  });
});
