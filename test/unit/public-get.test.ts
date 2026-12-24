import { afterEach, describe, expect, it, vi } from 'vitest';

const refs = vi.hoisted(() => ({ check: vi.fn() }));
vi.mock('@utils/outboundAddress', () => ({ assertPublicUrl: refs.check }));

import { publicGet } from '@utils/publicGet';
import axios from 'axios';

afterEach(() => vi.restoreAllMocks());

describe('an address that is asked for through a proxy', () => {
  const ask = (signal: AbortSignal) => publicGet('http://slow.example.test/a.jpg', { signal }, {} as any, 5);

  it('does not wait for its name longer than the whole request', async () => {
    const get = vi.spyOn(axios, 'get');
    // It fails when nobody waits for it any more: Vitest does not allow an error that nobody takes.
    refs.check.mockImplementation(
      () => new Promise((_, reject) => setTimeout(() => reject(new Error('the name was not found')), 600)),
    );
    const started = Date.now();
    await expect(ask(AbortSignal.timeout(50))).rejects.toMatchObject({ name: 'TimeoutError' });
    expect(Date.now() - started).toBeLessThan(400);
    await new Promise((resolve) => setTimeout(resolve, 650));
    expect(get).not.toHaveBeenCalled();
  });

  it('is not asked for when the time ended before', async () => {
    const get = vi.spyOn(axios, 'get');
    refs.check.mockResolvedValue(undefined);
    await expect(ask(AbortSignal.abort(new Error('late')))).rejects.toThrow('late');
    expect(get).not.toHaveBeenCalled();
  });

  it('says why its name is refused, and leaves nothing waiting on the signal', async () => {
    refs.check.mockRejectedValue(new Error('internal'));
    const { signal } = new AbortController();
    const [added, removed] = [vi.spyOn(signal, 'addEventListener'), vi.spyOn(signal, 'removeEventListener')];
    await expect(ask(signal)).rejects.toThrow('internal');
    expect(added).toHaveBeenCalledTimes(1);
    expect(removed).toHaveBeenCalledWith('abort', added.mock.calls[0][1]);
  });
});
