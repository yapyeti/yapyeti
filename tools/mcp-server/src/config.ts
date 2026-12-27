import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

import { phoneOf } from './numbers.js';

export type Config = Readonly<{
  url: string;
  key: string;
  instance: string;
  /** Digits only. Empty is nobody. */
  sendTo: readonly string[];
  callTo: readonly string[];
  perHour: number;
  perDay: number;
  hideNumbers: boolean;
  /** The file with what was sent. */
  log: string;
}>;

const PER_HOUR = 10;
const PER_DAY = 50;
const MOST = 1000;

/** The whole configuration. It is read once, at start: no tool gets it to change it. */
export function configOf(env: NodeJS.ProcessEnv): Config {
  const required = (name: string) => {
    const value = env[name];
    if (!value) throw new Error(`${name} is missing`);
    // Some programs leave the name of a variable that they do not have.
    if (/^\$\{?\w+\}?$/.test(value)) throw new Error(`${name} has the name of a variable, and not its value`);
    return value;
  };

  const list = (name: string) => {
    const written = (env[name] ?? '').split(',').filter((one) => one.trim());
    const numbers = written.map((one, i) => {
      const phone = phoneOf(one.trim());
      if (phone) return phone;
      throw new Error(
        `${name}: the entry ${i + 1} is not a phone number with its country code, such as 15550100001. ` +
          'Groups, addresses with @ and patterns with * are not accepted',
      );
    });
    return Object.freeze([...new Set(numbers)]);
  };

  const limit = (name: string, byDefault: number) => {
    const written = env[name] || String(byDefault);
    const value = /^\d{1,4}$/.test(written) ? Number(written) : 0;
    if (value >= 1 && value <= MOST) return value;
    throw new Error(`${name} has to be a whole number from 1 to ${MOST}`);
  };

  const isOn = (name: string) => {
    const written = env[name] || 'false';
    if (written !== 'true' && written !== 'false') throw new Error(`${name} has to be true or false`);
    return written === 'true';
  };

  const log = env.YAPYETI_SENT_LOG || join(homedir(), '.yapyeti', 'mcp-sent.jsonl');
  // Each project would have its own, and each one its own limits.
  if (!isAbsolute(log)) throw new Error('YAPYETI_SENT_LOG has to be a whole path, from the root of the disk');

  return Object.freeze({
    url: required('YAPYETI_URL'),
    key: required('YAPYETI_KEY'),
    instance: required('YAPYETI_INSTANCE'),
    sendTo: list('YAPYETI_SEND_TO'),
    callTo: list('YAPYETI_CALL_TO'),
    perHour: limit('YAPYETI_MAX_PER_HOUR', PER_HOUR),
    perDay: limit('YAPYETI_MAX_PER_DAY', PER_DAY),
    hideNumbers: isOn('YAPYETI_HIDE_NUMBERS'),
    log,
  });
}
