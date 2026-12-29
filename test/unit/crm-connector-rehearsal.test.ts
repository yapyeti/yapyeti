import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { openWorkspace, readNote, rehearse } from '../crm/twenty-rehearsal.mjs';
import { START, TWENTY_KEY, WORKSPACE } from '../fixtures/crm-connector';
import { type Can, startTwenty, type Twenty } from '../fixtures/fake-twenty';

/** The rehearsal with a real Twenty, against the simulated one and a Docker that starts nothing. */

describe('the steps of the rehearsal', () => {
  const ROLE_KEY = 'key-with-its-own-role-only-for-tests';
  /** A key with a role that can be changed. What is said of one object goes before what is said of all. */
  const roleIn = (twenty: Twenty) => async () => {
    const own: Record<string, { reads: boolean; destroys: boolean }> = {};
    let destroysAll = true;
    const can: Can = (method, type) => {
      const said = own[type] ?? { reads: true, destroys: destroysAll };
      return method === 'DELETE' ? said.destroys : said.reads;
    };
    twenty.roles.set(ROLE_KEY, can);
    const types: Record<string, string> = { note: 'notes', timelineActivity: 'timelineActivities' };
    return {
      token: ROLE_KEY,
      destroysAll: async (is: boolean) => void (destroysAll = is),
      allow: async (name: string, said: { reads: boolean; destroys: boolean }) => void (own[types[name]] = said),
    };
  };
  const run = async (prepare: (twenty: Twenty) => void = () => undefined) => {
    let now = START;
    const twenty = await startTwenty(TWENTY_KEY, { now: () => now });
    prepare(twenty);
    const lines: string[] = [];
    const wrong = await rehearse({
      ...{ url: twenty.url, workspaceId: WORKSPACE, key: TWENTY_KEY },
      ...{ expiredKey: 'expired-key-only-for-tests', revokedKey: 'revoked-key-only-for-tests' },
      openRole: roleIn(twenty),
      log: (line: string) => lines.push(line),
      now: () => now,
      sleep: async (ms: number) => void (now += ms),
    });
    await twenty.stop();
    return { wrong, lines, failed: lines.filter((line) => line.startsWith('NO')) };
  };

  it('all go well with the simulated Twenty', async () => {
    const { wrong, lines, failed } = await run();
    expect(failed).toEqual([]);
    expect(wrong).toBe(0);
    expect(lines.length).toBeGreaterThan(20);
    const [erased] = lines.filter((line) => line.startsWith('ok  to erase deletes the note for ever'));
    expect(erased).toMatch(
      /with the text in (properties|linkedRecordCachedName), (properties|linkedRecordCachedName)\. Of the one deleted by hand, it keeps 2 lines and shows/,
    );
    expect(lines.join('\n')).toContain('it is enough to destroy also the timeline');
  });

  it('see what the timeline keeps of a note, if nobody deletes it', async () => {
    const { failed } = await run((twenty) => {
      twenty.trouble = ({ method, path }) =>
        method === 'DELETE' && path === '/rest/timelineActivities'
          ? { status: 200, body: { data: { deleteTimelineActivities: [] } } }
          : undefined;
    });
    expect(failed.join('\n')).toMatch(/NO {2}to erase .*: nothing of the notes has to be in the timeline/);
  });

  it('say which ones go wrong, go on, and do not show the key', async () => {
    const { wrong, lines, failed } = await run((twenty) => {
      twenty.trouble = ({ path }) =>
        path === '/rest/notes' ? { status: 400, body: { error: TWENTY_KEY } } : undefined;
    });
    expect(wrong).toBe(failed.length);
    expect(failed.join('\n')).toContain('NO  the check reads the three things that it needs');
    expect(lines.at(-1)).toMatch(/^ok {2}when the requests are used up/);
    expect(lines.join('\n')).not.toContain(TWENTY_KEY);
    expect(lines.join('\n')).not.toContain(ROLE_KEY);
  });

  it('use up the requests again if Twenty takes more of them before the connector asks', async () => {
    let refusals = 0;
    const { failed, lines } = await run((twenty) => {
      twenty.trouble = ({ at }) => {
        const isOver = twenty.requests.filter((one) => one.at > at - 60_000).length > 100;
        if (!isOver || refusals++) return undefined;
        twenty.requests.length = 0;
        return { status: 429 };
      };
    });
    expect(refusals).toBeGreaterThan(1);
    expect(failed).toEqual([]);
    expect(lines.at(-1)).toMatch(/^ok {2}when the requests are used up/);
  });

  it('see whatever in a note is more than plain text', () => {
    const read = (...content: object[]) => readNote({ bodyV2: { tiptap: JSON.stringify({ type: 'doc', content }) } });
    const text = (said: string, ...marks: string[]) => ({
      type: 'text',
      text: said,
      marks: marks.map((type) => ({ type })),
    });
    const plain = { type: 'paragraph', content: [text('one'), { type: 'hardBreak' }, text('two')] };
    expect(read(plain, { type: 'paragraph' }, plain)).toEqual({ lines: ['one', 'two', 'one', 'two'], extras: [] });
    expect(read({ type: 'heading', content: [text('a title')] }).extras).toEqual(['heading']);
    expect(read({ type: 'paragraph', content: [text('pay here', 'link')] }).extras).toHaveLength(1);
    expect(read({ type: 'image' }).extras).toEqual(['image']);
    expect(readNote({ bodyV2: { tiptap: null } })).toEqual({ lines: [], extras: [] });
  });

  it('begin with a workspace and three keys, asked for as the panel of Twenty does', async () => {
    const asked: Array<{ name: string; authorization?: string; variables: any }> = [];
    let keys = 0;
    const session = (token: string) => ({ tokens: { accessOrWorkspaceAgnosticToken: { token } } });
    const answers: Record<string, () => object> = {
      signUp: () => session('of-the-person'),
      signUpInNewWorkspace: () => ({ loginToken: { token: 'to-enter' }, workspace: { id: WORKSPACE } }),
      getAuthTokensFromLoginToken: () => session('of-the-workspace'),
      activateWorkspace: () => ({ id: WORKSPACE }),
      getApiKeyRoles: () => [
        { id: 'member', canDestroyAllObjectRecords: false },
        { id: 'admin', canDestroyAllObjectRecords: true },
      ],
      createApiKey: () => ({ id: `key-${++keys}` }),
      generateApiKeyToken: () => ({ token: `token-${keys}` }),
      revokeApiKey: () => ({ id: 'key-3' }),
      createOneRole: () => ({ id: 'own-role' }),
      objects: () => ({
        edges: [
          { node: { id: 'of-the-notes', nameSingular: 'note' } },
          { node: { id: 'of-the-timeline', nameSingular: 'timelineActivity' } },
        ],
      }),
      updateOneRole: () => ({ id: 'own-role' }),
      upsertObjectPermissions: () => [{ objectMetadataId: 'of-the-notes' }],
    };
    const server = http.createServer(async (req, res) => {
      let text = '';
      for await (const chunk of req) text += chunk;
      const { query, variables } = JSON.parse(text);
      const name = /\{\s*(\w+)/.exec(query)[1];
      asked.push({ name, authorization: req.headers.authorization, variables });
      res.end(JSON.stringify({ data: { [name]: answers[name]() } }));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const { openRole, ...opened } = await openWorkspace(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    const first = asked.splice(0);
    const role = await openRole();
    await role.destroysAll(false);
    await role.allow('note', { reads: true, destroys: false });
    await role.allow('timelineActivity', { reads: true, destroys: true });
    await expect(role.allow('nothing', { reads: true, destroys: true })).rejects.toThrow('an object nothing');
    server.closeAllConnections();
    server.close();

    expect(role.token).toBe('token-4');
    expect(asked.map(({ name }) => name)).toEqual([
      ...['createOneRole', 'objects', 'createApiKey', 'generateApiKeyToken'],
      ...['updateOneRole', 'upsertObjectPermissions', 'upsertObjectPermissions'],
    ]);
    expect(asked[2].variables.input.roleId).toBe('own-role');
    expect(asked[4].variables.input).toEqual({ id: 'own-role', update: { canDestroyAllObjectRecords: false } });
    expect(asked[5].variables.input).toEqual({
      roleId: 'own-role',
      objectPermissions: [
        {
          objectMetadataId: 'of-the-notes',
          ...{ canReadObjectRecords: true, canUpdateObjectRecords: true },
          ...{ canSoftDeleteObjectRecords: true, canDestroyObjectRecords: false },
        },
      ],
    });
    // Twenty forgets the ones that a request does not have.
    const { objectPermissions } = asked[6].variables.input;
    expect(objectPermissions.map((one: any) => [one.objectMetadataId, one.canDestroyObjectRecords])).toEqual([
      ['of-the-notes', false],
      ['of-the-timeline', true],
    ]);
    expect(opened).toEqual({ workspaceId: WORKSPACE, key: 'token-1', expiredKey: 'token-2', revokedKey: 'token-3' });
    expect(first.map(({ authorization }) => authorization).slice(0, 4)).toEqual([
      undefined,
      'Bearer of-the-person',
      undefined,
      'Bearer of-the-workspace',
    ]);
    expect(first.filter(({ name }) => name === 'createApiKey').map(({ variables }) => variables.input.roleId)).toEqual(
      Array(3).fill('admin'),
    );
    expect(first.at(-1)).toMatchObject({ name: 'revokeApiKey', variables: { input: { id: 'key-3' } } });
  });
});

describe('the computer of the rehearsal', () => {
  let folder: string;
  let child: ChildProcess;
  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'yy-rehearsal-test-'));
    for (const kind of ['bin', 'container', 'volume', 'network', 'image']) mkdirSync(join(folder, kind));
    symlinkSync(resolve('test/crm/stand-in-docker.sh'), join(folder, 'bin/docker'));
  });
  /** The script and whatever it left going, which are the group of processes that began with it. */
  const signal = (name: NodeJS.Signals | 0) => process.kill(-child.pid, name);
  afterEach(() => {
    // Without the stand-in in its folder, what goes on after a test that did not end would call the real Docker.
    try {
      signal('SIGKILL');
    } catch {
      // Nobody is left, as it should be.
    }
    rmSync(folder, { recursive: true, force: true });
  });

  const start = (env: Record<string, string> = {}, ...args: string[]) => {
    const own = {
      ...{ STATE: folder, REPORT: join(folder, 'report.txt'), PATH: `${folder}/bin:${process.env.PATH}` },
      LOOK_EVERY: '1',
    };
    child = spawn('bash', ['test/crm/twenty-with-docker.sh', ...args], {
      ...{ env: { ...own, ...env }, stdio: 'pipe', detached: true },
    });
    let said = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => (said += chunk));
    return once(child, 'exit').then(([code]) => ({ code: code as number, said }));
  };
  const left = () => ['container', 'volume', 'network', 'image'].flatMap((kind) => readdirSync(join(folder, kind)));
  const calls = () => readFileSync(join(folder, 'calls'), 'utf8').trim().split('\n');
  const began = () => calls().filter((call) => /^(run|create) /.test(call));

  it('has limits, no privileges, no ports and no way out, and leaves nothing', async () => {
    const { code, said } = await start();
    expect(said).toContain('clean: nothing is left of yapyeti-crm-twenty');
    expect(code).toBe(0);
    expect(left()).toEqual([]);

    expect(began().map((call) => /--network-alias (\S+)/.exec(call)[1])).toEqual([
      'db',
      'redis',
      'twenty',
      'worker',
      'rehearsal',
    ]);
    for (const call of began()) {
      expect(call).toContain('--network yapyeti-crm-twenty ');
      expect(call).toContain('--cpuset-cpus 0-3 ');
      expect(call).toContain('--pull never ');
      expect(call).toContain('--cap-drop ALL --security-opt no-new-privileges ');
      expect(call).toContain('--log-opt max-size=10m ');
      expect(call).toMatch(/ \S+:\S+@sha256:[0-9a-f]{64} /);
      expect(call).not.toMatch(/--privileged|--publish|--cap-add|--device|docker\.sock| -[pPv] |=host/);
    }
    const sizes = began().map((call) => /--memory (\d+)([gm]) --memory-swap \1\2 /.exec(call));
    const total = sizes.reduce((sum, [, size, unit]) => sum + Number(size) * (unit === 'g' ? 1024 : 1), 0);
    expect(total).toBeLessThanOrEqual(6 * 1024);
    const networks = calls().filter((call) => call.startsWith('network create'));
    expect(networks).toEqual([expect.stringMatching(/--internal .*gateway_mode_ipv4=isolated/)]);
    for (const call of calls().filter((one) => one.startsWith('pull'))) expect(call).toMatch(/@sha256:[0-9a-f]{64} $/);
  });

  it('takes to it only the connector, and shows no secret', async () => {
    await start();
    const copied = readFileSync(join(folder, 'copied'), 'utf8').trim().split('\n');
    expect(copied).toContain('test/crm/twenty-rehearsal.mjs');
    expect(copied).toContain('tools/crm-connector/src/adapters/twenty.mjs');
    expect(copied.filter((path) => !/^(tools\/crm-connector\/src\/|test\/crm\/twenty-rehearsal)/.test(path))).toEqual(
      [],
    );
    expect(calls().join('\n')).toMatch(/--env POSTGRES_PASSWORD .*--env PG_DATABASE_URL --env ENCRYPTION_KEY /s);
    expect(calls().join('\n')).not.toMatch(/(PASSWORD|KEY|URL)=\S*[0-9a-f]{32}/);
  });

  it('says that a step went wrong, and leaves nothing either', async () => {
    const { code, said } = await start({ REHEARSAL: 'echo "NO  a step"; exit 1' });
    expect(code).toBe(1);
    expect(said).toContain('NO  a step');
    expect(readFileSync(join(folder, 'report.txt'), 'utf8')).toContain('NO  a step');
    expect(left()).toEqual([]);
  });

  it('says what Twenty said if it does not start, and leaves nothing', async () => {
    const { code, said } = await start({ STOPPED: 'yapyeti-crm-twenty-twenty' });
    expect(code).toBe(1);
    expect(said).toContain('twenty stopped before it was ready');
    expect(said).toContain('the last thing that yapyeti-crm-twenty-twenty said');
    expect(left()).toEqual([]);
  });

  it('leaves nothing when it is stopped halfway', async () => {
    const ended = start({ REHEARSAL: 'sleep 3' });
    await vi.waitFor(() => expect(calls().some((call) => call.startsWith('start '))).toBe(true), 15_000);
    child.kill('SIGTERM');
    await ended;
    expect(left()).toEqual([]);
  });

  it('is deleted when its time is over, although it does not end', async () => {
    await start({ MINUTES: '0', REHEARSAL: `until [ -z "$(ls ${folder}/container)" ]; do sleep 0.1; done` });
    expect(left()).toEqual([]);
  });

  it('leaves no image nor anybody watching, also when its time is over while they are being downloaded', async () => {
    const { code, said } = await start({ MINUTES: '0', PULL_SECONDS: '1' });
    expect(code).not.toBe(0);
    expect(said).toContain('there is no such network');
    expect(left()).toEqual([]);
    expect(calls().filter((call) => call.startsWith('image rm'))).toHaveLength(3);
  });

  it('leaves nobody watching when it ends', async () => {
    await start();
    await vi.waitFor(() => expect(() => signal(0)).toThrow('ESRCH'), 5_000);
  });

  it.each(['0-7', '0,1,2,3,4', '3-0', 'all'])('does not begin with the processors "%s"', async (cpus) => {
    const { code, said } = await start({ CPUS: cpus });
    expect(code).toBe(2);
    expect(said).toContain('4 processors at most');
    expect(left()).toEqual([]);
  });

  it.each([
    ['NAME', 'rm other x'],
    ['NAME', '--all'],
    ['MINUTES', '08'],
    ['MINUTES', '30m'],
  ])('does not begin with the %s "%s"', async (setting, value) => {
    writeFileSync(join(folder, 'volume/other'), 'yapyeti.crm-twenty=another-run\n');
    const { code, said } = await start({ [setting]: value });
    expect(code).toBe(2);
    expect(said).toContain('NAME has to be a name of Docker');
    expect(left()).toEqual(['other']);
  });

  it('touches nothing that is of somebody else, nor the images that were already there', async () => {
    const image = 'redis:8@sha256:1a83f8503a70bf0197c8a1dbf96a12ade5954714e9170955cc6e9159431b7a71';
    writeFileSync(join(folder, 'image', image), '');
    writeFileSync(join(folder, 'volume/other'), 'yapyeti.crm-twenty=another-run\n');
    expect((await start()).code).toBe(0);
    expect(left()).toEqual(['other', image]);

    writeFileSync(join(folder, 'volume/yapyeti-crm-twenty-files'), '');
    const { code, said } = await start();
    expect(code).toBe(1);
    expect(said).toContain('There is already a volume yapyeti-crm-twenty-files, and nothing was done');
    expect(existsSync(join(folder, 'volume/yapyeti-crm-twenty-files'))).toBe(true);
  });

  it('can be deleted later, if nobody could do it', async () => {
    const labels = 'yapyeti.crm-twenty=1-1\nyapyeti.crm-twenty.pulled=postgres:16\n';
    for (const path of ['network/yapyeti-crm-twenty', 'volume/yapyeti-crm-twenty', 'container/yapyeti-crm-twenty-db'])
      writeFileSync(join(folder, path), labels);
    writeFileSync(join(folder, 'image/postgres:16'), '');
    expect(await start({}, 'clean')).toMatchObject({
      code: 0,
      said: expect.stringContaining('clean: nothing is left'),
    });
    expect(left()).toEqual([]);
    expect((await start({}, 'clean')).said).toBe('There is no run called yapyeti-crm-twenty\n');

    // Also what only has a volume.
    writeFileSync(join(folder, 'volume/yapyeti-crm-twenty-files'), labels);
    expect((await start({}, 'clean')).code).toBe(0);
    expect(left()).toEqual([]);
  });
});
