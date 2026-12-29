import { readdirSync } from 'node:fs';
import { checkAddress } from './outbound.mjs';

/** What is written in the environment, checked before anything starts: `.env.example` says what each one is. */

const MINUTE = 60_000;
const MIN_TOKEN = 16;

export class Settings {
  /** @param {Record<string, string | undefined>} env */
  constructor(env) {
    this.env = env;
    this.allowedHosts = this.list('OUTBOUND_ALLOWED_HOSTS');
  }

  text(name, byDefault) {
    const value = this.env[name]?.trim() || byDefault;
    if (value === undefined) throw new Error(`${name} is missing`);
    return value;
  }

  /** Where something is going to be sent. It is checked now, and again in each request. */
  address(name, byDefault) {
    const value = this.text(name, byDefault);
    checkAddress(value, this.allowedHosts);
    return value;
  }

  optional(name) {
    return this.env[name]?.trim() || undefined;
  }

  token(name) {
    const value = this.text(name);
    if (value.length < MIN_TOKEN) throw new Error(`${name} must have at least ${MIN_TOKEN} characters`);
    return value;
  }

  flag(name, byDefault) {
    const value = this.text(name, String(byDefault));
    if (!['true', 'false'].includes(value)) throw new Error(`${name} must be true or false`);
    return value === 'true';
  }

  number(name, byDefault, { min, max }) {
    const value = Number(this.text(name, String(byDefault)));
    if (!(value >= min && value <= max)) throw new Error(`${name} must be a number from ${min} to ${max}`);
    return value;
  }

  /** In whole milliseconds, which is what the memory keeps. */
  time(name, byDefault, unitMs, limits) {
    return Math.round(this.number(name, byDefault, limits) * unitMs);
  }

  date(name) {
    const value = this.optional(name);
    const at = value && Date.parse(value);
    if (Number.isNaN(at)) throw new Error(`${name} must be a date, such as 2026-01-31 or 2026-01-31T09:00:00Z`);
    return at || undefined;
  }

  list(name) {
    return (this.optional(name) ?? '')
      .split(',')
      .map((one) => one.trim())
      .filter(Boolean);
  }

  countryCode(name) {
    const value = this.optional(name);
    if (value && !/^\+?[1-9]\d{0,2}$/.test(value)) throw new Error(`${name} must be a country code, such as 34`);
    return value?.replace('+', '');
  }

  timeZone(name) {
    const value = this.text(name, 'UTC');
    if (!Intl.supportedValuesOf('timeZone').includes(value) && value !== 'UTC')
      throw new Error(`${name} must be a time zone, such as Europe/Madrid`);
    return value;
  }

  /** @returns {Record<string, string> | undefined} */
  fields(name) {
    const value = this.optional(name);
    if (!value) return undefined;
    let fields;
    try {
      fields = JSON.parse(value);
    } catch {
      fields = undefined;
    }
    const isRight = fields && !Array.isArray(fields) && Object.values(fields).every((path) => typeof path === 'string');
    if (!isRight) throw new Error(`${name} must be a JSON object of texts, such as {"phone": "contact.phone"}`);
    return fields;
  }
}

/** The CRMs that there are: a file for each one. */
const CRMS = readdirSync(new URL('./adapters/', import.meta.url))
  .map((file) => file.replace(/\.mjs$/, ''))
  .sort();

/**
 * The adapter that was chosen. `create` takes the clock of the tests.
 * @param {Record<string, string | undefined>} env
 * @returns {Promise<{ secrets: string[], create: (parts?: object) => import('./contract.mjs').Adapter }>}
 */
export async function readCrm(env) {
  const settings = new Settings(env);
  const crm = settings.text('CRM', 'hubspot');
  if (!CRMS.includes(crm)) throw new Error(`CRM must be one of: ${CRMS.join(', ')}`);
  const { fromSettings } = await import(`./adapters/${crm}.mjs`);
  return fromSettings(settings);
}

/** @param {Record<string, string | undefined>} env */
export async function readSettings(env) {
  const settings = new Settings(env);
  const { secrets, create } = await readCrm(env);
  const apiKey = settings.text('YAPYETI_API_KEY');
  const token = settings.token('CONNECTOR_TOKEN');

  return {
    yapyeti: {
      url: settings.text('YAPYETI_URL'),
      apiKey,
      allowHttp: settings.flag('YAPYETI_ALLOW_HTTP', false),
    },
    instance: settings.text('YAPYETI_INSTANCE'),
    createAdapter: create,
    secrets: [apiKey, token, ...secrets],

    since: settings.date('LOG_SINCE'),
    conversations: settings.flag('LOG_CONVERSATIONS', true),
    calls: settings.flag('LOG_CALLS', true),
    text: settings.flag('LOG_TEXT', true),
    quietMs: settings.time('QUIET_MINUTES', 30, MINUTE, { min: 0.01, max: 24 * 60 }),
    pollMs: settings.time('POLL_SECONDS', 30, 1000, { min: 0.1, max: 3600 }),
    settleMs: settings.time('CRM_SETTLE_SECONDS', 120, 1000, { min: 1, max: 3600 }),
    homeCode: settings.countryCode('HOME_COUNTRY_CODE'),
    timeZone: settings.timeZone('TIME_ZONE'),

    file: settings.text('DATABASE_FILE', './data/crm-connector.db'),
    host: settings.text('HOST', '127.0.0.1'),
    port: settings.number('PORT', 8094, { min: 0, max: 65_535 }),
    token,
  };
}
