import { randomBytes } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';

import type { Config } from './config.js';
import { lastDigits } from './numbers.js';
import { Refusal } from './refusal.js';

export type Action = 'send_text' | 'reply_to_message' | 'place_call';
export type Outcome = 'trying' | 'done' | 'refused' | 'unknown' | 'over the limit';
type Line = { at: string; id: string; instance: string; action: Action; to: string; outcome: Outcome };

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

const codeOf = (error: unknown) => (error as NodeJS.ErrnoException | undefined)?.code ?? 'it cannot be read';

/**
 * What was sent and called, in a file: who looks after the account can read it, and the limits are counted from it. Each
 * conversation with the AI starts another process, so a count in memory would begin again with each one.
 *
 * Every attempt counts, also one that fails. Without the file, nothing is sent.
 */
export class SentLog {
  readonly #config: Config;
  /** Somebody can have edited the file, and left its last line without an end. */
  #isCut = false;

  constructor(config: Config) {
    this.#config = config;
    this.#orRefuse(() => mkdirSync(dirname(config.log), { recursive: true, mode: 0o700 }));
    this.#append();
  }

  /** How many are left. */
  left(): { thisHour: number; today: number } {
    const { hour, day } = this.#countOf(this.#lines());
    const { perHour, perDay } = this.#config;
    return { thisHour: Math.max(0, Math.min(perHour - hour, perDay - day)), today: Math.max(0, perDay - day) };
  }

  /**
   * Takes one of the places that are left, or refuses. First it writes its line, and then counts the ones before it: of
   * several processes that ask at once, each one sees the lines of those that wrote earlier, and none counts itself out
   * because of a later one.
   */
  reserve(action: Action, phone: string): (outcome: Outcome) => void {
    if (this.#isFull(this.#lines())) throw this.#overLimit();

    const id = randomBytes(6).toString('hex');
    const write = (outcome: Outcome) =>
      this.#append({
        at: new Date().toISOString(),
        id,
        instance: this.#config.instance,
        action,
        to: lastDigits(phone),
        outcome,
      });
    write('trying');

    const lines = this.#lines();
    const mine = this.#orRefuse(() => {
      const place = lines.findIndex((line) => line.id === id);
      if (place < 0) throw new Error();
      return place;
    });
    if (this.#isFull(lines.slice(0, mine), lines)) {
      write('over the limit');
      throw this.#overLimit();
    }
    return write;
  }

  #countOf(lines: Line[], all = lines) {
    const neverLeft = new Set(all.filter(({ outcome }) => outcome === 'over the limit').map(({ id }) => id));
    const now = Date.now();
    const ages = lines
      .filter(({ instance, outcome }) => instance === this.#config.instance && outcome === 'trying')
      .filter(({ id }) => !neverLeft.has(id))
      .map(({ at }) => now - Date.parse(at));
    return { hour: ages.filter((age) => age < HOUR_MS).length, day: ages.filter((age) => age < DAY_MS).length };
  }

  #isFull(lines: Line[], all?: Line[]) {
    const { hour, day } = this.#countOf(lines, all);
    return hour >= this.#config.perHour || day >= this.#config.perDay;
  }

  #overLimit() {
    const { perHour, perDay } = this.#config;
    return new Refusal(
      `The limit of the owner is ${perHour} an hour and ${perDay} a day, with messages and calls together, and it is ` +
        'reached. Nothing was sent. It opens again by itself, and only the owner can change it',
    );
  }

  #lines(): Line[] {
    const text = this.#orRefuse(() => {
      try {
        return readFileSync(this.#config.log, 'utf8');
      } catch (error) {
        // The owner can delete it while this runs, and the count begins again.
        if (codeOf(error) === 'ENOENT') return '';
        throw error;
      }
    });
    this.#isCut = text !== '' && !text.endsWith('\n');
    return text.split('\n').flatMap((line, i) => {
      if (!line) return [];
      return this.#orRefuse(
        () => {
          const read: Line = JSON.parse(line);
          if (Number.isNaN(Date.parse(read.at))) throw new Error();
          return read;
        },
        ` The line ${i + 1} is damaged: correct it or delete it.`,
      );
    });
  }

  /** Several processes can write at once: the system puts each line whole at the end. */
  #append(line?: Line) {
    const text = line ? `${this.#isCut ? '\n' : ''}${JSON.stringify(line)}\n` : '';
    this.#orRefuse(() => appendFileSync(this.#config.log, text, { mode: 0o600 }));
  }

  #orRefuse<T>(work: () => T, hint = ''): T {
    try {
      return work();
    } catch (error) {
      const { log } = this.#config;
      throw new Refusal(
        `The log of what is sent, ${log}, does not work (${codeOf(error)}).${hint} Without it nothing is sent`,
      );
    }
  }
}
