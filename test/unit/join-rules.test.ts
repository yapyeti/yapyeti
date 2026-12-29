import { Boom } from '@hapi/boom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@api/server.module', () => ({}));

/** How long the waits of the rules last here, against the real ones. */
const clock = vi.hoisted(() => ({ speed: 1 }));
vi.mock('timers/promises', async (original) => {
  const real = await original<typeof import('timers/promises')>();
  return { ...real, setTimeout: (ms: number, ...rest: any[]) => real.setTimeout(ms / clock.speed, ...rest) };
});

import { GroupJoinRulesDto } from '@api/dto/group.dto';
import {
  JoinRequestNotice,
  JoinRequestService,
  turnedAway,
} from '@api/integrations/channel/whatsapp/features/join-request.service';
import { JoinRuleService } from '@api/integrations/channel/whatsapp/features/join-rule.service';
import { validate } from '@utils/schemaValidator';
import { groupJoinRulesSchema } from '@validate/validate.schema';

const group = '120363000000000002@g.us';
const otherGroup = '120363000000000009@g.us';
const ana = { lid: '100000000000002@lid', pn: '15550100001@s.whatsapp.net' };
const leo = { lid: '100000000000003@lid', pn: '15550100002@s.whatsapp.net' };

type Attrs = Record<string, string>;
const node = (tag: string, attrs: Attrs = {}, content?: any[]) => ({ tag, attrs, content });

/** The tables that the rules use, with their unique key. It stays when the server starts again. */
function database() {
  const rules = new Map<string, any>();
  const decisions: any[] = [];
  const instance = { sendStop: null as string | null };
  const matches = (row: any, { person, decision, createdAt, ...rest }: any) =>
    Object.entries(rest).every(([key, value]) => row[key] === value) &&
    (!person || person.in.includes(row.person)) &&
    (!decision || row.decision !== decision.not) &&
    (!createdAt || row.createdAt >= createdAt.gte);
  const find = async ({ where }: any) => decisions.filter((row) => matches(row, where));
  const isThere = ({ instanceId, groupJid, person }: any) =>
    decisions.some((row) => matches(row, { instanceId, groupJid, person: { in: [person] } }));
  const add = (data: any) => void decisions.push({ createdAt: new Date(), ...data });

  const prisma = {
    joinRule: {
      findUnique: async ({ where }: any) => rules.get(where.instanceId) ?? null,
      upsert: async ({ where: { instanceId }, create, update }: any) =>
        void rules.set(instanceId, rules.has(instanceId) ? { ...rules.get(instanceId), ...update } : create),
      updateMany: async ({ where, data }: any) => void Object.assign(rules.get(where.instanceId) ?? {}, data),
    },
    joinDecision: {
      findMany: find,
      findFirst: async (query: any) => (await find(query))[0] ?? null,
      count: async (query: any) => (await find(query)).length,
      create: vi.fn(async ({ data }: any) => {
        if (isThere(data)) throw Object.assign(new Error('Unique constraint'), { code: 'P2002' });
        add(data);
      }),
      createMany: async ({ data }: any) => void data.filter((row: any) => !isThere(row)).forEach(add),
      update: async ({ where: { instanceId_groupJid_person: key }, data }: any) =>
        void Object.assign(
          decisions.find((row) => matches(row, { ...key, person: { in: [key.person] } })),
          data,
        ),
    },
    instance: { findUnique: async () => instance },
  };
  return { prisma, rules, decisions, instance };
}

const answered = (...people: Attrs[]) =>
  node('iq', {}, [
    node('membership_requests_action', {}, [
      node(
        'approve',
        {},
        people.map((attrs) => node('participant', attrs)),
      ),
    ]),
  ]);
const isIn = ({ lid, pn }: typeof ana) => answered({ jid: lid, phone_number: pn });

beforeEach(() => void (clock.speed = 1));

