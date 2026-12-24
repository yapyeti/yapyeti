import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';

vi.mock('@api/server.module', () => ({}));

import { TemplateService } from '@api/services/template.service';

afterEach(() => vi.restoreAllMocks());

const a = { instanceName: 'a' };
const b = { instanceName: 'b' };

function service() {
  const waInstances = {
    a: { instance: { id: 'id-a', businessId: 'account-a', token: 'token-a' } },
    b: { instance: { id: 'id-b', businessId: 'account-b', token: 'token-b' } },
  };
  const prisma = { template: { deleteMany: vi.fn() } };
  const config = { get: () => ({ URL: 'https://graph.example', VERSION: 'v1' }) };
  return new TemplateService({ waInstances } as any, prisma as any, config as any);
}

it('each request uses the account of its own instance', async () => {
  const get = vi.spyOn(axios, 'get').mockImplementation(async (url, { headers }: any) => ({
    data: { data: [`${url.split('/')[4]} ${headers.Authorization}`] },
  }));
  const one = service();
  expect(await Promise.all([one.find(a as any), one.find(b as any)])).toEqual([
    ['account-a Bearer token-a'],
    ['account-b Bearer token-b'],
  ]);
  expect(get).toHaveBeenCalledTimes(2);
});

it('lists the templates of every page', async () => {
  const get = vi.spyOn(axios, 'get').mockImplementation(async (_url, { params }: any) => {
    const page = Number(params?.after ?? 0);
    const paging = page < 2 ? { cursors: { after: `${page + 1}` }, next: 'https://elsewhere.example' } : { cursors: { after: 'x' } };
    return { data: { data: [`page ${page}`], paging } };
  });
  expect(await service().find(a as any)).toEqual(['page 0', 'page 1', 'page 2']);
  // Meta gives 25 in a page if it is not told how many.
  for (const [, { params }] of get.mock.calls as any) expect(params.limit).toBe(100);
  for (const [url] of get.mock.calls) expect(url).toBe('https://graph.example/v1/account-a/message_templates');
});

it('ends when Meta repeats a page', async () => {
  vi.spyOn(axios, 'get').mockImplementation(async () => ({
    data: { data: ['one'], paging: { cursors: { after: 'same' }, next: 'x' } },
  }));
  expect(await service().find(a as any)).toEqual(['one', 'one']);
});

it.each([0, 1])('a page of error that is not of Meta is not a shorter list (pages before it: %i)', async (before) => {
  const get = vi.spyOn(axios, 'get');
  if (before) get.mockResolvedValueOnce({ data: { data: ['one'], paging: { cursors: { after: '1' }, next: 'x' } } });
  get.mockRejectedValue({ response: { status: 503, data: '<html>Service Unavailable</html>' } });
  await expect(service().find(a as any)).rejects.toThrow('Error to find templates');
});

it('says that Meta refused, on the first page and on another', async () => {
  const refused = { response: { data: { error: { message: 'Invalid token', code: 190 } } } };
  const get = vi.spyOn(axios, 'get').mockRejectedValue(refused);
  await expect(service().find(a as any)).rejects.toMatchObject({ template: { code: 190 } });

  get.mockReset().mockResolvedValueOnce({ data: { data: ['one'], paging: { cursors: { after: '1' }, next: 'x' } } });
  get.mockRejectedValue(refused);
  await expect(service().find(a as any)).rejects.toMatchObject({ template: { code: 190 } });
});
