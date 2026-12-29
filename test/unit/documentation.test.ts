import { execFileSync } from 'child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'fs';
import type { JSONSchema7 } from 'json-schema';
import { validate } from 'jsonschema';
import { basename, dirname, join, normalize } from 'path';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import type { LiveRoute } from '../../src/api/openapi/route-list';
import { journey } from '../guides/journey.mjs';
import { blocksOf, stepsOf } from '../guides/steps.mjs';

// The real routers, without the server behind them.
vi.mock('@api/server.module', async () => {
  const { readFileSync } = await import('fs');
  const { anything } = await import('../support/anything');
  const names = [...readFileSync('src/api/server.module.ts', 'utf8').matchAll(/^export const (\w+)/gm)];
  return Object.fromEntries(names.map(([, name]) => [name, anything]));
});
vi.mock('@utils/fetchLatestWaWebVersion', () => ({ fetchLatestWaWebVersion: { known: async () => [2, 3000, 1] } }));

const read = (file: string) => readFileSync(file, 'utf8');
const filesOf = (folder: string): string[] =>
  readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    if (['node_modules', 'generated', 'dist'].includes(entry.name) || entry.name === '.env') return [];
    const path = join(folder, entry.name);
    return entry.isDirectory() ? filesOf(path) : [path];
  });

const inTools = filesOf('tools');
const guides = [
  ...['README.md', 'CONTRIBUTING.md', 'AGENTS.md', 'SECURITY.md', 'patches/README.md', 'sdk/typescript/README.md'],
  ...filesOf('docs').filter((file) => file.endsWith('.md')),
  ...inTools.filter((file) => file.endsWith('.md')),
];
const text = Object.fromEntries([...guides, '.env.example'].map((file) => [file, read(file)]));

/** What each guide names and this repository does not have, and why it is right. */
const notHere: Record<string, Record<string, string>> = {
  'docs/from-evolution-api.md': {
    DATABASE_BOUNCER_CONNECTION_URI: 'the variable of Evolution API that has to be replaced',
    S3_SKIP_POLICY: 'a variable of Evolution API that is no longer read',
    CONFIG_SESSION_PHONE_CLIENT: 'a variable of Evolution API that is no longer read',
    CONFIG_SESSION_PHONE_NAME: 'a variable of Evolution API that is no longer read',
    evolution_api: 'the container of Evolution API',
    evolution_redis: 'the container of Evolution API',
    frontend: 'the panel of Evolution API, a service of its docker-compose.yaml',
    '/server/ok': 'a route of Evolution API that is gone',
  },
  'README.md': {
    'CHANGES-FROM-EVOLUTION.md': 'is written when a version is published',
    EAI_AGAIN: 'an error of the network, as npm writes it',
  },
  'docs/troubleshooting.md': { 'POST /': 'how the server answers to an address that it does not have' },
  'docs/voice/retell.md': { asterisk: 'a service of the connector of the Asterisk guide, where this one starts' },
  'docs/voice/connector-protocol.md': { 'GET /path': 'the address of the connector, that each one chooses' },
};
/** What the connectors of `tools/` serve, and the API does not. */
const ofConnectors = ['/call'];
/** The routes of the panel, which its own test compares with this document. */
const ofPanel = 'tools/web-panel/API.md';

/** Everything that `find` gives for each guide and `isReal` does not know, as "file: name". */
const unknownIn = (
  find: (content: string, file: string) => string[],
  isReal: (name: string, file: string) => boolean,
) =>
  Object.entries(text).flatMap(([file, content]) =>
    [...new Set(find(content, file))]
      .filter((name) => !notHere[file]?.[name] && !isReal(name, file))
      .map((name) => `${file}: ${name}`),
  );
/** Also with the same capital letters, which some systems do not look at. */
const isThere = (path: string) =>
  existsSync(path) && (normalize(path) === '.' || readdirSync(dirname(path)).includes(basename(path)));
const all = (content: string, pattern: RegExp) => [...content.matchAll(pattern)].map((match) => match[1]);

const blocks = (content: string, language: string) =>
  [...content.matchAll(/^( *)```(\w+)\n([\s\S]*?)^ *```/gm)]
    .filter(([, , name]) => name === language)
    .map(([, indent, , body]) => body.replace(new RegExp(`^${indent}`, 'gm'), ''));
