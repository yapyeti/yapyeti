import { configService } from '@config/env.config';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const server = vi.hoisted(() => ({
  waMonitor: { waInstances: {} as Record<string, unknown> },
  prismaRepository: { instance: { findMany: vi.fn() } },
}));
vi.mock('@api/server.module', () => server);

// The route index goes first, as in src/main.ts: the cycle abstract.router -> @exceptions -> routes/index.router needs it.
import '@api/routes/index.router';
import { instanceLoggedGuard } from '@api/guards/instance.guard';

const name = 'shop';
const next = vi.fn();
const guard = (instanceName = name) =>
  instanceLoggedGuard({ baseUrl: '/instance', path: '/create', body: { instanceName } } as any, {} as any, next);

// Where the guard looks the name up, and what that place answers when the name is free and when it is taken.
const lookups = [
  {
    place: 'the database',
    saveInstances: false,
    lookup: server.prismaRepository.instance.findMany,
    free: [],
    taken: [{}],
  },
  {
    place: 'the database, with the sessions in Redis',
    saveInstances: true,
    lookup: server.prismaRepository.instance.findMany,
    free: [],
    taken: [{}],
  },
];

describe.each(lookups)(
  'guard of the instance creation, looking in $place',
  ({ saveInstances, lookup, free, taken }) => {
    beforeEach(() => {
      vi.resetAllMocks();
      server.waMonitor.waInstances = {};
      vi.spyOn(configService, 'get').mockReturnValue({ REDIS: { ENABLED: true, SAVE_INSTANCES: saveInstances } });
    });

    it('keeps an instance that is loaded while the name is being looked up', async () => {
      let answer: (value: unknown) => void;
      lookup.mockReturnValue(new Promise((resolve) => (answer = resolve)));
      const checking = guard();
      expect(lookup).toHaveBeenCalledOnce();

      const loaded = { instanceName: name };
      server.waMonitor.waInstances[name] = loaded;
      answer(free);
      await checking;

      expect(server.waMonitor.waInstances[name]).toBe(loaded);
    });

    it('lets a free name through', async () => {
      lookup.mockResolvedValue(free);
      await guard();
      expect(next).toHaveBeenCalledExactlyOnceWith();
    });

    it('rejects a name that is only stored', async () => {
      lookup.mockResolvedValue(taken);
      await expect(guard(` ${name} `)).rejects.toMatchObject({ status: 403 });
      expect(next).not.toHaveBeenCalled();
    });

    // The database takes some of them for a filter, that any instance meets.
    it.each([[{}], [['x']], [5], [null], [undefined]])(
      'rejects a name that is not a text: %j',
      async (instanceName) => {
        lookup.mockResolvedValue(taken);
        const body = { instanceName };
        const answer = instanceLoggedGuard({ baseUrl: '/instance', path: '/create', body } as any, {} as any, next);
        await expect(answer).rejects.toMatchObject({ status: 400 });
        expect(lookup).not.toHaveBeenCalled();
        expect(next).not.toHaveBeenCalled();
      },
    );

    it('rejects the name of a loaded instance and keeps it', async () => {
      const loaded = { instanceName: name };
      server.waMonitor.waInstances[name] = loaded;
      lookup.mockResolvedValue(free);

      await expect(guard()).rejects.toMatchObject({ status: 403 });
      expect(server.waMonitor.waInstances[name]).toBe(loaded);
    });
  },
);