/** `listed`: the requests that WhatsApp gives. `answer`: what it answers to each order. */
function server(db = database(), instanceId = 'i') {
  const said: JoinRequestNotice[] = [];
  const failures: string[] = [];
  const world = {
    listed: [] as Attrs[],
    answer: async (order: any): Promise<any> =>
      answered(...order.content[0].content[0].content.map((p: any) => p.attrs)),
    isOpen: true,
    hasCaughtUp: true,
    ignoresGroups: false,
  };
  const list = vi.fn(async (_group: string) => world.listed);
  const query = vi.fn((order: any) => world.answer(order));
  const attempt = async (step: string, run: () => any) => {
    try {
      return await run();
    } catch (error) {
      failures.push(`${step}: ${error?.message}`);
    }
  };
  const known: { lid: string; pn: string }[] = [];
  const requests = new JoinRequestService({
    client: () => ({ query, groupRequestParticipantsList: list }),
    groupAtHand: async () => undefined,
    knownLidOf: async (phone: string) => known.find(({ pn }) => pn === phone)?.lid ?? null,
    phoneOfLid: async (lid: string) => known.find((pair) => pair.lid === lid)?.pn ?? null,
    rememberAddresses: async (pairs: typeof known) => void known.push(...pairs),
    turnedAway: (groupJid: string | null, people: any[]) =>
      attempt('Turned away', () => rules.keepOut(groupJid, people)),
  } as any);
  const rules: JoinRuleService = new JoinRuleService({
    prisma: db.prisma as any,
    instanceId: () => instanceId,
    isOpen: () => world.isOpen,
    hasCaughtUp: async () => world.hasCaughtUp,
    ignoresGroups: async () => world.ignoresGroups,
    requests,
    announce: (notice) => said.push(notice),
    attempt,
  });
  return { db, world, said, failures, list, query, requests, rules, known };
}

const notice = (person: { lid: string; pn: string | null }, change: Partial<JoinRequestNotice> = {}) => ({
  id: group,
  action: 'created' as const,
  participant: person.lid,
  participantPn: person.pn,
  name: null,
  method: 'invite_link',
  author: person.lid,
  authorPn: person.pn,
  communityJid: null,
  timestamp: 1700000000,
  notificationId: 'N1',
  reason: null,
  ...change,
});
const request = ({ lid, pn }: typeof ana, change: Attrs = {}): Attrs => ({
  jid: lid,
  phone_number: pn,
  request_method: 'invite_link',
  ...change,
});

const RULES: GroupJoinRulesDto = {
  enabled: true,
  perDay: 10,
  secondsBetween: 0,
  rules: [{ groupJid: group, phonePrefixes: ['1555'] }],
};
/** With both asking, and rules that both meet. */
async function ready(rules: GroupJoinRulesDto = {}, db = database()) {
  const all = server(db);
  all.world.listed = [request(ana), request(leo)];
  await all.rules.save({ ...RULES, ...rules });
  return all;
}
const decided = (said: JoinRequestNotice[], times = 1) => vi.waitFor(() => expect(said).toHaveLength(times));
/** Long enough for what must not happen. */
const quiet = () => new Promise((resolve) => setTimeout(resolve, 60));

