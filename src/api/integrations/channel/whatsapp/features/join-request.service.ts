import { answeredInTime } from '@utils/answeredInTime';
import { createJid, mayBeTwoPeople, otherWriting } from '@utils/createJid';
import { WhatsAppFailure } from '@utils/whatsappError';
import {
  BinaryNode,
  getBinaryNodeChild,
  getBinaryNodeChildren,
  isJidGroup,
  isLidUser,
  isPnUser,
  jidNormalizedUser,
} from 'baileys';

import { ANSWER_TIMEOUT_MS, WhatsAppFeature } from './whatsapp.feature';

const CREATED = 'created_membership_requests';
const REVOKED = 'revoked_membership_requests';

/** A person has two addresses in WhatsApp, and it does not always say both. */
export type Person = { lid: string | null; phone: string | null };

/** `jid`: the address they were asked with, or the one of WhatsApp. `status`: 200 or the code, once it says it. */
type Outcome = Person & { jid: string; status?: string };

export type JoinRequestNotice = {
  /** The group. Webhooks keep the order of each chat by this field. */
  id: string;
  /**
   * `revoked`: the person no longer asks. `rejected`: somebody else turned them down. In the groups with rules, after
   * `created` comes `approved` or `needs_review`: the rules did not let them in, or nobody knows.
   */
  action: 'created' | 'revoked' | 'rejected' | 'approved' | 'needs_review';
  participant: string;
  participantPn: string | null;
  /** The name they chose, when they are who sent the notification. */
  name: string | null;
  /** `invite_link`, `linked_group_join` or `non_admin_add`, as WhatsApp writes it. null: it did not say. */
  method: string | null;
  author: string | null;
  authorPn: string | null;
  communityJid: string | null;
  timestamp: number | null;
  notificationId: string | null;
  /** Why the rules leave this person to you. */
  reason: string | null;
};

export type JoinRequestAnswer = {
  /** The address it was asked with. */
  jid: string;
  lid: string | null;
  phoneNumber: string | null;
  /** 200, the code of the refusal, or `unknown`. */
  status: string;
  /** The person is in, or their request is rejected. null: WhatsApp did not say it. */
  done: boolean | null;
  reason: string | null;
};

const ALREADY_IN = 'This person is already in the group';
const NO_REQUEST = 'The request no longer exists: the person withdrew it, or it was answered before';

/** What WhatsApp Web tells with each code. The others only have the code. */
const REASONS: Record<string, string> = {
  400: 'This person is no longer on WhatsApp',
  404: NO_REQUEST,
  408: 'WhatsApp does not let this person join for now',
  409: ALREADY_IN,
  412: 'The community is full',
  500: 'The group is full',
};

const NOT_SAID = 'WhatsApp did not say what happened with this person: read the requests again before repeating it';

const ONLY_ADMINS = 'Only the administrators answer the requests: check that this account is still one of them';

/** What WhatsApp Web tells when the whole order is refused, and the same number means something else than above. */
const ADVICE: Record<number, string> = {
  400: 'The requests may no longer exist: read them again, with joinRequests',
  401: ONLY_ADMINS,
  403: ONLY_ADMINS,
  404: 'The group may have been deleted',
  412: 'The community is full',
  423: 'WhatsApp has suspended the group',
  429: 'WhatsApp asks to go slower: wait before trying again',
};

const address = (jid?: string) => (jid ? jidNormalizedUser(jid) : '') || null;

/** From the address that WhatsApp uses for somebody and, when it says it apart, their phone. */
export function personOf(jid?: string, phone?: string): Person {
  const main = address(jid);
  return { lid: isLidUser(main) ? main : null, phone: address(phone) ?? (isPnUser(main) ? main : null) };
}

export const isSame = (one: Person, other: Person) =>
  (!!one.lid && one.lid === other.lid) || (!!one.phone && one.phone === other.phone);

/** Not the opposite of `isSame`: with only the LID of one and the phone of the other, nobody knows. */
const isAnother = (one: Person, other: Person) =>
  !isSame(one, other) && ((!!one.lid && !!other.lid) || (!!one.phone && !!other.phone));

const requestsOf = (notification: BinaryNode) =>
  getBinaryNodeChild(notification, CREATED) ?? getBinaryNodeChild(notification, REVOKED);

