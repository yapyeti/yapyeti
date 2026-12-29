import { warning } from '@api/services/send-limits';
import { Boom } from '@hapi/boom';
import { answeredInTime } from '@utils/answeredInTime';
import { whatsappFailure } from '@utils/whatsappError';
import { BinaryNode, getBinaryNodeChild, getBinaryNodeChildren, S_WHATSAPP_NET, WASocket } from 'baileys';
import { isDeepStrictEqual } from 'util';

import { ANSWER_TIMEOUT_MS } from './whatsapp.feature';

export type Restriction = {
  status: 'restricted' | 'none' | 'unknown';
  /** As WhatsApp writes it, such as `WEB_COMPANION_ONLY`. */
  type: string | null;
  endsAt: string | null;
};

export type NewChats = {
  /** `running_out`: WhatsApp has warned that few are left. */
  status: 'available' | 'running_out' | 'reached' | 'unknown';
  limit: number | null;
  used: number | null;
  left: number | null;
  /** When WhatsApp starts to count again. */
  renewsAt: string | null;
};

/** `checkedAt`: the last time that WhatsApp said something about it. `reason`: why it is not known. */
type Checked<T> = T & { checkedAt: string | null; reason: string | null };

export type AccountLimits = { restriction: Checked<Restriction>; newChats: Checked<NewChats> };

type Part = keyof AccountLimits;

export type AccountLimitsNotice = AccountLimits & { changed: Part };

const SAID_NOTHING = 'WhatsApp answered without saying it';

/** What was said, until when it counts, and what there is to say about it. */
type Heard<T> = { said: T; until: number; note?: string };

const HOUR_MS = 3_600_000;

/**
 * Between two questions about the same, whatever the first one got: WhatsApp Web only asks when its page is opened.
 * It is also what an answer without a date counts for, so that it does not make anybody ask sooner.
 */
const PAUSE_MS = 6 * HOUR_MS;

/** The same, when there is a sign of a change. */
const SHORT_PAUSE_MS = HOUR_MS;

// The queries of WhatsApp Web, from its public code of 2026-12-27.
const QUESTIONS = {
  restriction: { id: '23983697327930364', field: 'xwa2_fetch_account_reachout_timelock', variables: {} },
  newChats: {
    id: '27910975521856601',
    field: 'xwa2_message_capping_info',
    variables: { input: { type: 'INDIVIDUAL_NEW_CHAT_THREAD' } },
  },
};

const NOTICES = new Map<unknown, { part: Part; field: string }>([
  ['NotificationUserReachoutTimelockUpdate', { part: 'restriction', field: 'xwa2_notify_account_reachout_timelock' }],
  ['MessageCappingInfoNotification', { part: 'newChats', field: 'xwa2_notify_new_chat_messages_capping_info_update' }],
]);

/** Settings that WhatsApp gives to each account: how many new chats it counts up to, and a switch that stops counting. */
const LIMIT_SETTINGS = ['29369', 'wa_individual_new_chat_thread_capping_limit'];
const SWITCH_SETTINGS = ['34795', 'wa_nct_capping_kill_switch_enabled'];

const NEW_CHATS_STATUS = new Map<unknown, NewChats['status']>([
  ['NONE', 'available'],
  ['FIRST_WARNING', 'running_out'],
  ['SECOND_WARNING', 'running_out'],
  ['CAPPED', 'reached'],
]);

/** Codes with which WhatsApp refuses a message. The first one says it all; the other one is given for more reasons. */
const NEW_CHATS_REACHED = '475';
const MAYBE_RESTRICTED = '463';

/** WhatsApp writes its numbers and its dates, in seconds, as a number or as a text. */
function whole(value: unknown): number | null {
  const isWritten = typeof value === 'number' || typeof value === 'string';
  return isWritten && /^\d{1,12}$/.test(String(value)) ? Number(value) : null;
}

/** null: it did not give one. It writes 0, or nothing, for a date that there is not. */
const dateOf = (seconds: unknown) => (whole(seconds) ? new Date(whole(seconds) * 1000) : null);

const untilOf = (end: Date | null) => end?.getTime() ?? Date.now() + PAUSE_MS;

function readJson(content: BinaryNode['content']): any {
  if (!content || Array.isArray(content)) return;
  try {
    return JSON.parse(Buffer.from(content as Uint8Array).toString());
  } catch {
    // Not what WhatsApp Web reads either: the same as if it had said nothing.
  }
}

