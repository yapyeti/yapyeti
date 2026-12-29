import { GroupJoinRuleDto, GroupJoinRulesDto } from '@api/dto/group.dto';
import type { PrismaRepository } from '@api/repository/repository.service';
import { BadRequestException } from '@exceptions';
import { answeredInTime } from '@utils/answeredInTime';
import { mayBeTwoPeople, otherWriting } from '@utils/createJid';
import { setTimeout as delay } from 'timers/promises';

import {
  isSame,
  JoinRequestAnswer,
  JoinRequestNotice,
  JoinRequestService,
  Person,
  personOf,
} from './join-request.service';
import { ANSWER_TIMEOUT_MS } from './whatsapp.feature';

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_WAITING = 100;
/** In all the rules together: they are read again with each request. */
const MAX_PHONES = 10_000;
/** What came during a disconnection takes seconds. Without its end, nobody knows whom an administrator turned away. */
const CATCH_UP_SECONDS = 60;

const DEFAULTS = { enabled: false, perDay: null, secondsBetween: 60, rules: [] as GroupJoinRuleDto[] };
type Rules = Omit<typeof DEFAULTS, 'perDay'> & { perDay: number | null };

/** `asked`: the order left, and nothing else is known. `kept_out`: an administrator turned them away. */
type Decision = 'asked' | 'approved' | 'refused' | 'kept_out';

/** Who came by their own will. A member can propose anybody, also without them knowing. */
const ON_THEIR_OWN = ['invite_link', 'linked_group_join'];

/** They left WhatsApp, their request no longer exists, or WhatsApp does not let them join: the next one can be accepted. */
const ABOUT_THE_PERSON = ['400', '404', '408'];

/** Why somebody is left for a person to decide. */
class Doubt extends Error {}

const NOT_ON_THEIR_OWN = 'A member proposed this person: the rules only accept who asks on their own';
const NO_METHOD = 'WhatsApp does not say how this person came';
const NO_PHONE = 'WhatsApp does not say the phone of this person';
const NO_RULE = 'The phone of this person meets no rule of this group';
const ANSWERED_BEFORE =
  'The rules already asked for this person in this group, or an administrator turned them away before';
const DAY_IS_FULL = 'The rules have reached their limit of people for one day';
const SUSPENDED = 'The sends of this instance are suspended';
const DISCONNECTED = 'The instance is not connected to WhatsApp';
const NOT_CAUGHT_UP = 'WhatsApp has not finished sending what came while the instance was disconnected';
const NOT_LISTED = 'This person is not in the list of requests of WhatsApp: they withdrew it, or somebody answered it';
const TOO_MANY = `More than ${MAX_WAITING} people are waiting for the rules`;
const NOT_CHECKED = 'The rules could not be checked: the log of the server says why';
const NOT_STORED =
  'An administrator turned somebody away and it could not be stored, so the rules could let them in: the log of the server says why';

type Listed = Awaited<ReturnType<JoinRequestService['list']>>['requests'][number];

type Dependencies = {
  prisma: Pick<PrismaRepository, 'joinRule' | 'joinDecision' | 'instance'>;
  instanceId: () => string;
  isOpen: () => boolean;
  /** All that WhatsApp kept during a disconnection has come, and what came until now has been gone through. */
  hasCaughtUp: () => Promise<boolean>;
  ignoresGroups: () => Promise<boolean>;
  requests: Pick<JoinRequestService, 'list' | 'admit' | 'complete'>;
  announce: (notice: JoinRequestNotice) => void;
  /** Ends well always: what fails goes to the log. */
  attempt: <T>(step: string, run: () => T | Promise<T>) => Promise<T | undefined>;
};

const digits = (phone: string) => phone.split('@')[0];

/** With phones and prefixes, both have to be met. */
function meets({ phones, phonePrefixes }: GroupJoinRuleDto, phone: string): boolean {
  if (!phones && !phonePrefixes) return false;
  const other = mayBeTwoPeople(phone) ? undefined : otherWriting(phone);
  const writings = [phone, other].filter(Boolean).map(digits);
  return (
    (!phones || writings.some((number) => phones.includes(number))) &&
    (!phonePrefixes || phonePrefixes.some((prefix) => digits(phone).startsWith(prefix)))
  );
}

/** The failures of WhatsApp come as the answer of a route: the action, and then what happened. */
function failureOf(error: any): { code?: number; text: string } {
  const failure = Array.isArray(error?.message) ? error.message[1] : undefined;
  if (!failure?.reason) return { text: 'WhatsApp could not be asked' };
  return { code: failure.code, text: [failure.reason, failure.advice].filter(Boolean).join('. ') };
}

/**
 * Accepts the requests to join that meet the rules of their group, one at a time. Any doubt leaves the person as they
 * are and says why: somebody let in by mistake has already read the group, and somebody left waiting has not lost anything.
 */