/** The text of a guide, without its blocks of code. */
const blocksOut = (content: string) => content.replace(/^ *```[\s\S]*?^ *```/gm, '');
/** The commands of a guide, one per line. */
const commands = (content: string) =>
  blocks(content, 'bash').flatMap((block) => block.replace(/\\\n\s*/g, ' ').split('\n'));

describe('the links of the guides', () => {
  const anchorsOf = (file: string) => {
    const seen: Record<string, number> = {};
    return all(blocksOut(read(file)), /^#{1,6} (.+)$/gm).map((title) => {
      const slug = title
        .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}_ -]/gu, '')
        .replace(/ /g, '-');
      seen[slug] = (seen[slug] ?? -1) + 1;
      return seen[slug] ? `${slug}-${seen[slug]}` : slug;
    });
  };

  it('take to a file, and to a heading, that exist', () => {
    const links = (content: string) => all(content, /\]\((?!https?:|mailto:)([^)\s]+)\)/g);
    const works = (link: string, file: string) => {
      const [path, anchor] = link.split('#');
      const target = path ? normalize(join(dirname(file), path)) : file;
      if (notHere[file]?.[target]) return true;
      return isThere(target) && (!anchor || anchorsOf(target).includes(anchor));
    };

    expect(Object.values(text).flatMap(links).length).toBeGreaterThan(50);
    expect(unknownIn(links, works)).toEqual([]);
    expect(links(read('CHANGELOG.md')).filter((link) => !works(link, 'CHANGELOG.md'))).toEqual([]);
  });

  it('and the files that they name are there', () => {
    const paths = (content: string) =>
      all(content, /(?<![\w./-])((?:docs|tools|Docker|src|prisma|patches|test)\/[\w./-]*\w)/g);
    expect(unknownIn(paths, (path, file) => isThere(path) || isThere(join(dirname(file), path)))).toEqual([]);
  });
});