describe('accepting with rules', () => {
  it('does nothing until somebody turns the rules on, nor in a group without them', async () => {
    const { rules, list, query, said } = server();
    rules.consider(notice(ana));
    await quiet();
    expect(await rules.read()).toEqual({
      enabled: false,
      perDay: null,
      secondsBetween: 60,
      rules: [],
      stopped: null,
      lastDay: [],
    });

    await rules.save({ ...RULES, rules: [{ groupJid: otherGroup, phonePrefixes: ['1'] }] });
    rules.consider(notice(ana));
    await quiet();
    expect([list.mock.calls, query.mock.calls, said]).toEqual([[], [], []]);
  });

  it('admits who meets them, with one order, and says who', async () => {
    const { rules, list, query, said } = await ready({ rules: [{ groupJid: group, phones: ['15550100001'] }] });
    rules.consider(notice(ana));
    await decided(said);

    expect(said).toEqual([{ ...notice(ana), action: 'approved' }]);
    expect(list).toHaveBeenCalledTimes(1);
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0][0]).toMatchObject({
      attrs: { to: group },
      content: [{ content: [{ tag: 'approve', content: [{ attrs: { jid: ana.lid, phone_number: ana.pn } }] }] }],
    });
    await vi.waitFor(async () =>
      expect((await rules.read()).lastDay).toMatchObject([{ groupJid: group, person: ana.pn, decision: 'approved' }]),
    );
  });

  it.each<[string, any, string, boolean]>([
    ['its phone', { phones: ['34600000001'] }, '34600000001', true],
    ['another phone', { phones: ['34600000001'] }, '34600000002', false],
    ['its country', { phonePrefixes: ['57', '34'] }, '34600000001', true],
    ['another country', { phonePrefixes: ['57'] }, '34600000001', false],
    ['the prefix in the middle', { phonePrefixes: ['57'] }, '34570000001', false],
    ['only one of the two', { phones: ['34600000001'], phonePrefixes: ['57'] }, '34600000001', false],
    ['both', { phones: ['34600000001'], phonePrefixes: ['34'] }, '34600000001', true],
    ['the optional digit of Mexico', { phones: ['525555550001'] }, '5215555550001', true],
    ['the optional digit of a Brazilian mobile', { phones: ['5511987650001'] }, '551187650001', true],
    ['the phone of somebody else in Brazil', { phones: ['5511930000001'] }, '551130000001', false],
  ])('compares %s', async (_name, conditions, number, isAccepted) => {
    const person = { lid: ana.lid, pn: `${number}@s.whatsapp.net` };
    const { rules, said, query, world } = await ready({ rules: [{ groupJid: group, ...conditions }] });
    world.listed = [request(person)];
    rules.consider(notice(person));
    await decided(said);
    expect(said[0].action).toBe(isAccepted ? 'approved' : 'needs_review');
    expect(query).toHaveBeenCalledTimes(isAccepted ? 1 : 0);
  });

  it('is enough to meet one of several rules of the group', async () => {
    const { rules, said } = await ready({
      rules: [
        { groupJid: group, phonePrefixes: ['57'] },
        { groupJid: group, phones: ['15550100001'] },
      ],
    });
    rules.consider(notice(ana));
    await decided(said);
    expect(said[0].action).toBe('approved');
  });
});

