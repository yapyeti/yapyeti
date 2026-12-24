import { readdirSync, readFileSync } from 'node:fs';

import { afterEach, describe, expect, it } from 'vitest';

import { ConfigService } from '@config/env.config';
import { applyEnvDefaults, ENV_DEFAULTS } from '@config/env.defaults';
import { parse } from 'dotenv';

const example = parse(readFileSync('.env.example'));
const before = { ...process.env };

function settingsOf(env: Record<string, string>) {
  process.env = { ...env };
  applyEnvDefaults();
  const settings: Record<string, unknown> = {};

  const read = (path: string, value: unknown) => {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      for (const [name, child] of Object.entries(value)) read(path ? `${path}.${name}` : name, child);
      return;
    }
    // An empty value and a missing one mean the same to the server.
    settings[path] = Array.isArray(value) ? [...value].sort() : (value ?? '');
  };
  read('', (new ConfigService() as any).env);

  return settings;
}

afterEach(() => {
  process.env = { ...before };
});

it('a server with an empty .env behaves like one with the whole example', () => {
  const withExample = settingsOf(example);
  const withNothing = settingsOf({});

  const different = Object.keys(withExample).filter(
    (name) => JSON.stringify(withExample[name]) !== JSON.stringify(withNothing[name]),
  );

  // A new installation keeps the token of the instance; one from before, without the line, goes on giving it to its bots.
  // The rest are addresses and files the example only shows the shape of.
  expect(different.sort()).toEqual([
    'CHATBOT.SEND_INSTANCE_TOKEN',
    'CHATWOOT.IMPORT.DATABASE.CONNECTION.URI',
    'S3.ENDPOINT',
    'SSL_CONF.FULLCHAIN',
    'SSL_CONF.PRIVKEY',
  ]);
});

it('what the installation sets is kept, also when it is empty', () => {
  const env = { DATABASE_SAVE_DATA_NEW_MESSAGE: 'false', CACHE_REDIS_URI: '' } as NodeJS.ProcessEnv;
  applyEnvDefaults(env);

  expect(env.DATABASE_SAVE_DATA_NEW_MESSAGE).toBe('false');
  expect(env.CACHE_REDIS_URI).toBe('');
  expect(env.DATABASE_SAVE_DATA_INSTANCE).toBe('true');
});

it('no default is a key or a password', () => {
  expect(Object.keys(ENV_DEFAULTS).filter((name) => /PASSWORD|SECRET|TOKEN|API_KEY|ACCESS_KEY/.test(name))).toEqual([]);
});

describe('.env.example', () => {
  const inExample = new Set(
    [...readFileSync('.env.example', 'utf8').matchAll(/^(?:# )?([A-Z][A-Z0-9_]+)=/gm)].map(([, name]) => name),
  );
  const code = (readdirSync('src', { recursive: true }) as string[])
    .filter((file) => file.endsWith('.ts'))
    .map((file) => readFileSync(`src/${file}`, 'utf8'))
    .join('\n');
  const read = new Set([...code.matchAll(/process\.env\??\.([A-Z][A-Z0-9_]+)/g)].map(([, name]) => name));

  it('has no variable that nobody reads', () => {
    // Read by docker-compose.yaml, and by Node.
    const others = ['POSTGRES_DATABASE', 'POSTGRES_USERNAME', 'POSTGRES_PASSWORD', 'TZ'];
    expect([...inExample].filter((name) => !read.has(name) && !others.includes(name))).toEqual([]);
  });

  it('has every variable that the server reads', () => {
    // Set by the image and by the tools, or only read to say that they no longer do anything.
    const others = ['NODE_ENV', 'DOCKER_ENV', 'VOIP_AUTO_ANSWER_INSTANCE', 'VOIP_AUTO_ANSWER_NUMBER', 'WEBSOCKET_ALLOWED_HOSTS'];
    expect([...read].filter((name) => !inExample.has(name) && !others.includes(name))).toEqual([]);
  });
});