/** undefined: WhatsApp does not say it. */
function readRestriction(payload: any): Heard<Restriction> | undefined {
  if (payload?.is_active === false) return { said: { status: 'none', type: null, endsAt: null }, until: Infinity };
  if (payload?.is_active !== true) return;

  const end = dateOf(payload.time_enforcement_ends);
  const type = typeof payload.enforcement_type === 'string' ? payload.enforcement_type.slice(0, 60) : null;
  return { said: { status: 'restricted', type, endsAt: end?.toISOString() ?? null }, until: untilOf(end) };
}

/** undefined: WhatsApp does not say it. A total of 0 is how it writes that there is none, and not that none are left. */
function readNewChats(payload: any): Heard<NewChats> | undefined {
  const status = NEW_CHATS_STATUS.get(payload?.capping_status) ?? 'unknown';
  const limit = whole(payload?.total_quota) || null;
  if (!limit && status !== 'reached' && status !== 'running_out') return;

  const used = limit && whole(payload.used_quota) !== null ? Math.min(whole(payload.used_quota), limit) : null;
  const left = used === null ? null : limit - used;
  const renewal = dateOf(payload.cycle_end_timestamp);
  return {
    said: { status, limit, used, left: status === 'reached' ? 0 : left, renewsAt: renewal?.toISOString() ?? null },
    until: untilOf(renewal),
    note: status === 'unknown' ? 'WhatsApp describes it in a way that is not known here' : undefined,
  };
}

/** One of the two things that WhatsApp says, with how long it counts and when it can be asked again. */
class Answer<T extends { status: string }> {
  public askedAt = -Infinity;
  public asking?: Promise<void>;
  /** By the clock of this server. */
  public saidAt = -Infinity;
  private heard?: Heard<T>;
  /** What the last notice was about, or what the next one has to be different from. */
  private told?: T;
  private doubt?: string;
  private doubtedAt = -Infinity;

  /** `calm`: how it is said that there is no limit in force. */
  constructor(
    private readonly unknown: T,
    private readonly calm: T['status'],
  ) {}

  public get isCurrent() {
    return !!this.heard && !this.doubt && Date.now() < this.heard.until;
  }

  private get isLimit() {
    return this.isCurrent && ![this.calm, 'unknown'].includes(this.heard.said.status);
  }

  /** True when it is news. That there is no limit is not, when it is the answer to the first question. */
  public hear(heard: Heard<T>, isNotice: boolean): boolean {
    // A limit that ended long ago is not the same one, although it says the same.
    const isOld = !!this.heard && Date.now() - this.heard.until > PAUSE_MS;
    const before = isOld ? this.unknown : this.told;

    this.heard = heard;
    this.saidAt = Date.now();
    this.doubt = undefined;
    // It ended before it arrived.
    if (!this.isCurrent) return false;

    this.told = heard.said;
    return before ? !isDeepStrictEqual(before, heard.said) : this.isLimit || isNotice;
  }

  /** It was asked, and not said. A limit counts until its end; that there is none cannot be taken for granted. */
  public notSaid(reason: string) {
    const wasToldMeanwhile = this.isCurrent && this.saidAt >= this.askedAt;
    if (!this.isLimit && !wasToldMeanwhile) this.doubt = reason;
  }

  /** A sign that there may be a limit that is not known. */
  public suspect(reason: string) {
    if (this.isLimit) return;
    this.doubt = reason;
    this.doubtedAt = Date.now();
  }

  /** What was said no longer counts, and what there is now is not known. True when it was a limit: that is news. */
  public drop(reason: string): boolean {
    const wasLimit = this.isLimit;
    if (wasLimit) this.told = this.unknown;
    this.doubt = reason;
    return wasLimit;
  }

  public mayBeAsked() {
    const now = Date.now();
    const endedAt = this.heard && this.heard.until <= now ? this.heard.until : -Infinity;
    const sign = Math.max(this.doubtedAt, endedAt);
    const hasSign = sign > -Infinity && sign >= this.askedAt;
    // What it says on its own is as good as an answer.
    const last = Math.max(this.askedAt, this.isCurrent ? this.saidAt : -Infinity);
    return now - last >= (hasSign ? SHORT_PAUSE_MS : PAUSE_MS);
  }

  /** `isAway`: nothing arrives from WhatsApp. A limit still counts, but there may be one where there was none. */
  public view(neverSaid: string, isAway: boolean): Checked<T> {
    const checkedAt = this.heard ? new Date(this.saidAt).toISOString() : null;
    if (this.isLimit || (this.isCurrent && !isAway)) {
      return { ...this.heard.said, checkedAt, reason: this.heard.note ?? null };
    }
    const hasEnded = !!this.heard && Date.now() >= this.heard.until;
    const ended = 'What WhatsApp said has ended, and it has not said what comes next';
    return { ...this.unknown, checkedAt, reason: this.doubt ?? (hasEnded ? ended : neverSaid) };
  }
}