describe('the variables and events of the guides', () => {
  it('are in the code, or in the files to install', () => {
    const sources = [
      ...['src', 'prisma', 'Docker'].flatMap(filesOf),
      ...inTools.filter((file) => !file.endsWith('.md')),
      ...readdirSync('.').filter((file) => /^(docker-compose.*|Dockerfile.*|runWithProvider\.js)$/.test(file)),
      // The tests that need a server have their own.
      ...filesOf('test/integration'),
    ].filter((file) => statSync(file).size < 2_000_000);
    const known = new Set(sources.flatMap((file) => read(file).match(/[A-Z][A-Z0-9_]+/g) ?? []));
    const names = (content: string) => all(content, /\b([A-Z][A-Z0-9]*_[A-Z0-9_]*[A-Z0-9])\b/g);
    /** The ones that a command of the guide sets and another one uses, as `INSTANCE_KEY`. */
    const isOfShell = (name: string, file: string) =>
      new RegExp(`^ *(export )?${name}=`, 'm').test(text[file]) && new RegExp(`\\$\\{?${name}\\b`).test(text[file]);

    expect(unknownIn(names, (name, file) => known.has(name) || isOfShell(name, file))).toEqual([]);
  });

  it('are read by a program, when the guide says to write them in `.env`', () => {
    const programs = [...filesOf('src'), ...inTools].filter((file) => /\.(ts|js|mjs|sh)$/.test(file)).map(read);
    const files = ['docker-compose.yaml', ...inTools.filter((file) => /compose.*\.ya?ml$/.test(file))].map(read);
    const names = programs.flatMap((content) => [
      ...all(content, /\benv\??\.([A-Z][A-Z0-9_]+)/g),
      // As the connector of the CRM reads them: `settings.flag('LOG_TEXT', true)`.
      ...all(content, /\bsettings\.\w+\('([A-Z][A-Z0-9_]+)'/g),
      ...all(content, /const \{([^}]*)\} = process\.env/g).flatMap((list) => list.match(/[A-Z][A-Z0-9_]+/g) ?? []),
    ]);
    const known = new Set([...names, ...files.flatMap((content) => all(content, /\$\{([A-Z][A-Z0-9_]+)/g))]);
    // In the guides that this repository follows, what goes in `.env` has a block of its own.
    const written = (content: string) =>
      [...blocks(content, 'env'), ...all(blocksOut(content), /`([A-Z][A-Z0-9_]+=[^`\s]*)`/g)].flatMap((lines) =>
        all(lines, /^([A-Z][A-Z0-9_]+)=/gm),
      );

    expect(Object.values(text).flatMap(written).length).toBeGreaterThan(30);
    expect(unknownIn(written, (name) => known.has(name))).toEqual([]);
  });
});

describe('the commands of the guides', () => {
  const composeFiles = [
    'docker-compose.yaml',
    'docker-compose.dev.yaml',
    ...inTools.filter((file) => /compose.*\.ya?ml$/.test(file)),
  ];
  const compose = composeFiles.map(read).join('\n');

  it('are complete: a shell can read them', () => {
    const broken = Object.entries(text).flatMap(([file, content]) =>
      blocks(content, 'bash').flatMap((block) => {
        try {
          execFileSync('bash', ['-n'], { input: block, stdio: 'pipe' });
          return [];
        } catch (error) {
          return [`${file}: ${String(error.stderr)}`];
        }
      }),
    );
    expect(broken).toEqual([]);
  });

  it('call scripts that package.json has', () => {
    const { scripts } = JSON.parse(read('package.json'));
    expect(
      unknownIn(
        (content) => all(content, /npm run ([\w:-]+)/g),
        (name) => name in scripts,
      ),
    ).toEqual([]);
  });

  it('name services of docker compose that exist', () => {
    const servicesOf = (file: string) =>
      all(
        read(file)
          .split(/^services:/m)[1]
          .split(/^\w/m)[0],
        /^ {2}([\w-]+):/gm,
      );
    /** The files that a guide can mean: the ones of its connector, if it is about one, and the ones of the API. */
    const own = (file: string) =>
      composeFiles.filter(
        (path) => path === 'docker-compose.yaml' || text[file].includes(dirname(path).replace(/^\.$/, path)),
      );
    const named = (content: string) =>
      [
        ...content.matchAll(
          /docker compose (?:-f \S+ )?(exec|stop|start|restart|logs|create|up|build|run)((?: [\w.=/-]+)*)/g,
        ),
      ].flatMap(([, command, rest]) => {
        const words = rest
          .replace(/ (--(tail|since|user|cap-add|entrypoint)|-e)[ =]\S+/g, '')
          .split(' ')
          .filter((word) => word && !word.startsWith('-'));
        return ['exec', 'run'].includes(command) ? words.slice(0, 1) : words;
      });
    // In a sentence, what follows a command is not an argument.
    const inCode = (content: string) => named([...commands(content), ...all(content, /`([^`\n]+)`/g)].join('\n'));

    const files = (content: string) => all(content, /docker compose -f (\S+)/g);
    expect(unknownIn(files, isThere)).toEqual([]);
    expect(Object.values(text).flatMap(inCode).length).toBeGreaterThan(20);
    expect(unknownIn(inCode, (name, file) => own(file).flatMap(servicesOf).includes(name))).toEqual([]);
  });

  it('name containers and networks that exist', () => {
    const names = (content: string) =>
      all(
        content,
        /(?:--volumes-from|--network|docker (?:logs|rm -f|rm|exec|stop)|docker inspect[^`\n]*?(?<=['"])) (\w[\w-]*)/g,
      );
    const started = Object.values(text).flatMap((content) => all(content, /--name ([\w-]+)/g));
    const existing = new Set([...started, ...all(compose, /^ +(?:container_name|name): ([\w-]+)$/gm)]);
    expect(unknownIn(names, (name) => existing.has(name))).toEqual([]);
  });
});

describe('the routes of the guides', () => {
  let routes: (LiveRoute & { pattern: RegExp })[];

  beforeAll(async () => {
    vi.stubEnv('PROMETHEUS_METRICS', 'true');
    // The settings of whoever runs this can take them out.
    vi.stubEnv('SERVER_DISABLE_DOCS', 'false');
    // The first one, as in the server: its imports go round in circles, and starting elsewhere breaks them.
    const { router } = await import('@api/routes/index.router');
    const { listRoutes } = await import('@api/openapi/route-list');
    routes = listRoutes(router).map((route) => ({
      ...route,
      // In a sentence, the name of the instance can be left out.
      pattern: new RegExp(`^${route.path.replace(/\/:instanceName$/, '(/[^/]+)?').replace(/:\w+/g, '[^/]+')}$`),
    }));
  }, 60_000);

  const routeOf = (method: string, path: string) =>
    routes.find((route) => (!method || route.method === method) && route.pattern.test(path));

  it('are routes of the server, with that method', () => {
    const named = (content: string) =>
      [...content.matchAll(/\b(GET|POST|PUT|PATCH|DELETE) `?(\/[\w/:{}-]*)/g)].map(
        ([, method, path]) => `${method} ${path}`,
      );
    const isRoute = (name: string, file: string) => {
      const [method, path] = name.split(' ');
      if (file === ofPanel && path.startsWith('/api/')) return true;
      return ofConnectors.includes(path) || Boolean(routeOf(method, path));
    };
    expect(Object.values(text).flatMap(named).length).toBeGreaterThan(20);
    expect(unknownIn(named, isRoute)).toEqual([]);
  });

  it('and the ones named without a method are too', () => {
    // Folders of the image and of Linux, which are also written like this.
    const folder = /^\/(evolution|tmp|var|etc|data|backup|usr|run)\//;
    const named = (content: string) =>
      all(content, /`(\/[a-z][\w-]*\/[\w/:{}-]+)`/g).filter((path) => !folder.test(path));
    expect(unknownIn(named, (path) => ofConnectors.includes(path) || Boolean(routeOf('', path)))).toEqual([]);
  });

  /** The fields of the data that no part of the schema names, at any depth. */
  const unknownFields = (data: unknown, schema: JSONSchema7, prefix = ''): string[] => {
    if (Array.isArray(data)) {
      return data.flatMap((item) => (schema.items ? unknownFields(item, schema.items as JSONSchema7, prefix) : []));
    }
    if (!data || typeof data !== 'object' || !schema.properties) return [];
    return Object.entries(data).flatMap(([key, value]) => {
      const known = schema.properties[key];
      return known ? unknownFields(value, known as JSONSchema7, `${prefix}${key}.`) : [`${prefix}${key}`];
    });
  };

  it('take what the examples send', async () => {
    const { dryRun } = await import('../support/dry-run');
    const { areas } = await import('../../src/api/openapi/areas');
    // What a route reads and its validator does not look at.
    const uncheckedOf = ({ method, path }: LiveRoute) =>
      Object.keys(areas.map(({ routes }) => routes[`${method} ${path}`]).find(Boolean)?.unchecked ?? {});
    const problems: string[] = [];
    let checked = 0;

    for (const [file, content] of Object.entries(text)) {
      for (const command of commands(content).filter((line) => /\bcurl /.test(line))) {
        const [, path] = command.match(/(?:localhost:8080|\$URL)(\/[^\s"'?]*)?/) ?? [];
        if (!/localhost:8080|\$URL/.test(command)) continue;
        // A page, which takes nothing.
        if (path === '/docs') continue;
        const method = command.match(/-X (\w+)/)?.[1] ?? 'GET';
        const route = routeOf(method, (path ?? '/').replace('$INSTANCE', 'support'));
        if (!route) {
          problems.push(`${file}: ${method} ${path} does not exist`);
          continue;
        }

        // What the reader writes, as `<token>`, or a variable of the terminal, as `'"$TOKEN"'`.
        const body = command.match(/-d '((?:'"\$\w+"'|[^'])*)'/)?.[1].replace(/<[^>]*>|'"\$\w+"'/g, 'something');
        const query = Object.fromEntries(new URLSearchParams(command.match(/\?([^"'\s]+)/)?.[1]));
        // The file goes apart from the fields.
        const fields = [...command.matchAll(/-F (\w+)=(?!@)'?([^'\s]+)/g)].map(([, name, value]) => [name, value]);
        const data = body ? JSON.parse(body) : { ...query, ...Object.fromEntries(fields) };
        const { schemas, statuses } = await dryRun(route, data);
        // Some routes look at the data by themselves, without a schema.
        problems.push(
          ...statuses.filter((status) => status >= 400).map((status) => `${file}: ${method} ${path} answers ${status}`),
        );
        if (body && !schemas.some(Boolean) && !statuses.length) problems.push(`${file}: ${path} was not checked`);
        for (const schema of schemas.filter(Boolean) as JSONSchema7[]) {
          checked++;
          // The name of the instance goes in the address, and only some schemas ask for it.
          const instance = schema.properties?.instanceName ? { instanceName: 'support' } : {};
          const { errors } = validate({ ...instance, ...data }, schema);
          problems.push(...errors.map((error) => `${file}: ${method} ${path}: ${error.stack}`));
          // A name that the schema does not know is ignored by the server, and the reader never learns it.
          const extra = unknownFields(data, schema).filter((key) => !uncheckedOf(route).includes(key));
          problems.push(...extra.map((key) => `${file}: ${method} ${path} does not know "${key}"`));
        }
      }
    }

    expect(problems).toEqual([]);
    expect(checked).toBeGreaterThan(15);
  });
});

describe('the guides by case', () => {
  const index = blocksOut(read('docs/README.md')).split('\n## What do you want to do?\n')[1].split('\n## ')[0];
  const cases = [...index.matchAll(/^\| (?!I want to|---)(.+?) \| (.+?) \|$/gm)].map(([, name, guide]) => ({
    name,
    guide,
  }));

  it('are the things that people come for, two links away from the README', () => {
    expect(text['README.md']).toContain('](docs/README.md)');
    expect(cases.map(({ name }) => name)).toEqual([
      'Install it',
      'Link a number',
      'Send and receive messages',
      'Receive events on my server',
      'Answer calls with an AI',
      'Connect my PBX',
      'Call and answer from a page',
      'Read the chats and answer from a page',
      'Use it from my code',
      'Give it to an AI',
      'Come from Evolution API',
      'Put it in production',
      'Update it, or go back',
    ]);
    expect(cases.filter(({ guide }) => !/\]\((?!https?:)[^)]+\)/.test(guide))).toEqual([]);
  });

  const followed = [...new Set(journey.map(({ guide }) => guide))];

  it('are followed by a test, all the new ones', () => {
    const own = guides.filter((file) => file.startsWith('docs/guides/') || file === 'docs/production.md');
    expect(own.length).toBeGreaterThan(5);
    expect(own.filter((file) => !followed.includes(file))).toEqual([]);
    // Whole: a block that no reader could use would throw here.
    for (const file of own) expect(stepsOf(text[file]).length, file).toBeGreaterThan(3);
  });

  it('can be pasted in zsh too, which takes a comment for a command and a ? for the name of a file', () => {
    const wrong = followed.flatMap((file) =>
      blocksOf(text[file])
        .filter(
          ({ language, code }) =>
            language === 'bash' && (/^\s*#/m.test(code) || /(?<!["\w=/:.-])https?:[^\s"']*\?/.test(code)),
        )
        .map(({ line }) => `${file}:${line}`),
    );
    expect(wrong).toEqual([]);
  });
});

describe('the messages of the guides', () => {
  /** What another program says, and which one. */
  const ofOthers: Record<string, string> = {
    'The container name "/receiver" is already in use': 'Docker',
    'network yapyeti-connectors not found': 'Docker',
    'connect ECONNREFUSED': 'Node.js, about the server of the file',
    'Connection refused': 'Python',
    'Refused: 401': 'send.py, of the guide',
    'Refused: 429': 'send.py, of the guide',
    "KeyError: 'YAPYETI_URL'": 'Python',
    'docker logs receiver': 'a command of the guide',
    'Waiting for events': 'receive.mjs, of the guide',
    'No answer:': 'send.py, of the guide',
    'port is already allocated': 'Docker',
    'address already in use': 'Docker',
    'write your own in .env': 'docker-compose.yaml',
    'npm ci': 'a command',
  };
  const said = [...['src', 'Docker'].flatMap(filesOf), 'node_modules/jsonschema/lib/attribute.js']
    .map(read)
    .join('\n')
    // What a comment says, nobody reads in an answer.
    .replace(/^\s*(?:\/\/|\/?\*).*$/gm, '')
    .replace(/['"`]\s*\+\s*['"`]/g, '');
  /** The code in the first column of the tables of problems, which begin with "What you see". */
  const shown = (content: string) =>
    [...blocksOut(content).matchAll(/^\| What you see .*\n\|[-|]+\n((?:\|.*\n)+)/gm)]
      .flatMap(([, rows]) => rows.split('\n').map((row) => row.split(' | ')[0]))
      .flatMap((cell) => all(cell, /`([^`]+)`/g).filter((code) => code.includes(' ')));
  /** The parts of a message that do not change: without the names, the numbers and the rest that the program puts in it. */
  const partsOf = (message: string) =>
    message
      .split(/\.\.\.|"support"|\d+|[()"]|\b(?:GET|POST|DELETE)\b|\b(?:allowedDestinations|autoAnswerNumbers)\b/)
      .map((part) => part.replace(/^[\s:]+|[\s:]+$/g, ''))
      .filter((part) => part.length > 3);

  it('are said by the program', () => {
    expect(Object.values(text).flatMap(shown).length).toBeGreaterThan(40);
    expect(
      unknownIn(shown, (message) => message in ofOthers || partsOf(message).every((part) => said.includes(part))),
    ).toEqual([]);
  });
});