export const isAboutJoinRequests = (notification: BinaryNode) =>
  !!isJidGroup(notification.attrs.from) && !!requestsOf(notification);

/** Whom this notification takes out of the group, or rejects. Whoever leaves or withdraws on their own does not count. */
export function turnedAway(notification: BinaryNode): Person[] {
  if (!isJidGroup(notification.attrs.from)) return [];
  const by = personOf(notification.attrs.participant, notification.attrs.participant_pn);
  return ['remove', REVOKED]
    .flatMap((tag) => getBinaryNodeChildren(getBinaryNodeChild(notification, tag), 'participant'))
    .map(({ attrs: { jid, lid, phone_number } }) => personOf(lid ?? jid, lid ? jid : phone_number))
    .filter((person) => !isSame(person, by));
}

/** What WhatsApp says of somebody in its answer goes before what was stored of them. */
const completed = (person: Outcome, answer: Outcome): Outcome => ({
  ...person,
  lid: answer.lid ?? person.lid,
  phone: answer.phone ?? person.phone,
  status: answer.status,
});

/** The outcome of each person asked for, in the same order, and then what WhatsApp said of others. */
function outcomes(asked: Outcome[], answered: BinaryNode[]): Outcome[] {
  const left: Outcome[] = answered.map(({ attrs: { jid, phone_number, error } }) => ({
    jid,
    ...personOf(jid, phone_number),
    status: error || '200',
  }));
  const found = asked.map((person) => {
    const index = left.findIndex((answer) => isSame(answer, person));
    return index < 0 ? person : completed(person, left.splice(index, 1)[0]);
  });

  // It can name somebody by an address not known here. When all those left had the same outcome, it is theirs.
  const missing = found.filter(({ status }) => !status);
  const mayBeIn = (people: Outcome[]) => (one: Outcome) => people.some((other) => !isAnother(one, other));
  const isTheirs =
    missing.length === left.length &&
    new Set(left.map(({ status }) => status)).size === 1 &&
    missing.every(mayBeIn(left)) &&
    left.every(mayBeIn(missing));
  if (!isTheirs) return [...found, ...left];

  // With several, which address is whose is not known: only what happened with all of them.
  const answer = left.length === 1 ? left[0] : { ...left[0], lid: null, phone: null };
  return found.map((person) => (person.status ? person : completed(person, answer)));
}

/** Requests to join a group or a community, for which WhatsApp has the same queries and the same notification. */
export class JoinRequestService extends WhatsAppFeature {
  public list(groupJid: string) {
    return this.run('Error fetching join requests', async (client) => {
      const requests = await client.groupRequestParticipantsList(groupJid);
      await this.remember(requests.map(({ jid, phone_number }) => personOf(jid, phone_number)));
      return { requests };
    });
  }

  public answer(groupJid: string, action: 'approve' | 'reject', participants: string[]) {
    return this.order(groupJid, action, () => this.people(participants));
  }

  /** With the addresses of the list and no others: one stored here can be of whoever had that phone before. */
  public admit(groupJid: string, { jid, phone_number }: { [attribute: string]: string }) {
    return this.order(groupJid, 'approve', async () => [{ jid, ...personOf(jid, phone_number) }]);
  }

  /** One order for everybody, sent once: a second one could answer a request made in the meantime. */
  private order(groupJid: string, action: 'approve' | 'reject', whom: () => Promise<Outcome[]>) {
    return this.run(
      'Error updating join requests',
      async (client) => {
        const people = await whom();
        if (action === 'reject') await this.deps.turnedAway(groupJid, people);
        // As WhatsApp Web: a group that still goes by phones gets the phone alone.
        const byPhone = (await this.deps.groupAtHand(groupJid))?.addressingMode === 'pn';
        const order = client.query({
          tag: 'iq',
          attrs: { to: groupJid, type: 'set', xmlns: 'w:g2' },
          content: [
            {
              tag: 'membership_requests_action',
              attrs: {},
              content: [{ tag: action, attrs: {}, content: people.map((one) => asParticipant(one, byPhone)) }],
            },
          ],
        });
        const answer: BinaryNode = await answeredInTime(order, ANSWER_TIMEOUT_MS);
        const done = getBinaryNodeChild(getBinaryNodeChild(answer, 'membership_requests_action'), action);

        const results = outcomes(people, getBinaryNodeChildren(done, 'participant'));
        await this.remember(results);
        const answers = results.map((person) => describe(person, action));
        return { allDone: answers.every((one) => one.done === true), participants: answers };
      },
      adviceFor,
    );
  }