/** What is known of one account. */
class Known {
  public readonly restriction = new Answer<Restriction>({ status: 'unknown', type: null, endsAt: null }, 'none');
  public readonly newChats = new Answer<NewChats>(
    { status: 'unknown', limit: null, used: null, left: null, renewsAt: null },
    'available',
  );
  /** When WhatsApp wrote what is known of each one, in seconds and by its own clock. */
  public restrictionSentAt = 0;
  public newChatsSentAt = 0;
  public hasLimit?: boolean;
  public isSwitchedOff?: boolean;

  /** Whether WhatsApp counts the new chats of the account. undefined: it has not said it. */
  public get isCounted(): boolean | undefined {
    return this.isSwitchedOff ? false : this.hasLimit;
  }
}

export type AccountLimitsDependencies = {
  /** Read on every call: the socket is replaced on each reconnection. */
  client: () => WASocket | undefined;
  isOpen: () => boolean;
  announce: (notice: AccountLimitsNotice) => void;
  /** Stops the sends: WhatsApp has asked to go slower. */
  pause: (reason: string) => Promise<void>;
};

/**
 * Whether WhatsApp has restricted the account, and how many new chats it has left. WhatsApp tells the changes on its own.
 * It is asked only when somebody wants to know and it is not known, never on a timer: a strange question can count
 * against the number. What it does not say is unknown, and never "no limit".
 */
export class AccountLimitsService {
  private account?: string;
  private kept = new Known();

  constructor(private readonly deps: AccountLimitsDependencies) {}

  /** It belongs to the number, which can change without changing the instance. */
  private get known(): Known {
    const account = this.deps.client()?.user?.id?.split(/[:@]/)[0];
    if (account && account !== this.account) {
      if (this.account) this.kept = new Known();
      this.account = account;
    }
    return this.kept;
  }

  /** For each new connection, before it says anything. */
  public listen(client: WASocket) {
    client.ws.on('CB:notification,type:mex', (node: BinaryNode) => this.readNotice(node));
    client.ws.on('CB:ack,class:message', ({ attrs }: BinaryNode) => this.readRefusal(attrs.error));
    client.ws.on('CB:iq,,props', (node: BinaryNode) => this.readSettings(node));
  }

  public async read(): Promise<AccountLimits> {
    // WhatsApp Web does not ask for what it is told that is not counted.
    await Promise.all([this.ask('restriction'), this.known.isCounted !== false && this.ask('newChats')]);
    return this.view();
  }

  /**
   * Why the account cannot write to somebody new right now, and for how long. undefined: nothing is known against it.
   * With `mayAsk` it asks what is not known, because after a restart nothing is.
   */
  public async newChatsStop(mayAsk: boolean): Promise<{ reason: string; waitMs?: number } | undefined> {
    const { restriction, newChats, isCounted } = this.known;
    if (mayAsk) {
      await Promise.all([
        !restriction.isCurrent && this.ask('restriction'),
        !newChats.isCurrent && isCounted !== false && this.ask('newChats'),
      ]);
    }

    const now = this.view();
    const stop = (why: string, end: string | null) => ({
      reason: `${why}${end ? ` until ${end}` : ''}. Nothing was sent: this person has not written to the account before`,
      waitMs: end ? Date.parse(end) - Date.now() : undefined,
    });
    if (now.restriction.status === 'restricted') {
      return stop('WhatsApp has restricted the new chats of this account', now.restriction.endsAt);
    }
    if (now.newChats.status === 'reached') {
      return stop('This account has no new chats left in WhatsApp', now.newChats.renewsAt);
    }
  }

  private view(isAway = !this.deps.isOpen()): AccountLimits {
    const neverSaid = isAway
      ? 'The instance is not connected, so WhatsApp cannot be asked'
      : 'WhatsApp has not said it';
    return {
      restriction: this.known.restriction.view(neverSaid, isAway),
      newChats: this.known.newChats.view(neverSaid, isAway),
    };
  }

  /** Whoever asks at the same time shares the question. A failure counts as one, so that nobody can insist. */
  private async ask(part: Part): Promise<void> {
    const answer = this.known[part];
    if (!answer.asking && this.deps.isOpen() && answer.mayBeAsked()) {
      answer.askedAt = Date.now();
      answer.asking = this.question(part, this.known).finally(() => (answer.asking = undefined));
    }
    await answer.asking;
  }

