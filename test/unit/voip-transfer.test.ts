import { createAudioPlayer, createAudioResource, StreamType } from 'baileys-voip';
import { PassThrough } from 'stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@api/server.module', () => ({}));

import { parseConnectorMessage } from '@api/integrations/channel/whatsapp/voip/connector-protocol';
import { BridgeRecording } from '@api/integrations/channel/whatsapp/voip/bridge-recording';
import { VoiceRelay } from '@api/integrations/channel/whatsapp/voip/voice-relay';
import { voipTransferSchema } from '@validate/voip.schema';
import { validate } from 'jsonschema';
import { caught, FakeSocket } from '../fixtures/voip-fakes';
import { A, B, OWN, STRANGER, transferSetup, voice } from '../fixtures/voip-transfer';

const phone = (number = B) => ({ type: 'phone' as const, number });
const ask = (socket: FakeSocket, id = 't1', target: object = phone()) => socket.say({ type: 'transfer', id, target });
const dialStatus = (socket: FakeSocket, status: string, id = 't1', reason?: unknown) =>
  socket.say({ type: 'dial_status', id, status, reason });
/** Lets the checks of a request, which wait for the settings and the database, finish. */
const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('the messages of a transfer', () => {
  const parse = (message: unknown) => parseConnectorMessage(JSON.stringify({ v: 1, type: 'dial_status', id: 't1', ...(message as object) }));

  it('only lets known reasons in', () => {
    expect(parse({ status: 'ringing' })).toEqual({ type: 'dial_status', id: 't1', status: 'ringing' });
    expect(parse({ status: 'failed', reason: 'busy' })).toMatchObject({ reason: 'busy' });
    for (const reason of [undefined, 7, 'the provider says no', 'not_allowed', 'toString'])
      expect(parse({ status: 'failed', reason })).toMatchObject({ reason: 'unavailable' });
    for (const wrong of [{ status: 'completed' }, { status: 'ringing', id: 'a b' }, {}]) expect(parse(wrong)).toBeUndefined();
  });

  it('takes a call by one of its two ids', () => {
    const errors = (body: object) => validate(body, voipTransferSchema).errors.map(({ schema, stack }: any) => schema.description ?? stack);
    expect(errors({ callId: 'A1', target: phone() })).toEqual([]);
    expect(errors({ sessionId: 'a-1', target: phone() })).toEqual([]);
    for (const wrong of [{}, { callId: 'A1', sessionId: 'a-1' }])
      expect(errors({ ...wrong, target: phone() })).toContain('send callId or sessionId, not both');
    expect(errors({ callId: 'A1' })).toEqual(['instance requires property "target"']);
    expect(errors({ callId: 'A1', target: phone('346*') })).toHaveLength(1);
  });
});

