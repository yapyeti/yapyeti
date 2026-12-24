import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { type Auth, ConfigService } from '@config/env.config';
import { globalKeyProblem } from '@config/global-key';

afterEach(() => vi.unstubAllEnvs());

const EXAMPLE_FILES = ['.env.example', 'Docker/swarm/evolution_api_v2.yaml'];

describe('global key', () => {
  it.each([undefined, '', '   ', 'BQYHJGJHJ', ' bqyhjgjhj ', '429683C4C977415CAAFCCE10F7D57E11'])('rejects %j', (key) => {
    expect(globalKeyProblem(key)).toContain('AUTHENTICATION_API_KEY');
  });

  it('accepts a private key', () => {
    expect(globalKeyProblem('d1f0a7c2-private')).toBeNull();
  });

  it('has no default value', () => {
    vi.stubEnv('AUTHENTICATION_API_KEY', undefined);
    expect(new ConfigService().get<Auth>('AUTHENTICATION').API_KEY.KEY).toBe('');
  });

  it.each(EXAMPLE_FILES)('is not usable as copied from %s', (file) => {
    const line = readFileSync(file, 'utf8').match(/^[\s-]*AUTHENTICATION_API_KEY=(.*)$/m);
    expect(line).not.toBeNull();
    expect(globalKeyProblem(line[1])).not.toBeNull();
  });
});

describe('server start', () => {
  const start = (key: string) =>
    spawnSync(process.execPath, ['--import', 'tsx', 'src/main.ts'], {
      env: { ...process.env, AUTHENTICATION_API_KEY: key, DATABASE_PROVIDER: 'postgresql', SERVER_PORT: '0' },
      encoding: 'utf8',
      timeout: 45_000,
    });

  it('stops with an explanation when the key is public', () => {
    const { status, stdout, stderr } = start('BQYHJGJHJ');

    expect(status).toBe(1);
    expect(stdout + stderr).toContain('AUTHENTICATION_API_KEY is a public key');
  }, 50_000);
});