  private async question(part: Part, known: Known): Promise<void> {
    let payload: any;
    try {
      payload = await answeredInTime(this.query(QUESTIONS[part]), ANSWER_TIMEOUT_MS);
    } catch (error) {
      known[part].notSaid(`WhatsApp did not say it: ${whatsappFailure(error).reason}`);
      const reason = warning(error, 'whatsapp');
      if (reason) await this.deps.pause(reason);
      return;
    }
    // Another number was linked meanwhile.
    if (known !== this.known) return;
    // What it kept to tell while the instance was away is older than this answer.
    if (part === 'restriction') known.restrictionSentAt = Math.floor(Date.now() / 1000);
    if (!this.hear(part, payload, false)) known[part].notSaid(SAID_NOTHING);
  }

  private async query({ id, field, variables }: (typeof QUESTIONS)[Part]) {
    const answer: BinaryNode = await this.deps.client().query({
      tag: 'iq',
      attrs: { type: 'get', to: S_WHATSAPP_NET, xmlns: 'w:mex' },
      content: [{ tag: 'query', attrs: { query_id: id }, content: Buffer.from(JSON.stringify({ variables })) }],
    } as BinaryNode);
    const { data, errors } = readJson(getBinaryNodeChild(answer, 'result')?.content) ?? {};
    if (errors?.length) {
      const code = whole(errors[0]?.extensions?.error_code);
      const statusCode = code >= 400 && code < 600 ? code : 500;
      throw new Boom(errors[0]?.message || 'It refused the question', { statusCode, data: errors[0] });
    }
    return data?.[field];
  }

  /** False when the payload says nothing. */
  private hear(part: Part, payload: any, isNotice: boolean): boolean {
    const { known } = this;
    if (part === 'restriction') {
      const heard = readRestriction(payload);
      if (heard && known.restriction.hear(heard, isNotice)) this.announce(part);
      return !!heard;
    }

    const sentAt = whole(payload?.server_sent_timestamp) ?? known.newChatsSentAt;
    // Written before what is known.
    if (sentAt < known.newChatsSentAt) return true;
    known.newChatsSentAt = sentAt;

    const heard = readNewChats(payload);
    // Without a total, it says that there is no limit in force, and not how many are left.
    const isLifted = !heard && NEW_CHATS_STATUS.get(payload?.capping_status) === 'available';
    if (heard ? known.newChats.hear(heard, isNotice) : isLifted && known.newChats.drop(SAID_NOTHING)) {
      this.announce(part);
    }
    return !!heard || isLifted;
  }

  /** What it has just said is told as it is, although the connection is not complete yet. */
  private announce(changed: Part) {
    this.deps.announce({ changed, ...this.view(false) });
  }

  private readNotice(node: BinaryNode) {
    const update = getBinaryNodeChild(node, 'update');
    const notice = NOTICES.get(update?.attrs.op_name);
    if (!notice) return;

    // Kept while the instance was away: something later may be known by now. The new chats carry their own date.
    if (notice.part === 'restriction') {
      const sentAt = whole(node.attrs.t) ?? this.known.restrictionSentAt;
      if (node.attrs.offline && sentAt < this.known.restrictionSentAt) return;
      this.known.restrictionSentAt = sentAt;
    }
    this.hear(notice.part, readJson(update.content)?.data?.[notice.field], true);
  }

  private readRefusal(code?: string) {
    const { restriction, newChats } = this.known;
    if (code === MAYBE_RESTRICTED) {
      restriction.suspect('WhatsApp refused a message with a code that it also gives to restricted accounts');
    }
    if (code !== NEW_CHATS_REACHED) return;
    const { limit, renewsAt } = this.view().newChats;
    const said: NewChats = { status: 'reached', limit, used: limit, left: 0, renewsAt };
    if (newChats.hear({ said, until: untilOf(renewsAt ? new Date(renewsAt) : null) }, true)) this.announce('newChats');
  }

  /** WhatsApp sends only the ones that changed since the last time: one that does not come is not one turned off. */
  private readSettings(node: BinaryNode) {
    const { known } = this;
    for (const { attrs } of getBinaryNodeChildren(getBinaryNodeChild(node, 'props'), 'prop')) {
      const name = attrs.config_code ?? attrs.name;
      const value = attrs.config_value ?? attrs.value;
      if (LIMIT_SETTINGS.includes(name)) known.hasLimit = Number(value) > 0;
      if (SWITCH_SETTINGS.includes(name)) known.isSwitchedOff = ['1', 'true'].includes(value?.toLowerCase());
    }
    if (known.isCounted !== false) return;
    const reason = 'WhatsApp said that it is not counting the new chats of this account, and nothing else since';
    if (known.newChats.drop(reason)) this.announce('newChats');
  }
}