export class JoinRuleService {
  /** Only reads what is stored here, so it is quick, and keeps the order in which the notices came. */
  private screening: Promise<unknown> = Promise.resolve();
  private waiting: JoinRequestNotice[] = [];
  private working?: Promise<void>;
  /** When the server starts, nobody knows when the last one was. */
  private lastAsked = Date.now();
  private paceMs = DEFAULTS.secondsBetween * 1000;
  private halted = new AbortController();
  private saving: Promise<unknown> = Promise.resolve();
  /** In case that it cannot be stored. */
  private stoppedHere: string | null = null;

  constructor(private readonly deps: Dependencies) {}

  public async read() {
    const { config, stopped } = await this.stored();
    const lastDay = await this.deps.prisma.joinDecision.findMany({
      where: this.askedLastDay(),
      orderBy: { createdAt: 'desc' },
      select: { groupJid: true, person: true, decision: true, createdAt: true },
    });
    return { ...config, stopped, lastDay };
  }

  /** One after another: each one keeps what the one before left. */
  public save(sent: GroupJoinRulesDto) {
    const saved = this.saving.then(() => this.write(sent));
    this.saving = saved.catch(() => undefined);
    return saved;
  }

  /** What is not sent stays as it was, so that they can be turned off without writing them again. */
  private async write({ enabled, perDay, secondsBetween, rules }: GroupJoinRulesDto) {
    const { config: before } = await this.stored();
    const sent = Object.entries({ enabled, perDay, secondsBetween, rules }).filter(([, value]) => value !== undefined);
    const next: Rules = { ...before, ...Object.fromEntries(sent) };
    if (next.rules.flatMap(({ phones }) => phones ?? []).length > MAX_PHONES) {
      throw new BadRequestException(`All the "phones" of the rules together cannot be more than ${MAX_PHONES}`);
    }
    if (next.enabled) await this.assertComplete(next);

    // Copied, because the types of the database only take objects without a class.
    const config = { ...next, rules: next.rules.map((rule) => ({ ...rule })) };
    const instanceId = this.deps.instanceId();
    const { stoppedHere } = this;
    // Before storing it: if they stop meanwhile, that stays.
    if (enabled) this.stoppedHere = null;
    const row = {
      where: { instanceId },
      create: { instanceId, config },
      // They can have stopped since they were read, and only who turns them on starts them again.
      update: { config, ...(enabled && { stopped: null }) },
    };
    await this.deps.prisma.joinRule.upsert(row).catch((error) => {
      this.stoppedHere ??= stoppedHere;
      throw error;
    });
    return this.read();
  }

  /** After the notice of a request has gone out. It does not make anybody wait. */
  public consider(notice: JoinRequestNotice) {
    void this.inOrder(() => this.deps.attempt('Rules to join', () => this.screen(notice)));
  }

  /**
   * Whoever an administrator turned away is not for the rules, in the groups that have them. `groupJid` is null when they
   * were taken out of several, and nobody knows which.
   */
  public keepOut(groupJid: string | null, people: Person[]) {
    return this.inOrder(() =>
      this.noteKeptOut(groupJid, people).catch(async (error) => {
        await this.stop(NOT_STORED).catch(() => undefined);
        throw error;
      }),
    );
  }

  private inOrder<T>(run: () => Promise<T>): Promise<T> {
    const done = this.screening.then(run);
    this.screening = done.catch(() => undefined);
    return done;
  }

  private async noteKeptOut(groupJid: string | null, people: Person[]) {
    const { config } = await this.stored();
    const groups = [...new Set(config.rules.map((rule) => rule.groupJid))].filter(
      (one) => groupJid === null || one === groupJid,
    );
    if (!groups.length) return;

    const instanceId = this.deps.instanceId();
    const decision: Decision = 'kept_out';
    const known = await Promise.all(people.map((person) => this.deps.requests.complete(person)));
    // With the other way to write the phone too: here, one more never lets anybody in.
    const addresses = known.flatMap(({ lid, phone }) => [lid, phone, phone && otherWriting(phone)]).filter(Boolean);
    await this.deps.prisma.joinDecision.createMany({
      data: groups.flatMap((group) => addresses.map((person) => ({ instanceId, groupJid: group, person, decision }))),
      skipDuplicates: true,
    });
  }

  /** The instance stops: who was waiting stays for a person. */
  public halt() {
    this.waiting = [];
    this.halted.abort();
    this.halted = new AbortController();
  }

  /** The server stops: what had come is stored, and whoever was being admitted is told. */
  public async end() {
    await this.screening;
    this.halt();
    await this.working;
    // It stores a stop that could not be stored before: the next server would not know it.
    await this.deps.attempt('Rules to join', () => this.stored());
  }