describe('in doubt, it tells and does not accept', () => {
  type World = Awaited<ReturnType<typeof ready>>;
  /** Whom WhatsApp says that somebody rejected. */
  const ended = (by: Attrs) =>
    turnedAway(
      node('notification', { from: group, ...by }, [
        node('revoked_membership_requests', {}, [node('participant', { jid: ana.lid })]),
      ]),
    );
  const listed =
    (...requests: Attrs[]) =>
    (all: World) =>
      void (all.world.listed = requests);

  it.each<[string, (all: World) => unknown, Partial<JoinRequestNotice>, RegExp]>([
    [
      'the phone is not known',
      listed({ jid: ana.lid, request_method: 'invite_link' }),
      { participantPn: null },
      /phone/,
    ],
    // What is stored here can be of whoever had the number before.
    [
      'only this server knows the phone',
      (all) => (all.known.push(ana), listed({ jid: ana.lid, request_method: 'invite_link' })(all)),
      {},
      /not say the phone/,
    ],
    [
      'WhatsApp lists another phone',
      listed(request(ana, { phone_number: '34600000001@s.whatsapp.net' })),
      {},
      /no rule/,
    ],
    ['the phone is of another person now', listed(request({ lid: leo.lid, pn: ana.pn })), {}, /not in the list/],
    ['a member proposed them', () => 0, { method: 'non_admin_add' }, /proposed/],
    [
      'only the list says that a member proposed them',
      listed(request(ana, { request_method: 'non_admin_add' })),
      {},
      /proposed/,
    ],
    ['the list does not say how they came', listed({ jid: ana.lid, phone_number: ana.pn }), {}, /how this person came/],
    ['they come in a way that is not known', () => 0, { method: 'something_new' }, /proposed/],
    ['they no longer ask', listed(request(leo)), {}, /not in the list/],
    ['the sends are suspended', ({ db }) => (db.instance.sendStop = 'RATE'), {}, /suspended/],
    ['the account is disconnected', ({ world }) => (world.isOpen = false), {}, /not connected/],
    [
      'the list cannot be read',
      ({ list }) => list.mockRejectedValue(new Boom('forbidden', { data: 403 })),
      {},
      /forbidden/,
    ],
  ])('when %s', async (_name, prepare, change, reason) => {
    const all = await ready();
    prepare(all);
    all.rules.consider(notice(ana, change));
    await decided(all.said);

    expect(all.said).toEqual([
      { ...notice(ana, change), action: 'needs_review', reason: expect.stringMatching(reason) },
    ]);
    expect(all.query).not.toHaveBeenCalled();
    expect((await all.rules.read()).stopped).toBeNull();
  });

  it('when the database fails, and the log says why', async () => {
    const { rules, db, said, query, failures } = await ready();
    db.prisma.joinDecision.create.mockRejectedValue(new Error('disk full'));
    rules.consider(notice(ana));
    await decided(said);
    expect(said[0]).toMatchObject({ action: 'needs_review', reason: expect.stringContaining('log') });
    expect(query).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(failures).toEqual(['Rules to join: disk full']));
  });

  it.each<[string, (all: World) => Promise<unknown>]>([
    ['the rules', async ({ rules, said }) => (rules.consider(notice(ana)), await decided(said), said.pop())],
    ['an administrator', async ({ rules }) => rules.keepOut(group, ended({ participant: leo.lid }))],
    ['nobody knows who', async ({ rules }) => rules.keepOut(group, ended({}))],
    ['whoever took them out of several groups', async ({ rules }) => rules.keepOut(null, ended({}))],
    ['whoever uses the API', async ({ requests }) => requests.answer(group, 'reject', [ana.lid])],
    ['taking them out of the group', async ({ rules }) => rules.keepOut(group, [{ lid: ana.lid, phone: null }])],
  ])('when they were already answered by %s', async (_name, before) => {
    const all = await ready();
    await before(all);
    await quiet();
    all.query.mockClear();
    all.rules.consider(notice(ana));
    all.rules.consider(notice(leo));
    await decided(all.said, 2);

    // Only them: the next one gets in.
    expect(all.said).toMatchObject([
      {
        participant: ana.lid,
        action: 'needs_review',
        reason: expect.stringMatching(/already asked .* turned them away/),
      },
      { participant: leo.lid, action: 'approved' },
    ]);
    expect(all.query).toHaveBeenCalledTimes(1);
  });

  it('knows whoever was turned away by the other address, or with the phone written in the other way', async () => {
    const mexican = { lid: ana.lid, pn: '5215555550001@s.whatsapp.net' };
    const { rules, world, said, requests } = await ready({ rules: [{ groupJid: group, phonePrefixes: ['52'] }] });
    await requests.answer(group, 'reject', ['525555550001']);
    world.listed = [request(mexican)];
    rules.consider(notice(mexican));
    await decided(said);
    expect(said[0].reason).toMatch(/turned them away/);

    // Taken out by the LID, they come back with another one and the same phone, which was known.
    const [before, after] = [leo.lid, '100000000000009@lid'].map((lid) => ({
      lid,
      pn: '5215555550002@s.whatsapp.net',
    }));
    world.listed = [request(before)];
    await requests.list(group);
    await rules.keepOut(group, [{ lid: before.lid, phone: null }]);
    world.listed = [request(after)];
    rules.consider(notice(after));
    await decided(said, 2);
    expect(said[1].reason).toMatch(/turned them away/);
  });

  it('keeps out whoever was rejected although WhatsApp did not answer', async () => {
    const { rules, world, said, requests } = await ready();
    const accepts = world.answer;
    world.answer = () => Promise.reject(new Boom('Timed Out', { statusCode: 408 }));
    await expect(requests.answer(group, 'reject', [ana.lid])).rejects.toBeDefined();
    world.answer = accepts;
    rules.consider(notice(ana));
    await decided(said);
    expect(said[0].reason).toMatch(/turned them away/);
  });

  it('waits for what came during a disconnection, which can say that they were turned away', async () => {
    clock.speed = 20;
    const { rules, world, said, list, query } = await ready();
    world.hasCaughtUp = false;
    rules.consider(notice(ana));
    await quiet();
    expect(list).not.toHaveBeenCalled();

    await rules.keepOut(group, ended({ participant: leo.lid }));
    world.hasCaughtUp = true;
    await decided(said);
    expect(said[0].reason).toMatch(/turned them away/);
    expect(query).not.toHaveBeenCalled();
  });

  it('leaves them for a person if WhatsApp does not finish sending it', async () => {
    clock.speed = 1000;
    const { rules, world, said, list } = await ready();
    world.hasCaughtUp = false;
    rules.consider(notice(ana));
    await decided(said);
    expect(said[0]).toMatchObject({ action: 'needs_review', reason: expect.stringContaining('not finished sending') });
    expect(list).not.toHaveBeenCalled();
  });

  it.each<[string, (all: World) => unknown, RegExp | null]>([
    ['they are turned away', ({ rules }) => rules.keepOut(group, ended({})), /turned them away/],
    ['the connection drops', ({ world }) => (world.isOpen = false), /not connected/],
    [
      'their rule changes',
      ({ rules }) => rules.save({ rules: [{ groupJid: group, phones: ['15550100002'] }] }),
      /no rule/,
    ],
    ['the rules are turned off', ({ rules }) => rules.save({ enabled: false }), null],
    ['the groups are ignored', ({ world }) => (world.ignoresGroups = true), null],
    ['the instance stops', ({ rules }) => rules.halt(), null],
  ])('does not send the order if, while WhatsApp gives the list, %s', async (_name, change, reason) => {
    const all = await ready();
    all.list.mockImplementation(async () => {
      await change(all);
      return all.world.listed;
    });
    all.rules.consider(notice(ana));
    await vi.waitFor(() => expect(all.list).toHaveBeenCalledTimes(1));
    await quiet();
    expect(all.query).not.toHaveBeenCalled();
    expect(all.said.map((one) => one.reason)).toEqual(reason ? [expect.stringMatching(reason)] : []);
  });

  it('stops if it cannot store whom an administrator turned away', async () => {
    const { db, rules, said, query } = await ready();
    db.prisma.joinDecision.createMany = async () => Promise.reject(new Error('disk full'));
    await expect(rules.keepOut(group, ended({}))).rejects.toThrow('disk full');
    rules.consider(notice(ana));
    await decided(said);
    expect(said[0].reason).toMatch(/^The rules are stopped\. An administrator turned somebody away/);
    expect(query).not.toHaveBeenCalled();
    expect((await server(db).rules.read()).stopped).toMatch(/turned somebody away/);
  });

  it('does not add to the order the address of whoever had that phone before', async () => {
    const { rules, world, said, query, known } = await ready();
    known.push({ lid: leo.lid, pn: ana.pn });
    world.listed = [{ jid: ana.pn, request_method: 'invite_link' }];
    rules.consider(notice({ lid: ana.pn, pn: ana.pn }));
    await decided(said);
    expect(said[0].action).toBe('approved');
    expect(query.mock.calls[0][0].content[0].content[0].content[0].attrs).toEqual({ jid: ana.pn });
  });

  it('knows by their phone whoever was turned away when only their LID was known', async () => {
    const { rules, world, said, known } = await ready();
    await rules.keepOut(group, [{ lid: ana.lid, phone: null }]);
    known.push(ana);
    world.listed = [{ jid: ana.pn, request_method: 'invite_link' }];
    rules.consider(notice({ lid: ana.pn, pn: ana.pn }));
    await decided(said);
    expect(said[0].reason).toMatch(/turned them away/);
  });

  it('can ask again if they withdrew it themselves', async () => {
    const { rules, said } = await ready();
    await rules.keepOut(group, ended({ participant: ana.lid }));
    rules.consider(notice(ana, { action: 'revoked' }));
    rules.consider(notice(ana));
    await decided(said);
    expect(said[0].action).toBe('approved');
  });
});

