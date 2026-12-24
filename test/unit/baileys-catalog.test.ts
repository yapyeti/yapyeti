import { Boom } from '@hapi/boom';
import { describe, expect, it, vi } from 'vitest';

// The channel services and server.module import each other; the module is not needed here.
vi.mock('@api/server.module', () => ({ chatbotController: { emit: vi.fn() } }));

import { BaileysStartupService } from '@api/integrations/channel/whatsapp/whatsapp.baileys.service';

const jid = ['5511', '900000001'].join('') + '@s.whatsapp.net';
const moreCursor = btoa(JSON.stringify({ pagination_cursor: btoa(JSON.stringify({ fetcher_has_more: true })) }));

function fakeService(client: Record<string, any>) {
  const service = Object.create(BaileysStartupService.prototype);
  Object.assign(service, {
    instance: { name: 'baileys-test' },
    instanceId: 'instance-id',
    logger: { log: vi.fn(), error: vi.fn(), verbose: vi.fn(), warn: vi.fn(), info: vi.fn() },
    client: { getBusinessProfile: vi.fn(async () => ({ wid: jid })), ...client },
    whatsappNumber: vi.fn(async () => [{ jid, exists: true, name: 'Example' }]),
  });
  return service;
}

const refused = () => new Boom('not-allowed', { data: 405 });

describe('BaileysStartupService.fetchCatalog', () => {
  it('stays Business and gives the real error when only the catalog fails', async () => {
    const service = fakeService({ getCatalog: vi.fn().mockRejectedValue(refused()) });

    expect(await service.fetchCatalog('baileys-test', { number: jid })).toEqual({
      wuid: jid,
      numberExists: true,
      isBusiness: true,
      catalogLength: 0,
      catalog: [],
      catalogError: { code: 405, reason: 'not-allowed' },
    });
  });

  it('is not Business only when the profile says so', async () => {
    const service = fakeService({
      getBusinessProfile: vi.fn(async () => undefined),
      getCatalog: vi.fn(async () => ({ products: [], nextPageCursor: undefined })),
    });

    const result = await service.fetchCatalog('baileys-test', { number: jid });

    expect(result.isBusiness).toBe(false);
    expect(result).not.toHaveProperty('catalogError');
  });

  it('answers with the error, not with "not Business", when the profile cannot be read', async () => {
    const service = fakeService({ getBusinessProfile: vi.fn().mockRejectedValue(refused()), getCatalog: vi.fn() });

    await expect(service.fetchCatalog('baileys-test', { number: jid })).rejects.toMatchObject({
      status: 400,
      message: ['Error fetching business profile', { code: 405, reason: 'not-allowed' }],
    });
    expect(service.client.getCatalog).not.toHaveBeenCalled();
  });

  it('keeps the products already read when a later page fails', async () => {
    const getCatalog = vi
      .fn()
      .mockResolvedValueOnce({ products: [{ id: 'P1' }], nextPageCursor: moreCursor })
      .mockRejectedValueOnce(refused());
    const result = await fakeService({ getCatalog }).fetchCatalog('baileys-test', { number: jid });

    expect(getCatalog).toHaveBeenNthCalledWith(2, { jid, limit: 10, cursor: moreCursor });
    expect(result).toEqual(
      expect.objectContaining({
        catalogLength: 1,
        catalog: [{ id: 'P1' }],
        catalogError: { code: 405, reason: 'not-allowed' },
      }),
    );
  });

  it('takes a cursor it cannot read as the last page, not as a refusal of WhatsApp', async () => {
    const getCatalog = vi.fn(async () => ({ products: [{ id: 'P1' }], nextPageCursor: 'not base64 json' }));
    const result = await fakeService({ getCatalog }).fetchCatalog('baileys-test', { number: jid });

    expect(result).toEqual(expect.objectContaining({ catalogLength: 1 }));
    expect(result).not.toHaveProperty('catalogError');
  });

  it.each([
    Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }),
    Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } }),
  ])('does not take a network error of the catalog server for a closed connection (%s)', async (error) => {
    const service = fakeService({ getCatalog: vi.fn().mockRejectedValue(error) });

    expect((await service.fetchCatalog('baileys-test', { number: jid })).catalogError).toEqual({
      code: null,
      reason: 'The catalog server could not be reached (ECONNRESET)',
    });
  });

  it('stops 45 seconds after starting, with the products already read', async () => {
    vi.useFakeTimers();
    const slow = () => new Promise((resolve) => setTimeout(resolve, 30_000, { products: [{ id: 'P1' }], nextPageCursor: moreCursor }));
    const settled = vi.fn();
    fakeService({ getCatalog: vi.fn(slow) }).fetchCatalog('baileys-test', { number: jid }).then(settled);

    await vi.advanceTimersByTimeAsync(45_000);
    vi.useRealTimers();

    expect(settled).toHaveBeenCalledWith(
      expect.objectContaining({ catalogLength: 1, catalogError: expect.objectContaining({ code: 408 }) }),
    );
  });

  it('reads at most five pages', async () => {
    const getCatalog = vi.fn(async () => ({ products: [{ id: 'P' }], nextPageCursor: moreCursor }));

    const result = await fakeService({ getCatalog }).fetchCatalog('baileys-test', { number: jid });
    expect(result).toMatchObject({ catalogLength: 5, hasMore: true });

    getCatalog.mockResolvedValueOnce({ products: [{ id: 'P' }], nextPageCursor: undefined as any });
    expect(await fakeService({ getCatalog }).fetchCatalog('baileys-test', { number: jid })).not.toHaveProperty('hasMore');
  });
});

describe('BaileysStartupService.fetchCollections', () => {
  it('asks for at most 20 collections of that account and returns them', async () => {
    const collections = [{ id: 'C1', name: 'Ofertas', products: [], status: 'APPROVED' }];
    const service = fakeService({ getCollections: vi.fn(async () => ({ collections })) });

    const result = await service.fetchCollections('baileys-test', { number: jid, limit: 50 });

    expect(service.client.getCollections).toHaveBeenCalledWith(jid, 20);
    expect(result).toEqual(expect.objectContaining({ isBusiness: true, collectionsLength: 1, collections }));
    expect(result).not.toHaveProperty('collectionsError');
  });

  it('stays Business and gives the real error when only the collections fail', async () => {
    const service = fakeService({ getCollections: vi.fn().mockRejectedValue(refused()) });

    expect(await service.fetchCollections('baileys-test', { number: jid })).toEqual({
      wuid: jid,
      name: 'Example',
      numberExists: true,
      isBusiness: true,
      collectionsLength: 0,
      collections: [],
      collectionsError: { code: 405, reason: 'not-allowed' },
    });
  });
});