describe('who can ask for a transfer, and to whom', () => {
  it('refuses a number that is not in the list with 403, and nobody dials', async () => {
    const { voip, active, said, notices, logger } = await transferSetup();
    const { id, socket } = await active();
    const error = await caught(() => voip.transfer({ callId: id }, phone(STRANGER)));
    expect(error).toMatchObject({ status: 403, error: 'Forbidden', limit: 'transferDestinations' });
    expect(error.message).toContain('ending in 0002');
    expect(said(socket, 'dial')).toEqual([]);
    // The connector did not ask for it, so it is not told either.
    expect(said(socket, 'transfer_status')).toEqual([]);
    expect(notices()).toMatchObject([{ callId: id, by: 'api', status: 'failed', reason: 'not_allowed' }]);
    expect(JSON.stringify([error.message, logger.info.mock.calls, logger.warn.mock.calls])).not.toContain(STRANGER);
  });

  it('lets nobody take a transfer by default, even if they can be called', async () => {
    const { voip, active, statuses } = await transferSetup({}, { transferDestinations: [] });
    const { id, socket } = await active();
    expect(await caught(() => voip.transfer({ callId: id }, phone()))).toMatchObject({ status: 403 });
    ask(socket);
    await settle();
    expect(statuses(socket)).toEqual([['t1', 'failed', 'not_allowed']]);
  });

  it('does not transfer a call to the person who is on it, nor to the instance', async () => {
    const transferDestinations = [phone(A), phone(OWN)];
    const { voip, active } = await transferSetup({}, { transferDestinations });
    const { id } = await active();
    for (const { number } of transferDestinations) {
      const error = await caught(() => voip.transfer({ callId: id }, phone(number)));
      expect(error).toMatchObject({ status: 403, message: expect.stringContaining('already on the call') });
    }
  });

  it('allows two requests per call, also counting those that were refused', async () => {
    const { voip, active, socketOf } = await withSocket();
    const { id } = await active();
    await caught(() => voip.transfer({ callId: id }, phone(STRANGER)));
    await voip.transfer({ callId: id }, phone());
    dialStatus(socketOf(), 'failed', voip.status(id)['transfer'].transferId);
    const error = await caught(() => voip.transfer({ callId: id }, phone()));
    expect(error).toMatchObject({ status: 429, limit: 'maxTransfersPerCall' });
  });

  it('stops at the limits of the day and of the person', async () => {
    const { voip, active } = await transferSetup({}, { maxTransfersPerCaller: 1 });
    const first = await active();
    await voip.transfer({ callId: first.id }, phone());
    await first.call.hangup();
    const second = await active();
    const error = await caught(() => voip.transfer({ callId: second.id }, phone()));
    expect(error).toMatchObject({ status: 429, limit: 'maxTransfersPerCaller' });
    expect(voip.status()).toMatchObject({ callsLastDay: { placed: 2, answered: 0, transferred: 1 } });
  });

  it('says why it cannot: unknown call, not answered yet, a group, no connector', async () => {
    const { voip, manager, active, sockets, statuses } = await transferSetup({}, { maxConcurrentCalls: 5 });
    expect(await caught(() => voip.transfer({ callId: 'NOBODY' }, phone()))).toMatchObject({ status: 404 });
    expect(await caught(() => voip.transfer({ sessionId: 'nobody' }, phone()))).toMatchObject({ status: 404 });

    await voip.place(`${A}@s.whatsapp.net`, { bridge: true });
    const ringing = manager.placed[0];
    expect(await caught(() => voip.transfer({ callId: ringing.id }, phone()))).toMatchObject({ status: 400, reason: 'unavailable' });
    ask(sockets[0]);
    await settle();
    expect(statuses(sockets[0])).toEqual([['t1', 'failed', 'unavailable']]);

    const group = await active();
    Object.assign(group.call, { isGroup: true });
    expect(await caught(() => voip.transfer({ callId: group.id }, phone()))).toMatchObject({ status: 400 });

    const alone = await active({});
    expect(await caught(() => voip.transfer({ callId: alone.id }, phone()))).toMatchObject({ status: 503, error: 'Service Unavailable' });
    await alone.call.hangup();
    expect(await caught(() => voip.transfer({ callId: alone.id }, phone()))).toMatchObject({ status: 400 });
  });

  it('takes one of two requests that come together, and the other is busy', async () => {
    const { voip, active, said, statuses } = await transferSetup();
    const { id, socket } = await active();
    const asking = caught(() => voip.transfer({ callId: id }, phone()).then(() => Promise.reject('accepted')));
    ask(socket, 't1');
    await settle();
    expect(await asking).toBe('accepted');
    expect(statuses(socket)).toContainEqual(['t1', 'failed', 'busy']);
    expect(said(socket, 'dial')).toHaveLength(1);
    expect(await caught(() => voip.transfer({ callId: id }, phone()))).toMatchObject({ status: 409, error: 'Conflict', reason: 'busy' });
  });

  it('goes back to having no transfer, and counts none, when the database fails', async () => {
    let down = true;
    const saveCalls = vi.fn(async () => {
      if (down && saveCalls.mock.calls.length > 1) throw new Error('database down');
    });
    const read = async () => ({ config: {}, limits: { allowedDestinations: ['*'], transferDestinations: [phone()] } });
    const settingsStore = { read, write: vi.fn(), saveAttempts: vi.fn(), saveCalls };
    const { voip, active, said } = await transferSetup({ settingsStore });
    const { id, socket } = await active();
    expect(await caught(() => voip.transfer({ callId: id }, phone()))).toMatchObject({ status: 400 });
    expect(said(socket, 'dial')).toEqual([]);
    expect(voip.status()).toMatchObject({ callsLastDay: { transferred: 0 } });
    down = false;
    await voip.transfer({ callId: id }, phone());
    expect(said(socket, 'dial')).toHaveLength(1);
  });
});