  private async screen(notice: JoinRequestNotice) {
    const person = personOf(notice.participant, notice.participantPn);
    if (notice.action !== 'created') {
      this.waiting = this.waiting.filter((other) => !(other.id === notice.id && isSameAs(other, person)));
      return;
    }

    await this.orLeave(notice, async () => {
      if (!(await this.applyTo(notice.id, person, notice.method))) return;
      if (this.waiting.some((other) => other.id === notice.id && isSameAs(other, person))) return;
      if (this.waiting.length >= MAX_WAITING) throw new Doubt(TOO_MANY);
      this.waiting.push(notice);
      this.start();
    });
  }

  private start() {
    this.working ??= this.work().finally(() => {
      this.working = undefined;
      if (this.waiting.length) this.start();
    });
  }

  private async work() {
    const { signal } = this.halted;
    while (this.waiting.length && !signal.aborted) {
      const [notice] = this.waiting;
      await delay(Math.max(0, this.lastAsked + this.paceMs - Date.now()), undefined, { signal }).catch(() => undefined);
      await this.catchUp(signal);
      // They may have withdrawn it meanwhile, or the instance has stopped.
      if (signal.aborted || this.waiting[0] !== notice) continue;

      this.waiting.shift();
      await this.deps.attempt('Rules to join', () => this.orLeave(notice, () => this.decide(notice, signal)));
    }
  }

  /** Waits for what came during a disconnection: an administrator can have turned them away in it. */
  private async catchUp(signal: AbortSignal) {
    for (let left = CATCH_UP_SECONDS; left > 0 && !signal.aborted && this.deps.isOpen(); left--) {
      if (await this.deps.hasCaughtUp()) break;
      await delay(1000, undefined, { signal }).catch(() => undefined);
    }
    await this.screening;
  }

  private async decide(notice: JoinRequestNotice, signal: AbortSignal) {
    const { id: groupJid, method } = notice;
    if (!(await this.applyTo(groupJid, personOf(notice.participant, notice.participantPn), method))) return;
    await this.assertUpToDate();

    const request = await this.listed(notice);
    const person = personOf(request.jid, request.phone_number);
    if (!person.phone) throw new Doubt(NO_PHONE);
    if (!request.request_method) throw new Doubt(NO_METHOD);
    // Again, with what WhatsApp has just said, and in case that they were turned away or the rules changed meanwhile.
    await this.assertUpToDate();
    if (!(await this.applyTo(groupJid, person, request.request_method)) || signal.aborted) return;

    await this.reserve(groupJid, person.phone);
    const outcome = await this.order(groupJid, request, signal);
    if (outcome.done) {
      this.deps.announce({
        ...notice,
        action: 'approved',
        participantPn: person.phone,
        method: request.request_method,
      });
    }
    if (outcome.done !== null) {
      await this.deps.attempt('Outcome of the rules to join', () =>
        this.note(groupJid, person.phone, outcome.done ? 'approved' : 'refused'),
      );
    }
    if (outcome.done) return;
    // The group is full, or WhatsApp asks to go slower: it would answer the same to the next one.
    if (!ABOUT_THE_PERSON.includes(outcome.status)) await this.stop(outcome.reason);
    throw new Doubt(outcome.reason);
  }

  private async assertUpToDate() {
    const hasCaughtUp = await this.deps.hasCaughtUp();
    if (!this.deps.isOpen()) throw new Doubt(DISCONNECTED);
    if (!hasCaughtUp) throw new Doubt(NOT_CAUGHT_UP);
    await this.screening;
  }

  /** false: this group has no rules, or they are off. It throws the doubt that there is with this person. */
  private async applyTo(groupJid: string, { lid, phone }: Person, method: string | null): Promise<boolean> {
    const { config, stopped } = await this.stored();
    const rules = config.enabled ? config.rules.filter((rule) => rule.groupJid === groupJid) : [];
    // With the groups ignored nobody is told who asks, so nobody would know whom the rules let in.
    if (!rules.length || (await this.deps.ignoresGroups())) return false;
    this.paceMs = config.secondsBetween * 1000;

    if (stopped) throw new Doubt(`The rules are stopped. ${stopped}`);
    if (method && !ON_THEIR_OWN.includes(method)) throw new Doubt(NOT_ON_THEIR_OWN);
    if (phone && !rules.some((rule) => meets(rule, phone))) throw new Doubt(NO_RULE);

    const { prisma, instanceId } = this.deps;
    // With the address that is stored of them too: they may have been turned away by it.
    const person = { in: Object.values(await this.deps.requests.complete({ lid, phone })).filter(Boolean) };
    const before = await prisma.joinDecision.findFirst({ where: { instanceId: instanceId(), groupJid, person } });
    if (before) throw new Doubt(ANSWERED_BEFORE);
    if ((await prisma.joinDecision.count({ where: this.askedLastDay() })) >= config.perDay)
      throw new Doubt(DAY_IS_FULL);

    const instance = await prisma.instance.findUnique({ where: { id: instanceId() }, select: { sendStop: true } });
    if (!instance || instance.sendStop) throw new Doubt(SUSPENDED);
    return true;
  }