describe('the pace of the rules', () => {
  let db: ReturnType<typeof database>;
  beforeEach(() => void (db = database()));

  it('stops at the limit of the day, also after a restart', async () => {
    const before = await ready({ perDay: 1 }, db);
    before.rules.consider(notice(ana));
    await decided(before.said);

    const { world, rules, said, list, query } = server(db);
    world.listed = [request(leo)];
    rules.consider(notice(leo));
    await decided(said);
    expect(said[0]).toMatchObject({ action: 'needs_review', reason: expect.stringContaining('limit') });
    expect(list).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
  });

  it('counts whoever WhatsApp refused, and not whoever an administrator turned away nor those of another day', async () => {
    const { rules, world, said } = await ready({ perDay: 1 }, db);
    await rules.keepOut(group, [{ lid: '100000000000008@lid', phone: '15550100008@s.whatsapp.net' }]);
    const old = new Date(Date.now() - 25 * 60 * 60 * 1000);
    db.decisions.push({
      instanceId: 'i',
      groupJid: group,
      person: '1@s.whatsapp.net',
      decision: 'approved',
      createdAt: old,
    });

    world.answer = async () => answered({ jid: ana.lid, error: '408' });
    rules.consider(notice(ana));
    rules.consider(notice(leo));
    await decided(said, 2);
    expect(said.map(({ action, reason }) => [action, reason])).toEqual([
      ['needs_review', expect.stringContaining('does not let this person join')],
      ['needs_review', expect.stringContaining('limit')],
    ]);
    expect((await rules.read()).lastDay).toMatchObject([{ person: ana.pn, decision: 'refused' }]);
  });

  it('leaves the time asked for between one person and the next', async () => {
    const { rules, query, said } = await ready({ secondsBetween: 0.25 });
    const times: number[] = [];
    query.mockImplementation(async (order: any) => {
      times.push(Date.now());
      return isIn(order.content[0].content[0].content[0].attrs.jid === ana.lid ? ana : leo);
    });
    rules.consider(notice(ana));
    rules.consider(notice(leo));
    await decided(said, 2);
    expect(said.map(({ action }) => action)).toEqual(['approved', 'approved']);
    expect(times[1] - times[0]).toBeGreaterThanOrEqual(245);
  });

  it.each<[string, (all: Awaited<ReturnType<typeof ready>>) => unknown]>([
    ['they withdraw it', ({ rules }) => rules.consider(notice(leo, { action: 'revoked' }))],
    ['the rules are turned off', ({ rules }) => rules.save({ enabled: false })],
    ['the instance stops', ({ rules }) => rules.halt()],
  ])('forgets whoever was waiting when %s', async (_name, change) => {
    const all = await ready({ secondsBetween: 0.2 });
    all.rules.consider(notice(ana));
    all.rules.consider(notice(leo));
    await decided(all.said);
    await change(all);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(all.said).toHaveLength(1);
    expect(all.list).toHaveBeenCalledTimes(1);
  });

  it('does not mix the people of one instance with those of another', async () => {
    const [mine, other] = [await ready({ perDay: 1 }, db), server(db, 'other')];
    other.world.listed = [request(leo)];
    await other.rules.save({ ...RULES, perDay: 1 });
    await other.rules.keepOut(group, [{ lid: ana.lid, phone: ana.pn }]);
    other.rules.consider(notice(leo));
    await decided(other.said);
    expect(other.said[0].action).toBe('approved');

    mine.rules.consider(notice(ana));
    await decided(mine.said);
    expect(mine.said[0].action).toBe('approved');
    await vi.waitFor(async () =>
      expect((await mine.rules.read()).lastDay).toMatchObject([{ person: ana.pn, decision: 'approved' }]),
    );
  });

  it('tells who was being admitted when the server stops, and goes on when it starts', async () => {
    const { rules, world, said } = await ready({}, db);
    let fail: (error: Error) => void;
    world.answer = () => new Promise((_, reject) => (fail = reject));
    rules.consider(notice(ana));
    await vi.waitFor(() => expect(fail).toBeDefined());
    const ended = rules.end();
    // From here it has halted them, and the connection ends with the order without an answer.
    await quiet();
    fail(new Boom('Connection Closed', { statusCode: 428 }));
    await ended;
    expect(said).toMatchObject([{ participant: ana.lid, action: 'needs_review' }]);
    expect((await server(db).rules.read()).stopped).toBeNull();
  });

  it('goes on after the instance stops and connects again', async () => {
    const { rules, said } = await ready();
    rules.halt();
    rules.consider(notice(ana));
    await decided(said);
    expect(said[0].action).toBe('approved');
  });
});