/** For the tests that need the socket of the last call. */
async function withSocket() {
  const all = await transferSetup();
  return { ...all, socketOf: () => all.sockets.at(-1) };
}

describe('a transfer to a phone', () => {
  it('asks the connector to dial, and joins both people when it answers', async () => {
    const { active, said, statuses, notices, view, heardBy } = await transferSetup({ maxCallSeconds: 200 });
    const { id, call, socket } = await active();
    await vi.advanceTimersByTimeAsync(20_500);
    ask(socket);
    await settle();
    expect(said(socket, 'dial')).toEqual([{ v: 1, type: 'dial', id: 't1', number: B, ringSeconds: 30, maxSeconds: 179 }]);
    dialStatus(socket, 'ringing');

    // Whoever was speaking goes on until the phone answers.
    socket.receive(voice(200, 0x22));
    await vi.advanceTimersByTimeAsync(300);
    expect(heardBy(call)).toEqual(voice(200, 0x22));

    dialStatus(socket, 'answered');
    expect(said(socket, 'dial_confirmed')).toEqual([{ v: 1, type: 'dial_confirmed', id: 't1' }]);
    expect(statuses(socket)).toEqual([
      ['t1', 'accepted', undefined],
      ['t1', 'in_progress', undefined],
    ]);
    expect(notices().map(({ status }) => status)).toEqual(['accepted', 'in_progress', 'completed']);
    expect(view(id).transfer).toEqual({ transferId: 't1', by: 'connector', target: phone(), status: 'completed' });

    // The socket stays open: the voice of the phone comes through it, without the cushion of an agent.
    expect(socket.close).not.toHaveBeenCalled();
    socket.receive(voice(60, 0x33));
    await vi.advanceTimersByTimeAsync(20);
    expect(heardBy(call)).toEqual(Buffer.concat([voice(200, 0x22), voice(60, 0x33)]));
    const before = socket.sent.length;
    call.receiverStream.write(voice(40, 0x44));
    await settle();
    expect(Buffer.concat(socket.sent.slice(before))).toEqual(voice(40, 0x44));

    // When the phone hangs up, the connector does it here.
    socket.say({ type: 'hangup' });
    await settle();
    expect(call.hangup).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('throws away what the agent still had to say when the phone answers', async () => {
    const { active, heardBy } = await transferSetup();
    const { call, socket } = await active();
    ask(socket);
    await settle();
    dialStatus(socket, 'ringing');
    socket.receive(voice(100, 0x22)); // Less than the cushion: it is still waiting.
    dialStatus(socket, 'answered');
    socket.receive(voice(60, 0x33));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(heardBy(call)).toEqual(voice(60, 0x33));
  });

  it('is unavailable with a connector that does not know how to dial', async () => {
    const { active, statuses } = await transferSetup();
    const { call, socket } = await active();
    ask(socket);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(statuses(socket)).toEqual([['t1', 'accepted', undefined]]);
    await vi.advanceTimersByTimeAsync(1);
    expect(statuses(socket).at(-1)).toEqual(['t1', 'failed', 'unavailable']);
    expect(call.hangup).not.toHaveBeenCalled();
  });

  it.each(['busy', 'declined', 'no_answer'])('goes on with the connector when the phone fails: %s', async (reason) => {
    const { active, statuses, view, heardBy } = await transferSetup();
    const { id, call, socket } = await active();
    ask(socket);
    await settle();
    dialStatus(socket, 'ringing');
    dialStatus(socket, 'failed', 't1', reason);
    expect(statuses(socket).at(-1)).toEqual(['t1', 'failed', reason]);
    expect(view(id)).toMatchObject({ status: 'active', transfer: { status: 'failed', reason } });
    socket.receive(voice(200, 0x22));
    await vi.advanceTimersByTimeAsync(300);
    expect(heardBy(call)).toEqual(voice(200, 0x22));
    // And it can try once more.
    ask(socket, 't2');
    await settle();
    expect(statuses(socket).at(-1)).toEqual(['t2', 'accepted', undefined]);
  });

  it('answers failed again to whatever comes after it gave up, and never joins that phone', async () => {
    const { active, statuses, said, view } = await transferSetup();
    const { id, socket } = await active();
    ask(socket);
    await settle();
    dialStatus(socket, 'ringing');
    dialStatus(socket, 'ringing'); // It does not get more time by repeating it.
    await vi.advanceTimersByTimeAsync(40_000);
    expect(statuses(socket).at(-1)).toEqual(['t1', 'failed', 'no_answer']);
    const told = statuses(socket).length;
    for (const status of ['answered', 'ringing', 'failed']) dialStatus(socket, status);
    expect(statuses(socket).slice(told)).toEqual([
      ['t1', 'failed', 'no_answer'],
      ['t1', 'failed', 'no_answer'],
    ]);

    // Nor while the second is on its way.
    ask(socket, 't2');
    await settle();
    dialStatus(socket, 'answered', 't1');
    expect(statuses(socket).at(-1)).toEqual(['t1', 'failed', 'unavailable']);
    expect(said(socket, 'dial_confirmed')).toEqual([]);
    expect(view(id).transfer).toMatchObject({ transferId: 't2', status: 'accepted' });
  });

  it('does not take an id twice in a call', async () => {
    const { active, statuses, said, view } = await transferSetup();
    const { id, socket } = await active();
    ask(socket);
    await settle();
    ask(socket); // `failed` would end the one in progress.
    await settle();
    expect(statuses(socket)).toEqual([['t1', 'accepted', undefined]]);
    expect(view(id).bridge.ignoredMessages).toBe(1);
    dialStatus(socket, 'failed');
    ask(socket);
    await settle();
    expect(statuses(socket).at(-1)).toEqual(['t1', 'failed', 'unavailable']);
    expect(said(socket, 'dial')).toHaveLength(1);
  });

  it.each([
    'the person hangs up',
    'the connector hangs up',
    'the connector closes',
    'the connector floods',
    'the instance disconnects',
  ])(
    'is abandoned when %s',
    async (end) => {
      const { voip, active, statuses, notices, said, view } = await transferSetup();
      const { id, call, socket } = await active();
      ask(socket);
      await settle();
      dialStatus(socket, 'ringing');
      if (end === 'the person hangs up') call.move('ended', { by: 'peer', reason: 'terminate' });
      if (end === 'the connector hangs up') {
        socket.receive(voice(1_000)); // Its goodbye is still being heard.
        socket.say({ type: 'hangup' });
      }
      if (end === 'the connector closes') socket.closeFromServer(1011, 'broken');
      if (end === 'the connector floods') for (let i = 0; i < 201; i++) socket.say({ type: 'dtmf', digits: '1' });
      if (end === 'the instance disconnects') await voip.detach();
      expect(notices().at(-1)).toMatchObject({ status: 'failed', reason: 'abandoned' });
      if (!/closes|floods/.test(end)) expect(statuses(socket).at(-1)).toEqual(['t1', 'failed', 'abandoned']);
      dialStatus(socket, 'answered');
      expect(said(socket, 'dial_confirmed')).toEqual([]);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(view(id).status).toBe('ended');
      expect(notices()).toHaveLength(3);
    },
  );

  it('never dials when the person hangs up while it is being allowed', async () => {
    let answer: (number: string) => void;
    const confirmedNumber = () => new Promise<string>((resolve) => (answer = resolve));
    const { voip, active, said, view } = await transferSetup({ confirmedNumber });
    const { id, call, socket } = await active();
    const asking = caught(() => voip.transfer({ callId: id }, phone()));
    await settle();
    call.move('ended', { by: 'peer', reason: 'terminate' });
    answer(A);
    expect(await asking).toMatchObject({ status: 400, reason: 'unavailable' });
    expect(said(socket, 'dial')).toEqual([]);
    expect(view(id).transfer).toMatchObject({ status: 'failed', reason: 'abandoned' });
    expect(voip.status()).toMatchObject({ callsLastDay: { transferred: 0 } });
  });

  it('hangs up if the phone was gone before the connector knew that it had the call', async () => {
    const { active, statuses } = await transferSetup();
    const { call, socket } = await active();
    ask(socket);
    await settle();
    dialStatus(socket, 'ringing');
    dialStatus(socket, 'answered');
    const told = statuses(socket).length;
    dialStatus(socket, 'answered');
    expect(call.hangup).not.toHaveBeenCalled();
    dialStatus(socket, 'failed');
    expect(call.hangup).toHaveBeenCalledOnce();
    expect(statuses(socket)).toHaveLength(told);
  });

  it('tells the connector even if it is behind with the audio', async () => {
    const { active, said, statuses } = await transferSetup();
    const { socket } = await active();
    socket.bufferedAmount = 10_000_000;
    ask(socket);
    await settle();
    dialStatus(socket, 'ringing');
    dialStatus(socket, 'answered');
    expect(statuses(socket)).toHaveLength(2);
    expect([said(socket, 'dial'), said(socket, 'dial_confirmed')]).toMatchObject([[{ id: 't1' }], [{ id: 't1' }]]);
    // Other answers are not worth more memory.
    socket.say({ type: 'dtmf', digits: '1' });
    expect(said(socket, 'error')).toEqual([]);
  });

  it('is asked for by the id of the session too, and the connector is told how it goes', async () => {
    const { voip, active, view, said, statuses } = await transferSetup();
    const { id, socket } = await active();
    const { transferId, ...answer } = await voip.transfer({ sessionId: view(id).bridge.sessionId }, phone());
    expect(answer).toEqual({ callId: id, status: 'accepted' });
    expect(transferId).toMatch(/^api-[0-9a-f-]{36}$/);
    expect(said(socket, 'dial')).toMatchObject([{ id: transferId, number: B }]);
    expect(statuses(socket)).toEqual([[transferId, 'accepted', undefined]]);
  });

  it('records the voice that is heard, and only that, when a burst throws away the oldest', async () => {
    const { voip, active, heardBy } = await transferSetup();
    const { id, call, socket } = await active();
    const recorded: Buffer[] = [];
    (voip as any).entries.get(id).mix = {
      push: (side: string, pcm: Buffer) => side === 'agent' && recorded.push(pcm),
      clearAgent: () => void recorded.splice(0),
      end: () => undefined,
    };
    ask(socket);
    await settle();
    dialStatus(socket, 'answered');
    for (let value = 1; value <= 10; value++) socket.receive(voice(60, value));
    await vi.advanceTimersByTimeAsync(20);
    // It is in the player, which does not give it back.
    socket.say({ type: 'clear' });
    expect(recorded.map((pcm) => pcm[0])).toEqual([7, 8, 9, 10]);
    expect(Buffer.concat(recorded)).toEqual(heardBy(call));
  });

  it('does not write in the log a phone that the connector used as an id', async () => {
    const { active, logger, said } = await transferSetup();
    const { socket } = await active();
    ask(socket, `${B}_1`);
    await settle();
    expect(said(socket, 'dial')).toMatchObject([{ id: `${B}_1` }]);
    expect(JSON.stringify([logger.info.mock.calls, logger.warn.mock.calls])).not.toContain(B);
  });

  it('works on a call that came in', async () => {
    const { voip, manager, sockets, said } = await transferSetup();
    const { ring, CALL_ID } = await import('../fixtures/voip-fakes');
    const { answered } = ring(manager);
    await voip.accept(CALL_ID, { bridge: true });
    answered.move('active');
    ask(sockets[0]);
    await settle();
    expect(said(sockets[0], 'dial')).toHaveLength(1);
  });
});

describe('the voice between two people', () => {
  /** Runs the relay on the real player, and returns the delay of every block that was heard, and in the recording. */
  async function relay(arrivesAt: (sent: number) => number, seconds: number) {
    const player = createAudioPlayer();
    const start = performance.now();
    const clock = () => performance.now() - start;
    const delays: number[] = [];
    const file: Buffer[] = [];
    const disk = new PassThrough();
    disk.on('data', (block: Buffer) => file.push(block));
    const recording = new BridgeRecording(disk);
    player.subscribe({
      ready: () => true,
      writeFrame: (frame: Int16Array) => {
        for (let i = 0; i < frame.length; i += 320) if (frame[i]) delays.push(clock() + (i / 320) * 20 - (frame[i] - 1_000) * 20);
      },
    } as any);
    const voices = new VoiceRelay(() => {
      const speaker = new PassThrough();
      const resource = createAudioResource(speaker, { inputType: StreamType.Raw });
      player.play(resource);
      return { speaker, resource };
    }, (pcm) => recording.push('agent', pcm));
    // Noise without a single silence, as in the street: nothing can be skipped.
    const blocks = Array.from({ length: seconds * 50 }, (_, i) => ({ at: arrivesAt(i * 20), pcm: new Int16Array(320).fill(1_000 + i) }));
    let late = 0;
    for (let now = 0; now < seconds * 1_000 + 500; now += 20) {
      await vi.advanceTimersByTimeAsync(start + now + 7 - performance.now());
      for (const block of blocks.filter(({ at }) => at >= now && at < now + 20)) late += voices.push(Buffer.from(block.pcm.buffer));
    }
    voices.stop();
    player.stop();
    recording.end();
    await vi.advanceTimersByTimeAsync(0);
    const recorded = Buffer.concat(file);
    const inFile = Array.from({ length: recorded.length / 640 }, (_, i) => [i, recorded.readInt16LE(i * 640)])
      .filter(([, value]) => value)
      .map(([i, value]) => (i - (value - 1_000)) * 20);
    return { delays, inFile, late, timers: vi.getTimerCount() };
  }

  it('is all heard, almost at once, on a clean line', async () => {
    const { delays, late, timers } = await relay((sent) => sent, 6);
    expect(delays).toHaveLength(300);
    expect(late).toBe(0);
    expect(Math.max(...delays)).toBeLessThanOrEqual(150);
    expect(timers).toBe(0);
  });

  it('is never more than a quarter of a second late, even after a stall in continuous noise', async () => {
    const { delays, late } = await relay((sent) => (sent >= 2_000 && sent < 2_500 ? 2_500 : sent), 10);
    // A frame of the player goes on top of what waits.
    expect(Math.max(...delays)).toBeLessThanOrEqual(250 + 60);
    expect(late).toBeGreaterThan(0);
    // What is left over at the end is less than a frame.
    expect(500 - delays.length - late / 640).toBeLessThan(3);
  });

  it('is recorded when it is heard, also after a stall', async () => {
    const { delays, inFile, late } = await relay((sent) => (sent >= 2_000 && sent < 3_000 ? 3_000 : sent), 10);
    expect(late).toBeGreaterThan(0);
    // The player may still have had a little when it was stopped.
    expect(inFile.length - delays.length).toBeGreaterThanOrEqual(0);
    expect(inFile.length - delays.length).toBeLessThanOrEqual(6);
    const apart = delays.map((delay, i) => Math.abs(delay - inFile[i]));
    expect(Math.max(...apart)).toBeLessThanOrEqual(120);
  });
});