  /** What a notification says of the requests of its group, one notice for each person. */
  public async notices(notification: BinaryNode): Promise<JoinRequestNotice[]> {
    const { from, participant, participant_pn, notify, t, id } = notification.attrs;
    const requests = requestsOf(notification);
    const isNew = requests.tag === CREATED;
    const method = requests.attrs.request_method ?? null;

    const named = getBinaryNodeChildren(requests, isNew ? 'requested_user' : 'participant').map(({ attrs }) => attrs);
    // Whoever uses the link is not named apart: they are who the notification comes from.
    const isTheAuthor = isNew && !named.length && method !== 'non_admin_add' && !!participant;
    const people = isTheAuthor ? [{ jid: participant, phone_number: participant_pn }] : named.filter(({ jid }) => jid);

    await this.remember([
      personOf(participant, participant_pn),
      ...people.map(({ jid, phone_number }) => personOf(jid, phone_number)),
    ]);
    const author = await this.complete(personOf(participant, participant_pn));

    return Promise.all(
      people.map(async ({ jid, phone_number }) => {
        const person = await this.complete(personOf(jid, phone_number));
        return {
          id: from,
          action: isNew ? 'created' : isAnother(author, person) ? 'rejected' : 'revoked',
          participant: address(jid),
          participantPn: person.phone,
          name: (isSame(author, person) && notify) || null,
          method,
          author: address(participant),
          authorPn: author.phone,
          communityJid: requests.attrs.parent_group_jid ?? null,
          timestamp: Number(t) || null,
          notificationId: id ?? null,
          reason: null,
        } as const;
      }),
    );
  }

  /** Each person once, although they were asked for by phone and by LID. */
  private async people(participants: string[]): Promise<Outcome[]> {
    const all = await Promise.all(
      participants.map(createJid).map(async (jid) => ({ jid, ...(await this.recognized(personOf(jid))) })),
    );
    return all.filter((person, index) => !all.slice(0, index).some((other) => isSame(other, person)));
  }

  /** Some countries write a phone in two ways, and `createJid` chooses one. The right one is the one stored here. */
  private async recognized(person: Person): Promise<Person> {
    const known = await this.complete(person);
    const other = known.lid || !known.phone || mayBeTwoPeople(known.phone) ? undefined : otherWriting(known.phone);
    const lid = other && (await this.deps.knownLidOf(other));
    return lid ? { lid, phone: other } : known;
  }

  /** With what is stored here: WhatsApp is not asked. */
  public async complete({ lid, phone }: Person): Promise<Person> {
    return {
      lid: lid ?? (phone && (await this.deps.knownLidOf(phone))),
      phone: phone ?? (lid && (await this.deps.phoneOfLid(lid))),
    };
  }

  /** WhatsApp says here the two addresses of somebody. The order to admit them carries both. */
  private async remember(people: Person[]) {
    const pairs = people.filter(({ lid, phone }) => lid && phone).map(({ lid, phone }) => ({ lid, pn: phone }));
    if (pairs.length) await this.deps.rememberAddresses(pairs);
  }
}

const asParticipant = ({ jid, lid, phone }: Outcome, byPhone: boolean): BinaryNode => ({
  tag: 'participant',
  attrs: lid && !(byPhone && phone) ? { jid: lid, ...(phone && { phone_number: phone }) } : { jid: phone ?? jid },
});

function describe({ jid, lid, phone, status }: Outcome, action: 'approve' | 'reject'): JoinRequestAnswer {
  const about = { jid, lid, phoneNumber: phone, status: status ?? 'unknown' };
  if (!status) return { ...about, done: null, reason: NOT_SAID };
  if (status === '200') return { ...about, done: true, reason: null };
  // Whoever was already in is in: after an answer that did not arrive, the second time says so.
  const done = status === '409' && action === 'approve';
  return { ...about, done, reason: REASONS[status] ?? `WhatsApp refused it with the code ${status}` };
}

const adviceFor = ({ code, outcomeUnknown }: WhatsAppFailure) =>
  outcomeUnknown
    ? 'It may have been done: read the requests again, with joinRequests, before repeating it'
    : ADVICE[code];