  /** The request as WhatsApp has it now, read once. What the notice said can be old, or come from what is stored here. */
  private async listed(notice: JoinRequestNotice) {
    this.lastAsked = Date.now();
    const { requests } = await answeredInTime(this.deps.requests.list(notice.id), ANSWER_TIMEOUT_MS).catch(
      async (error) => {
        const { code, text } = failureOf(error);
        if (code === 429) await this.stop(text);
        throw new Doubt(text);
      },
    );
    const asked = personOf(notice.participant, notice.participantPn);
    const request = requests.find(({ jid, phone_number }) => {
      const one = personOf(jid, phone_number);
      // A phone that changed hands is stored with whoever had it before: the LID says who asks now.
      return asked.lid && one.lid ? asked.lid === one.lid : isSame(asked, one);
    });
    if (!request) throw new Doubt(NOT_LISTED);
    return request;
  }

  /** Before the order: whatever happens next, this person is never asked for twice, and counts for the day. */
  private async reserve(groupJid: string, person: string) {
    const decision: Decision = 'asked';
    await this.deps.prisma.joinDecision
      .create({ data: { instanceId: this.deps.instanceId(), groupJid, person, decision } })
      .catch((error) => {
        throw error?.code === 'P2002' ? new Doubt(ANSWERED_BEFORE) : error;
      });
  }

  /** A refusal of the whole order, or no answer, stops the rules: insisting is what WhatsApp punishes. */
  private async order(groupJid: string, request: Listed, signal: AbortSignal): Promise<JoinRequestAnswer> {
    this.lastAsked = Date.now();
    const { participants } = await this.deps.requests.admit(groupJid, request).catch(async (error) => {
      const { text } = failureOf(error);
      // Not when it is this instance that ends the connection.
      if (!signal.aborted) await this.stop(text);
      throw new Doubt(text);
    });
    return participants[0];
  }

  private async note(groupJid: string, person: string, decision: Decision) {
    const instanceId = this.deps.instanceId();
    await this.deps.prisma.joinDecision.update({
      where: { instanceId_groupJid_person: { instanceId, groupJid, person } },
      data: { decision },
    });
  }

  private async stop(reason: string) {
    const stopped = reason.slice(0, 255);
    this.stoppedHere = stopped;
    await this.deps.prisma.joinRule.updateMany({ where: { instanceId: this.deps.instanceId() }, data: { stopped } });
  }

  /** Whoever the rules do not accept is announced with the reason, also when the reason is a failure of this server. */
  private async orLeave(notice: JoinRequestNotice, run: () => Promise<void>) {
    try {
      await run();
    } catch (error) {
      const reason = error instanceof Doubt ? error.message : NOT_CHECKED;
      this.deps.announce({ ...notice, action: 'needs_review', reason });
      if (!(error instanceof Doubt)) throw error;
    }
  }

  private async stored(): Promise<{ config: Rules; stopped: string | null }> {
    const row = await this.deps.prisma.joinRule.findUnique({ where: { instanceId: this.deps.instanceId() } });
    if (!row) return { config: DEFAULTS, stopped: null };

    const unsaved = row.stopped ? null : this.stoppedHere;
    if (unsaved) await this.deps.attempt('Stop of the rules to join', () => this.stop(unsaved));
    return { config: { ...DEFAULTS, ...(row.config as object) }, stopped: row.stopped ?? unsaved };
  }

  /** Those asked for count, also if WhatsApp refused them: it is what it sees. */
  private askedLastDay() {
    const kept: Decision = 'kept_out';
    return {
      instanceId: this.deps.instanceId(),
      decision: { not: kept },
      createdAt: { gte: new Date(Date.now() - DAY_MS) },
    };
  }

  private async assertComplete({ perDay, rules }: Rules) {
    if (!perDay) throw new BadRequestException('"perDay" is missing: how many people the rules can accept in one day');
    if (!rules.length) throw new BadRequestException('"rules" is empty: write whom to accept, and in which group');
    if (await this.deps.ignoresGroups()) {
      throw new BadRequestException(
        'The settings of this instance ignore the groups, and its requests with them: turn off "groupsIgnore" first',
      );
    }
  }
}

function isSameAs({ participant, participantPn }: JoinRequestNotice, person: Person) {
  return isSame(personOf(participant, participantPn), person);
}
