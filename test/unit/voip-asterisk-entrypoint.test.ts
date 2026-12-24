import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ASTERISK = join(process.cwd(), 'tools/voip-asterisk-connector/asterisk');
const SECRET = 'only-for-tests-0123456789';

/** Runs entrypoint.sh in a folder of its own, with a stand-in for Asterisk. The real one is in the e2e. */
describe('the configuration of the example Asterisk', () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'voip-entrypoint-'));
    for (const folder of ['etc', 'lib', 'bin']) mkdirSync(join(dir, folder));
    writeFileSync(join(dir, 'bin/asterisk'), '#!/bin/sh\n');
    chmodSync(join(dir, 'bin/asterisk'), 0o755);
    const script = readFileSync(join(ASTERISK, 'entrypoint.sh'), 'utf8')
      .replaceAll('/etc/asterisk', join(dir, 'etc'))
      .replaceAll('/usr/share/asterisk-conf', join(ASTERISK, 'conf'))
      .replaceAll('/var/lib/asterisk', join(dir, 'lib'));
    writeFileSync(join(dir, 'entrypoint.sh'), script);
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const start = (allowed: string, more = {}) => {
    const env = {
      PATH: `${join(dir, 'bin')}:${process.env.PATH}`,
      ASTERISK_PASSWORD: SECRET,
      EXTENSION_PASSWORD: SECRET,
      TRUNK_HOST: 'sip.example.com',
      TRUNK_ALLOWED: allowed,
      ...more,
    };
    const { status, stderr } = spawnSync('sh', [join(dir, 'entrypoint.sh')], { env, encoding: 'utf8' });
    return { status, stderr };
  };

  it.each([
    '15550100001',
    '15550100001 _34911XXXXXX',
    '_34XXXXXXXXX',
    '_1NXXNXXXXXX _7XXXXXXXXXX',
    '_0034911XXXXXX _0111NXXNXXXXXX',
    '112',
  ])('starts with the list %s', (allowed) => {
    expect(start(allowed)).toEqual({ status: 0, stderr: '' });
    const dialplan = readFileSync(join(dir, 'etc/outbound.conf'), 'utf8');
    for (const number of allowed.split(' ')) expect(dialplan).toContain(`exten => ${number},1,`);
  });

  it.each([
    '_XXXXXXXXXXX',
    '_9XXXXXXXX',
    '34911XXXXXX',
    '_34.',
    '15550100001,1,NoOp()',
    '15550100001 _XXXXXXXXX',
    '15550100001 _00XXXXXXXXXXX',
    '_011XXXXXXXXXXX',
    '_01XXXXXXXXXXXXX',
    '_004XXXXXXXXXX',
    '_0114XXXXXXXXXX',
  ])('does not start with %s, which would let too much out', (allowed) => {
    const { status, stderr } = start(allowed);
    expect(status).toBe(1);
    expect(stderr).toContain('TRUNK_ALLOWED');
  });

  it('gives the provider the number of the line, also with an account, and never another one', () => {
    const line = { TRUNK_USER: 'account', TRUNK_PASSWORD: SECRET, TRUNK_CALLER_ID: '+15550100009' };
    expect(start('15550100001 _34911XXXXXX', line).status).toBe(0);
    const pjsip = readFileSync(join(dir, 'etc/pjsip.conf'), 'utf8');
    expect(pjsip).toMatch(/^\[trunk\]\ntype=endpoint\n(.+\n)*send_pai=yes\nfrom_user=account$/m);
    const lines = readFileSync(join(dir, 'etc/outbound.conf'), 'utf8').split('\n');
    const dials = lines.flatMap((text, i) => (text.includes('Dial(') ? [lines[i - 1]] : []));
    expect(dials).toHaveLength(4); // each number, by the phone and in a transfer
    for (const before of dials) expect(before).toContain('Set(CALLERID(all)=+15550100009)');
  });

  it('gives up on two addresses of a provider that is down before a phone stops ringing', () => {
    expect(start('15550100001').status).toBe(0);
    const pjsip = readFileSync(join(dir, 'etc/pjsip.conf'), 'utf8');
    const [t1, b] = ['timer_t1', 'timer_b'].map((name) => Number(new RegExp(`^${name}=(\\d+)$`, 'm').exec(pjsip)?.[1]));
    expect(b).toBeGreaterThanOrEqual(64 * t1); // Asterisk takes no less
    expect(2 * b).toBeLessThan(30_000);
  });
});
