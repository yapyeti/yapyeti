import { existsSync, readdirSync, readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

const read = (file: string) => readFileSync(file, 'utf8');
const composeFiles = [
  'docker-compose.yaml',
  'docker-compose.dev.yaml',
  'docker-compose.image.yaml',
  'docker-compose.calls.yaml',
  ...(readdirSync('Docker', { recursive: true }) as string[])
    .filter((file) => /\.ya?ml$/.test(file))
    .map((file) => `Docker/${file}`),
];

const dockerfiles = [
  ...readdirSync('.'),
  ...['Docker', 'tools'].flatMap((folder) =>
    (readdirSync(folder, { recursive: true }) as string[]).map((file) => `${folder}/${file}`),
  ),
].filter((file) => /(^|\/)[^/]*Dockerfile[^/]*$/.test(file) && !/node_modules\/|\.dockerignore$/.test(file));
const stageOf = (file: string, name: string) =>
  read(file)
    .split(/^FROM /m)
    .find((stage) => stage.split('\n')[0].endsWith(` AS ${name}`));
/** The last stage, which is the image. */
const finalStage = (file: string) =>
  read(file)
    .split(/^FROM /m)
    .at(-1);

describe('the files used to install', () => {
  it('docker compose builds this repository', () => {
    const api = read('docker-compose.yaml').split(/^ {2}redis:/m)[0];

    expect(api).toMatch(/^ {4}build:\n {6}context: \.$/m);
    expect(api).not.toMatch(/^ {4}image:/m);
  });

  it('docker compose builds and starts for the database of .env, or for PostgreSQL without one', () => {
    const api = read('docker-compose.yaml').split(/^ {2}redis:/m)[0];

    expect(read('Dockerfile')).toMatch(/^ARG DATABASE_PROVIDER=postgresql$/m);
    expect(api).toMatch(/^ {6}args:\n(?: {8}#.*\n)* {8}DATABASE_PROVIDER: \$\{DATABASE_PROVIDER:-postgresql\}$/m);
    // The start script refuses an empty one, which is what the container would get from .env.
    expect(api.split(/^ {4}environment:$/m)[1]).toMatch(
      /^ {6}DATABASE_PROVIDER: \$\{DATABASE_PROVIDER:-postgresql\}$/m,
    );
  });

  it.each(['voip-asterisk-connector', 'voip-vapi-connector', 'voip-browser-phone'])(
    '%s gets the time between pings of its .env',
    (tool) => {
      expect(read(`tools/${tool}/docker-compose.yaml`)).toMatch(/^ {6}PING_INTERVAL_MS: \$\{PING_INTERVAL_MS:-\}$/m);
    },
  );

  it.each(composeFiles)('%s publishes its ports on this computer only', (file) => {
    const published = [...read(file).matchAll(/^ {4}ports:\n((?: {6}- .*\n)+)/gm)].flatMap(([, list]) =>
      list.trim().split(/\n\s*/),
    );

    // A list in one line would not be looked at.
    expect(read(file).match(/\bports:/g)?.length ?? 0).toBe(read(file).match(/^ {4}ports:\n/gm)?.length ?? 0);
    for (const port of published) expect(port).toMatch(/^- "127\.0\.0\.1:\d+:\d+"$/);
  });

  it.each(['docker-compose.yaml', 'docker-compose.dev.yaml'])(
    'the Redis of %s keeps the keys of the sessions',
    (file) => {
      const redis = read(file).match(/^ {2}redis:\n(?: {4}.*\n|\n)+/m)?.[0] ?? '';
      const [, volume] = redis.match(/^ {6}- (\w+):\/data$/m) ?? [];

      expect(redis).toMatch(/^ {4}command: redis-server .*--appendonly yes/m);
      // What is not written is `noeviction`, as Redis has it.
      expect(redis).not.toMatch(/maxmemory-policy (?!noeviction)/);
      expect(read(file).split(/^volumes:$/m)[1]).toMatch(new RegExp(`^ {2}${volume}:$`, 'm'));
    },
  );

  it('no example downloads the image of another project', () => {
    for (const file of [...composeFiles, ...dockerfiles]) expect(read(file), file).not.toContain('evoapicloud/');
  });

  it('.env.example carries no password, key or secret, and no usage data is sent', () => {
    const example = read('.env.example');
    const filled = [...example.matchAll(/^(\w*(?:PASSWORD|SECRET|API_KEY|SECRET_KEY|ACCESS_KEY)\w*)=(.+)$/gm)];

    expect(filled.map(([, name]) => name)).toEqual([]);
    expect(example).toMatch(/^TELEMETRY_ENABLED=false$/m);
    expect(example).toMatch(/^TELEMETRY_URL=$/m);
  });

  it('there is a Dockerfile for the API and one for each piece of tools/', () => {
    expect(dockerfiles).toContain('Dockerfile');
    expect(dockerfiles.length).toBeGreaterThan(4);
  });

  it.each(dockerfiles)('%s does not run as root', (file) => {
    const users = [...finalStage(file).matchAll(/^USER (.+)$/gm)].map(([, user]) => user);

    expect(['node', 'asterisk', 'nobody']).toContain(users.at(-1));
  });

  it.each(dockerfiles)('%s has no .env nor development dependencies inside', (file) => {
    const copied = [...read(file).matchAll(/^(?:COPY|ADD) (.+) \S+$/gm)].flatMap(([, list]) => list.split(' '));
    const installs = [...finalStage(file).matchAll(/npm (?:ci|install|i)\b.*/g)].map(([command]) => command);

    // A whole folder, `.` or `*`, would take the .env of who builds.
    expect(copied.filter((source) => /\.env|^\.?\/?\*?$/.test(source))).toEqual([]);
    for (const install of installs) expect(install).toContain('--omit=dev');
  });

  it.each(dockerfiles)('%s says why the packages could not be downloaded', (file) => {
    // With these, a build without internet ends with a number and nothing else.
    const hiding = /--silent|--quiet|\s-[sq]\b|loglevel[= ]silent|\/dev\/null/i;
    const installs = [...read(file).matchAll(/npm (?:ci|install|i)\b.*/g)].map(([command]) => command);

    expect(installs.filter((command) => hiding.test(command))).toEqual([]);
  });

  it('the image of the API leaves out the development dependencies, and what is copied by folder has no .env', () => {
    const [builder, final] = [stageOf('Dockerfile', 'builder'), finalStage('Dockerfile')];
    const prune = builder.indexOf('\nRUN npm prune --omit=dev');

    expect(prune).toBeGreaterThan(builder.indexOf('npm run build'));
    expect(final).toMatch(/^COPY --from=builder \/evolution\/node_modules /m);
    expect(read('.dockerignore').split('\n')).toEqual(expect.arrayContaining(['**/.env', '**/.env.*', 'node_modules']));
  });

  it('npm and Prisma do not ask for newer versions from the image', () => {
    const set = [...finalStage('Dockerfile').matchAll(/^ENV (.+)$/gm)].flatMap(([, list]) => list.split(' '));

    expect(set).toEqual(
      expect.arrayContaining([
        'NPM_CONFIG_UPDATE_NOTIFIER=false',
        'CHECKPOINT_DISABLE=1',
        'PRISMA_HIDE_UPDATE_MESSAGE=1',
      ]),
    );
  });

  it('the Redis of docker compose is its own, unless .env names another', () => {
    const [api, redis] = read('docker-compose.yaml').split(/^ {2}(?:redis|evolution-postgres):$/m);
    const host = /^ {6}CACHE_REDIS_URI: \$\{CACHE_REDIS_URI:-redis:\/\/([\w-]+):6379\/\d+\}$/m.exec(api)?.[1];

    expect(redis).toMatch(new RegExp(`^ {10}- ${host}$`, 'm'));
    expect(api).toMatch(/^ {6}redis:\n {8}condition: service_healthy$/m);
    expect(read('.env.example')).not.toMatch(/^CACHE_REDIS_URI=./m);
  });

  it('the build has one entry: one per file of src needs close to 8 GB of memory', () => {
    expect([...read('tsup.config.ts').matchAll(/^\s*entry: (.+),$/gm)].map(([, entry]) => entry)).toEqual([
      "['src/main.ts']",
    ]);
  });

  it.each(['docker-compose.yaml', 'Docker/swarm/evolution_api_v2.yaml'])('%s keeps the call recordings', (file) => {
    const folder = /VOIP_RECORDINGS_DIR[:=] ?(?:\$\{VOIP_RECORDINGS_DIR:-)?([^\s}]+)/.exec(read(file))?.[1];
    const volume = [...read(file).matchAll(/^ {6}- (\w+):(\/\S+)$/gm)].find(([, , path]) => path === folder)?.[1];
    const final = read('Dockerfile').split(/^FROM .* AS final$/m)[1];

    expect(folder).toBe('/evolution/recordings');
    expect(read(file).split(/^volumes:$/m)[1]).toMatch(new RegExp(`^  ${volume}:`, 'm'));
    // A new volume takes the owner that the folder has in the image.
    expect(final).toMatch(/^RUN mkdir -p instances recordings && chown node:node instances recordings$/m);
    expect(final).toMatch(/^ENV VOIP_RECORDINGS_DIR=\/evolution\/recordings$/m);
  });

  it('the image only copies what is in the repository, and the web panel if it is there', () => {
    const sources = [...read('Dockerfile').matchAll(/^COPY (?!--from)(.+) \S+$/gm)].flatMap(([, list]) =>
      list.split(' '),
    );

    expect(sources).toContain('./manage[r]');
    expect(sources.filter((source) => !/[[*]/.test(source) && !existsSync(source))).toEqual([]);
    // The final image copies the folder, so it has to exist also without a panel.
    expect(read('Dockerfile')).toMatch(/^COPY \.\/LICENSE \.\/manage\[r\] \.\/manager\/$/m);
  });

  it('the image has the license, the notices and the list of changes, if there is one', () => {
    expect(finalStage('Dockerfile')).toMatch(
      /^COPY LICENSE NOTICE THIRD_PARTY_NOTICES\.md TRADEMARKS\.md CHANGES-FROM-EVOLUTION\.m\[d\] \.\/$/m,
    );
  });

  it('the image does not choose a time zone for the installation', () => {
    expect(read('Dockerfile')).toMatch(/^ENV TZ=UTC$/m);
  });

  it('the phone of the browser gets every setting of its .env, and does not start without the ones it needs', () => {
    const compose = read('tools/voip-browser-phone/docker-compose.yaml');
    const settings = [...read('tools/voip-browser-phone/.env.example').matchAll(/^(\w+)=(.*)$/gm)];

    expect(settings.length).toBeGreaterThan(5);
    for (const [, name, value] of settings) {
      expect(compose).toContain(`      ${name}: \${${name}:`);
      expect(value, name).toBe('');
    }
    // Only the proxy of this computer reaches the page, and nobody from outside the connector.
    expect([...compose.matchAll(/^ {6}- '(\S+):\d+:\d+'/gm)].map(([, address]) => address)).toEqual([
      '127.0.0.1',
      '127.0.0.1',
    ]);
  });

  it('the image of the phone of the browser has the whole page, with the license of its font', () => {
    const tool = 'tools/voip-browser-phone';
    expect(read(`${tool}/Dockerfile`)).toMatch(/^COPY page \.\/page$/m);
    expect(read(`${tool}/.dockerignore`)).not.toMatch(/page|txt|\*/);
    expect(read(`${tool}/page/OFL-Saira.txt`)).toMatch(/^Copyright .*Saira[^]*SIL OPEN FONT LICENSE Version 1\.1/);
    expect(read('THIRD_PARTY_NOTICES.md')).toContain(`${tool}/page/OFL-Saira.txt`);
  });

  it('what runs apart can run at once on the same computer', () => {
    const files = (readdirSync('tools') as string[])
      .map((tool) => `tools/${tool}/docker-compose.yaml`)
      .filter((file) => existsSync(file));
    const all = ['docker-compose.yaml', ...files].map(read);
    const names = all.flatMap((text) => [...text.matchAll(/^name: (\S+)$/gm)].map(([, name]) => name));
    const published = all.map((text) =>
      [...text.matchAll(/^ {6}- ['"](?:[\d.]+|\$\{\w+:-[\d.]+\}):([\d-]+):[\d-]+(\/udp)?/gm)].map(
        ([, port, protocol = '']) => port + protocol,
      ),
    );
    const ports = published.flat();

    expect(files.length).toBeGreaterThan(3);
    expect(names).toHaveLength(files.length);
    expect(names.filter((name, i) => names.indexOf(name) !== i)).toEqual([]);
    // One that is written in another way would not be looked at.
    expect(published.map((list) => list.length)).toEqual(
      all.map((text) => text.match(/^ {4}ports:\n(?: {6}.*\n)+/gm)?.join('').match(/^ {6}- /gm)?.length ?? 0),
    );
    expect(ports.length).toBeGreaterThan(5);
    expect(ports.filter((port, i) => ports.indexOf(port) !== i)).toEqual([]);

    // A browser gives the cookies of `localhost` to every port: with the same name, one takes people out of the other.
    const cookies = ['voip-browser-phone/phone.mjs', 'web-panel/panel.mjs'].map(
      (file) => /^const COOKIE = (.+);$/m.exec(read(`tools/${file}`))?.[1],
    );
    expect(cookies[0]).toBeTruthy();
    expect(cookies[1]).toBeTruthy();
    expect(cookies[0]).not.toBe(cookies[1]);
  });

  it('the voice connectors share a network with the API, and not with Redis nor the database', () => {
    const [, services, networks] = read('docker-compose.yaml').split(/^(?:services|networks):$/m);
    const [api, redis, postgres] = services.split(/^ {2}(?:redis|evolution-postgres):$/m);
    const name = /^ {2}connectors:\n {4}name: (\S+)$/m.exec(networks)?.[1];

    expect(name).toBeTruthy();
    expect(api).toMatch(/^ {6}connectors:$/m);
    expect(redis + postgres).not.toMatch(/^ {6}(- )?connectors/m);
    for (const tool of ['voip-asterisk-connector', 'voip-vapi-connector', 'voip-browser-phone'])
      expect(read(`tools/${tool}/docker-compose.override.example.yaml`)).toContain(`:-${name}}`);
  });

  it('what already runs keeps its addresses and its data', () => {
    const compose = read('docker-compose.yaml');

    expect(compose).not.toMatch(/^name:/m);
    for (const address of ['evolution_api', 'evolution_redis', 'evolution-redis', 'evolution_postgres'])
      expect(compose).toMatch(new RegExp(`^ {10}- ${address}$`, 'm'));
    for (const volume of ['evolution_instances', 'evolution_recordings', 'evolution_redis', 'postgres_data'])
      expect(compose.split(/^volumes:$/m)[1]).toMatch(new RegExp(`^  ${volume}:$`, 'm'));
    expect(compose).toMatch(/^ {4}name: evolution-net$/m);
  });
});

describe('the published image', () => {
  const { version } = JSON.parse(read('package.json'));
  const image = `ghcr.io/yapyeti/yapyeti:${version}`;
  /** A compose file without its comments, to compare what it does. */
  const settings = (file: string) => read(file).replace(/^ *#.*\n/gm, '');

  it('is what docker-compose.image.yaml installs, in the version of this repository', () => {
    const api = settings('docker-compose.image.yaml').split(/^ {2}redis:/m)[0];

    expect(api).toContain(`    image: ${image}\n`);
    expect(api).not.toMatch(/^ {4}build:/m);
  });

  // What one install has and the other lacks would be lost by whoever moves from one to the other: a volume, a network.
  it('is installed with the same services, volumes and networks as a build, with its other images fixed', () => {
    const built = settings('docker-compose.yaml').replace(/^ {4}build:\n(?: {6}.*\n)+/m, '    image: api\n');
    const installed = settings('docker-compose.image.yaml')
      .replace(`image: ${image}`, 'image: api')
      .replace(/@sha256:[0-9a-f]{64}$/gm, '');

    expect(installed).toBe(built);
    expect(read('docker-compose.image.yaml').match(/^ {4}image: \w+:[\w.-]+@sha256:[0-9a-f]{64}$/gm)).toHaveLength(2);
  });

  it('gets the calls on the machine of who wants them, from the same version and with the patch of the lock', () => {
    const calls = read('docker-compose.calls.yaml');
    const lock = JSON.parse(read('package-lock.json')).packages['node_modules/baileys-voip'].version;

    expect(calls).toContain(`        FROM ${image}\n`);
    expect(calls).toContain(`    image: yapyeti-with-calls:${version}\n`);
    expect(calls).toContain('    pull_policy: build\n');
    // The patch keeps an incoming call from changing whom an account takes each contact for.
    expect(calls).toContain(`patch -p1 < patches/baileys-voip+${lock}.patch`);
    expect(existsSync(`patches/baileys-voip+${lock}.patch`)).toBe(true);
    expect(finalStage('Dockerfile')).toMatch(/^COPY --from=builder \/evolution\/patches \.\/patches$/m);
  });

  // The image has neither of the two commands that its layer of calls runs.
  it('lends npm to the layer of the calls, and installs patch before using it', () => {
    const calls = read('docker-compose.calls.yaml');
    const [, node] = /^ARG NODE_IMAGE=(\S+)$/m.exec(read('Dockerfile'));

    expect(calls).toContain(`        FROM ${node} AS npm\n`);
    expect(calls).toContain('from=npm,source=/usr/local/lib/node_modules/npm,target=/opt/npm');
    expect(calls).toContain('node /opt/npm/bin/npm-cli.js install --omit=dev');
    expect(calls).toMatch(/apk add [^&]*\bpatch\b[^&]*&&[\s\S]*\bpatch -p1 </);
  });

  // The tar that npm carries has known flaws that no release of npm fixes yet.
  it('starts without npm, which it does not carry, and takes the security fixes of Alpine', () => {
    const final = finalStage('Dockerfile');

    expect(final).toMatch(/^RUN npm uninstall -g npm corepack && rm -rf \/opt\/yarn-\*/m);
    expect(final).toMatch(/^RUN apk update && apk upgrade && /m);
    expect(/^ENTRYPOINT .*$/m.exec(final)?.[0]).toMatch(/&& exec node .* dist\/main\.js" \]$/);
    expect(read('Docker/scripts/deploy_database.sh')).toContain(
      'PRISMA_MIGRATIONS_DIR=$migrations prisma migrate deploy',
    );
    expect(final).toMatch(/^ENV PATH=\/evolution\/node_modules\/\.bin:\$PATH$/m);
  });

  it('leaves the packages of the calls out before the last stage, so they do not travel inside', () => {
    const [builder, final] = [stageOf('Dockerfile', 'builder'), finalStage('Dockerfile')];

    expect(builder).toMatch(/rm -rf node_modules\/baileys-voip node_modules\/node-datachannel node_modules\/@node-datachannel/);
    // Deleted in the last stage, they would still be in the layer that copied them.
    expect(final).not.toMatch(/rm -rf .*node_modules/);
    expect(read('Dockerfile')).toMatch(/^ARG INCLUDE_CALLS=true$/m);
    expect(read('.github/workflows/publish_ghcr_image.yml').match(/build-args: INCLUDE_CALLS=false$/gm)).toHaveLength(2);
  });

  it('is published only for x86-64, the one that it has been started on, and the guide says so', () => {
    const publish = read('.github/workflows/publish_ghcr_image.yml');

    expect([...publish.matchAll(/^ +platforms: (\S+)$/gm)].map(([, platforms]) => platforms)).toEqual(['linux/amd64']);
    expect(read('README.md')).toContain('on an x86-64 computer');
    expect(read('docs/docker.md')).toContain('| Computer | x86-64 | x86-64 or ARM64 |');
  });

  it('carries its own FFmpeg, without GPL parts, and the texts of the licences', () => {
    const ffmpeg = stageOf('Dockerfile', 'ffmpeg');
    const final = finalStage('Dockerfile');

    expect(ffmpeg).not.toMatch(/--enable-gpl|--enable-nonfree|--enable-libx26/);
    expect(final).not.toMatch(/apk add .*\bffmpeg\b/);
    expect(final).toMatch(/^COPY --from=ffmpeg \/out\/ffmpeg \/usr\/local\/bin\/ffmpeg$/m);
    for (const folder of ['./licenses/texts', './licenses/SOURCES.md', './licenses/ffmpeg', './licenses/npm.md'])
      expect(final).toMatch(new RegExp(`^COPY .* ${folder.replaceAll('.', '\\.')}$`, 'm'));
  });

  it('has no guide that runs inside it what it does not carry', () => {
    const guides = ['README.md', ...(readdirSync('docs', { recursive: true }) as string[]).map((file) => `docs/${file}`)];
    const tool = '(npm|npx|yarn|corepack)\\b';
    const inside = new RegExp(`--entrypoint[ =]${tool}|docker compose (exec|run) [^\\n]*\\bapi ${tool}`);
    const asked = guides
      .filter((file) => file.endsWith('.md'))
      // A command goes on in the next line after a backslash.
      .filter((file) => inside.test(read(file).replace(/\\\n\s*/g, ' ')));

    expect(asked).toEqual([]);
  });
});

describe('the image of the LiveKit bridge', () => {
  it('is pinned, to the version of Node of the main one', () => {
    const [, version] = /^ARG NODE_IMAGE=node:([\d.]+)-alpine/m.exec(read('Dockerfile'));

    expect(read('tools/voip-livekit-bridge/Dockerfile')).toMatch(
      new RegExp(`^FROM node:${version.replaceAll('.', '\\.')}-bookworm-slim@sha256:[0-9a-f]{64}$`, 'm'),
    );
  });
});

describe('the automation of the repository', () => {
  const workflows = readdirSync('.github/workflows').map((file) => read(`.github/workflows/${file}`));
  const publish = read('.github/workflows/publish_ghcr_image.yml');

  it('names every action by its hash, which nobody can move to other code', () => {
    const actions = workflows.flatMap((text) => [...text.matchAll(/uses:\s*(\S+)/g)].map(([, action]) => action));

    expect(actions.length).toBeGreaterThan(10);
    expect(actions.filter((action) => !/@[0-9a-f]{40}$/.test(action))).toEqual([]);
  });

  it('installs ffmpeg before the integration tests, which convert voice notes', () => {
    const tests = read('.github/workflows/tests.yml');
    const job = tests.split(/^ {2}(?=[\w-]+:$)/m).filter((text) => text.includes('npm run test:integration'));

    expect(job.length).toBeGreaterThan(0);
    for (const text of job) expect(text.split('npm run test:integration')[0]).toMatch(/apt-get install .*\bffmpeg$/m);
  });

  it('only reads, except the one that publishes and the report of the security scan', () => {
    for (const text of workflows) expect(text).toMatch(/^permissions:\n {2}contents: read\n/m);
    const writes = workflows.flatMap((text) => [...text.matchAll(/^ +([\w-]+): write$/gm)].map(([, name]) => name));

    expect(workflows.join('\n')).not.toMatch(/write-all|permissions: *\{/);
    expect(writes.sort()).toEqual(['packages', 'security-events']);
    expect(publish).toMatch(/^ {6}packages: write$/m);
  });

  it('publishes the image by hand, from the tag of the version', () => {
    expect(/^on:\n((?: .*\n)+)/m.exec(publish)?.[1]).toBe('  workflow_dispatch:\n');
    expect(publish).toContain('"$REF" != "refs/tags/v$version"');
    // An earlier version, published again, does not take `latest` nor the major number from the newest one.
    expect(publish).toMatch(/^ {12}latest=false$/m);
    expect(publish.match(/enable=\$\{\{ steps\.newest\.outputs\.newest == 'true' \}\}$/gm)).toHaveLength(2);
    expect(publish).toMatch(/^ {2}IMAGE_NAME: \$\{\{ github\.repository_owner \}\}\/yapyeti$/m);
  });
});

describe('who gets the notices of the people that use it', () => {
  it('nobody of another project gets the security reports, the bugs or the questions', () => {
    const templates = readdirSync('.github/ISSUE_TEMPLATE').map((file) => `.github/ISSUE_TEMPLATE/${file}`);
    const files = ['SECURITY.md', 'CONTRIBUTING.md', '.github/pull_request_template.md', ...templates];
    const text = files.map(read).join('\n');
    const { repository, bugs, homepage, author } = JSON.parse(read('package.json'));
    const own = /^https:\/\/(github\.com\/yapyeti\/yapyeti|yapyeti\.dev|www\.conventionalcommits\.org)(\/|$)/;

    expect([...text.matchAll(/[\w.+-]+@[\w-]+\.[\w.]+\w/g)].map(([address]) => address)).toEqual([
      'security@yapyeti.dev',
    ]);
    expect([...text.matchAll(/https?:\/\/[^\s)>\]]+/g)].map(([url]) => url).filter((url) => !own.test(url))).toEqual(
      [],
    );
    for (const address of [repository.url.replace('git+', ''), bugs.url, homepage]) expect(address).toMatch(/yapyeti/);
    expect(author).toBe('YapYeti contributors');
  });

  it('the package and its lock say the same', () => {
    const { name, version, license } = JSON.parse(read('package.json'));
    const lock = JSON.parse(read('package-lock.json'));

    expect({ name, version, license }).toEqual({
      name: 'yapyeti',
      version: '3.2.1',
      license: 'SEE LICENSE IN LICENSE',
    });
    expect(lock).toMatchObject({ name, version, packages: { '': { name, version, license } } });
  });
});