describe('when WhatsApp does not want', () => {
  const refused = new Boom('forbidden', { data: 403 });
  const late = new Boom('Timed Out', { statusCode: 408 });

  it.each<[string, () => Promise<any>, RegExp]>([
    ['refuses the order', () => Promise.reject(refused), /forbidden\. Only the administrators/],
    ['does not answer', () => Promise.reject(late), /Timed Out\. It may have been done/],
    ['does not say what happened', async () => answered(), /did not say what happened/],
    ['says that the group is full', async () => answered({ jid: ana.lid, error: '500' }), /The group is full/],
    ['asks to go slower', async () => answered({ jid: ana.lid, error: '429' }), /code 429/],
  ])('stops if it %s, until somebody turns the rules on again', async (_name, answer, reason) => {
    const { db, rules, world, said, query } = await ready();
    const accepts = world.answer;
    world.answer = answer;
    rules.consider(notice(ana));
    rules.consider(notice(leo));
    await decided(said, 2);
    expect(said).toMatchObject([
      { participant: ana.lid, action: 'needs_review', reason: expect.stringMatching(reason) },
      { participant: leo.lid, action: 'needs_review', reason: expect.stringMatching(/^The rules are stopped/) },
    ]);
    expect(query).toHaveBeenCalledTimes(1);
    expect((await rules.read()).stopped).toMatch(reason);

    // Neither a restart nor a program that renews its list of phones starts them.
    const next = server(db);
    next.world.listed = [request(leo)];
    await next.rules.save({ rules: RULES.rules });
    next.rules.consider(notice(leo));
    await decided(next.said);
    expect(next.said[0].reason).toMatch(/^The rules are stopped/);

    next.world.answer = accepts;
    await next.rules.save({ enabled: true });
    next.rules.consider(notice(leo));
    await decided(next.said, 2);
    expect(next.said[1].action).toBe('approved');
  });

  it.each(['read', 'end'] as const)('stops also when it cannot be stored, and stores it later: %s', async (at) => {
    const { db, rules, world, said, query } = await ready();
    const stores = db.prisma.joinRule.updateMany;
    db.prisma.joinRule.updateMany = async () => Promise.reject(new Error('disk full'));
    world.answer = () => Promise.reject(refused);
    rules.consider(notice(ana));
    rules.consider(notice(leo));
    await decided(said, 2);
    expect(said[1].reason).toMatch(/^The rules are stopped\. forbidden/);
    expect(query).toHaveBeenCalledTimes(1);
    expect((await server(db).rules.read()).stopped).toBeNull();

    db.prisma.joinRule.updateMany = stores;
    await rules[at]();
    expect((await server(db).rules.read()).stopped).toMatch(/^forbidden/);
  });

  it('stops also if it asks to go slower when the list is read', async () => {
    const { rules, list, said } = await ready();
    list.mockRejectedValue(new Boom('rate-overlimit', { data: 429 }));
    rules.consider(notice(ana));
    await decided(said);
    expect((await rules.read()).stopped).toContain('rate-overlimit');
  });
});

