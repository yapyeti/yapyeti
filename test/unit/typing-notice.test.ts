import { MAX_ONLINE_MS, RESEND_MS, typingNotice } from '@api/services/typing-notice';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const A = '1001@s.whatsapp.net';
const B = '1002@s.whatsapp.net';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function setup() {
  const log: string[] = [];
  const socket: any = {
    sendPresenceUpdate: vi.fn(async (type: string, jid?: string) => void log.push(jid ? `${type} ${jid}` : type)),
    presenceSubscribe: vi.fn(async (jid: string) => void log.push(`subscribe ${jid}`)),
  };
  return { log, socket };
}

it('repeats the notice every 10 seconds until it ends', async () => {
  const { log, socket } = setup();
  const notice = typingNotice(socket, A);
  await notice.show('recording');
  await vi.advanceTimersByTimeAsync(RESEND_MS * 2 + 500);
  await notice.end();
  await vi.advanceTimersByTimeAsync(RESEND_MS * 5);
  const recording = `recording ${A}`;
  expect(log).toEqual(['available', `subscribe ${A}`, recording, recording, recording, `paused ${A}`, 'unavailable']);
});

it('goes online once and stops repeating while it pauses', async () => {
  const { log, socket } = setup();
  const notice = typingNotice(socket, A);
  await notice.show('composing');
  await notice.pause();
  await vi.advanceTimersByTimeAsync(RESEND_MS * 3);
  await notice.show('composing');
  await notice.end();
  await notice.end();
  const typed = [`composing ${A}`, `paused ${A}`];
  expect(log).toEqual(['available', `subscribe ${A}`, ...typed, ...typed, 'unavailable']);
});

it('stays online until the last of two chats ends', async () => {
  const { log, socket } = setup();
  const [first, second] = [typingNotice(socket, A), typingNotice(socket, B)];
  await first.show('composing');
  await second.show('composing');
  await first.end();
  expect(log).not.toContain('unavailable');
  await second.end();
  expect(log.filter((entry) => entry === 'unavailable')).toHaveLength(1);
});

it('goes offline even when the notice itself fails', async () => {
  const { log, socket } = setup();
  const sendPresence = socket.sendPresenceUpdate.getMockImplementation();
  socket.sendPresenceUpdate.mockImplementation(async (type: string, jid?: string) => {
    if (jid) throw new Error('closed');
    return sendPresence(type);
  });
  const notice = typingNotice(socket, A);
  await expect(notice.show('composing')).rejects.toThrow('closed');
  await notice.end();
  expect(log.at(-1)).toBe('unavailable');
});

it('ends by itself after two minutes', async () => {
  const { log, socket } = setup();
  await typingNotice(socket, A).show('composing');
  await vi.advanceTimersByTimeAsync(MAX_ONLINE_MS + 1);
  expect(log.slice(-2)).toEqual([`paused ${A}`, 'unavailable']);
  const { length } = log;
  await vi.advanceTimersByTimeAsync(RESEND_MS * 5);
  expect(log).toHaveLength(length);
});

it('does nothing when it was never shown', async () => {
  const { log, socket } = setup();
  await typingNotice(socket, A).end();
  expect(log).toEqual([]);
});