describe('writing the rules', () => {
  it('keeps what is not sent', async () => {
    const { rules } = await ready();
    expect(await rules.save({ enabled: false })).toMatchObject({ ...RULES, enabled: false });
    expect(await rules.save({ perDay: 3 })).toMatchObject({ ...RULES, enabled: false, perDay: 3 });
  });

  it('keeps what another request, or a refusal of WhatsApp, changes at the same time', async () => {
    const { db, rules } = await ready();
    await Promise.all([rules.save({ enabled: false }), rules.save({ perDay: 3 })]);
    expect(await rules.read()).toMatchObject({ enabled: false, perDay: 3 });

    const read = db.prisma.joinRule.findUnique;
    db.prisma.joinRule.findUnique = async (query: any) => {
      const row = { ...(await read(query)) };
      db.rules.get('i').stopped = 'forbidden';
      return row;
    };
    expect(await rules.save({ perDay: 4 })).toMatchObject({ perDay: 4, stopped: 'forbidden' });
  });

  it('has a limit of phones in all the rules together', async () => {
    const phones = Array.from({ length: 5000 }, (_, index) => `1555${String(index).padStart(7, '0')}`);
    const rule = { groupJid: group, phones };
    const { rules } = server();
    await rules.save({ rules: [rule, rule] });
    await expect(
      rules.save({ rules: [rule, rule, { groupJid: group, phones: ['34600000001'] }] }),
    ).rejects.toMatchObject({
      message: [expect.stringContaining('10000')],
    });
  });

  it.each<[string, GroupJoinRulesDto, RegExp]>([
    ['a limit for the day', { enabled: true, rules: RULES.rules }, /perDay/],
    ['any rule', { enabled: true, perDay: 5 }, /rules/],
  ])('does not turn them on without %s', async (_name, sent, message) => {
    await expect(server().rules.save(sent)).rejects.toMatchObject({
      status: 400,
      message: [expect.stringMatching(message)],
    });
  });

  it('does not turn them on in an instance that ignores the groups', async () => {
    const { rules, world } = server();
    world.ignoresGroups = true;
    await expect(rules.save(RULES)).rejects.toMatchObject({ message: [expect.stringContaining('groupsIgnore')] });
  });

  it('takes no rule that would accept everybody, nor a name written wrong', () => {
    const isTaken = (body: object) => validate(body, groupJoinRulesSchema).valid;
    const withRule = (rule: object) => isTaken({ rules: [{ groupJid: group, ...rule }] });
    expect(isTaken({ ...RULES, secondsBetween: 60 })).toBe(true);
    expect(withRule({ phones: ['15550100001'], phonePrefixes: ['1'] })).toBe(true);

    for (const rule of [
      {},
      { phones: [] },
      { phonePrefixes: [] },
      { phonePrefixes: [''] },
      { phones: ['+15550100001'] },
    ]) {
      expect(withRule(rule), JSON.stringify(rule)).toBe(false);
    }
    expect(withRule({ phones: ['15550100001'], phonePrefix: ['34'] })).toBe(false);
    for (const body of [{}, { perday: 5 }, { perDay: 0 }, { perDay: 101 }, { secondsBetween: 1 }, { enabled: 'yes' }]) {
      expect(isTaken(body), JSON.stringify(body)).toBe(false);
    }
  });
});
