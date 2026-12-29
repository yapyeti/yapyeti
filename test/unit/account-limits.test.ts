import { Boom } from '@hapi/boom';
import { EventEmitter } from 'events';
import { validate } from 'jsonschema';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@api/server.module', () => ({}));

import { AccountLimitsService } from '@api/integrations/channel/whatsapp/features/account-limits.service';
import { EventController } from '@api/integrations/event/event.controller';
import { Events } from '@api/types/wa.types';
import { ConfigService } from '@config/env.config';
import { eventSchema, instanceSchema, pusherSchema, webhookSchema } from '@validate/validate.schema';

const NAME = 'ACCOUNT_LIMITS_UPDATE';
const NOW = Date.parse('2026-12-27T12:00:00.000Z');
const HOUR = 3_600_000;
const inHours = (hours: number) => String((NOW + hours * HOUR) / 1000);
const iso = (hours: number) => new Date(NOW + hours * HOUR).toISOString();

const RESTRICTION = 'xwa2_fetch_account_reachout_timelock';
const NEW_CHATS = 'xwa2_message_capping_info';
const restricted = (hours: number, type = 'WEB_COMPANION_ONLY') => ({
  is_active: true,
  time_enforcement_ends: inHours(hours),
  enforcement_type: type,
});
const free = { is_active: false, time_enforcement_ends: null, enforcement_type: null };
const counted = (used: number, status = 'NONE', more = {}) => ({
  total_quota: 30,
  used_quota: used,
  cycle_start_timestamp: inHours(-24),
  cycle_end_timestamp: inHours(240),
  server_sent_timestamp: inHours(0),
  capping_status: status,
  ...more,
});

const node = (tag: string, attrs: Record<string, string>, content?: any) => ({ tag, attrs, content });
const mex = (data: any) => node('iq', { type: 'result' }, [node('result', {}, Buffer.from(JSON.stringify({ data })))]);

/** `says`: what WhatsApp answers to each question. Nothing, for the ones that are not there. */
function account(says: { restriction?: any; newChats?: any } = {}) {
  const ws = new EventEmitter();
  const user = { id: '15550100000:1@s.whatsapp.net' };
  const query = vi.fn(async (question: any) => {
    const asksRestriction = question.content[0].attrs.query_id === '23983697327930364';
    const answer = await (asksRestriction ? says.restriction : says.newChats);
    if (answer instanceof Error) throw answer;
    return mex({ [asksRestriction ? RESTRICTION : NEW_CHATS]: answer ?? null });
  });
  const state = { isOpen: true };
  const announce = vi.fn();
  const pause = vi.fn(async () => undefined);
  const limits = new AccountLimitsService({
    client: () => ({ ws, user, query }) as any,
    isOpen: () => state.isOpen,
    announce,
    pause,
  });
  limits.listen({ ws } as any);

  const notify = (operation: string, data: any, attrs = {}) =>
    ws.emit(
      'CB:notification,type:mex',
      node('notification', { type: 'mex', t: inHours(0), ...attrs }, [
        node('update', { op_name: operation }, Buffer.from(JSON.stringify({ data }))),
      ]),
    );
  return {
    limits,
    says,
    state,
    user,
    announce,
    pause,
    asked: () => query.mock.calls.map(([question]) => JSON.parse(question.content[0].content.toString()).variables),
    tellRestriction: (payload: any, attrs?: any) =>
      notify('NotificationUserReachoutTimelockUpdate', { xwa2_notify_account_reachout_timelock: payload }, attrs),
    tellNewChats: (payload: any, attrs?: any) =>
      notify('MessageCappingInfoNotification', { xwa2_notify_new_chat_messages_capping_info_update: payload }, attrs),
    refuse: (error: string) => ws.emit('CB:ack,class:message', node('ack', { class: 'message', id: 'M1', error })),
    settings: (values: Record<string, string>) =>
      ws.emit(
        'CB:iq,,props',
        node('iq', { type: 'result' }, [
          node(
            'props',
            {},
            Object.entries(values).map(([config_code, config_value]) => node('prop', { config_code, config_value })),
          ),
        ]),
      ),
  };
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe('the event of the limits of the account', () => {
  it('can be chosen in every way of sending events', () => {
    expect(EventController.events).toContain(NAME);
    for (const way of ['webhookEvents', 'rabbitmqEvents', 'natsEvents', 'sqsEvents']) {
      const body = { instanceName: 'a', integration: 'WHATSAPP-BAILEYS', [way]: [NAME] };
      expect(validate(body, instanceSchema).errors, way).toEqual([]);
    }
    const chosen = { enabled: true, events: [NAME] };
    expect(validate({ webhook: { ...chosen, url: 'https://example.com' } }, webhookSchema).errors).toEqual([]);
    for (const way of ['websocket', 'rabbitmq', 'nats', 'sqs', 'kafka']) {
      expect(validate({ [way]: chosen }, eventSchema).errors, way).toEqual([]);
    }
    expect(validate({ pusher: chosen }, pusherSchema).errors.filter(({ property }) => /events/.test(property))).toEqual(
      [],
    );
  });

  it.each([
    ['WEBHOOK', 'WEBHOOK_EVENTS_'],
    ['RABBITMQ', 'RABBITMQ_EVENTS_'],
    ['NATS', 'NATS_EVENTS_'],
    ['SQS', 'SQS_GLOBAL_'],
    ['KAFKA', 'KAFKA_EVENTS_'],
    ['PUSHER', 'PUSHER_EVENTS_'],
  ])('goes to all the instances by %s only when the server turns it on', (way, prefix) => {
    const isOn = () => (new ConfigService().get<any>(way as any).EVENTS as Record<string, boolean>)[NAME];
    expect(isOn()).toBe(false);
    vi.stubEnv(`${prefix}${NAME}`, 'true');
    expect(isOn()).toBe(true);
  });

  it('has the same name in its setting and in its queue', () => {
    expect(NAME.toLowerCase().replaceAll('_', '.')).toBe(Events.ACCOUNT_LIMITS_UPDATE);
  });
});

describe('asking for the limits of the account', () => {
  it('says the restriction, until when, and how many new chats are left', async () => {
    const { limits, asked } = account({ restriction: restricted(48), newChats: counted(12) });
    expect(await limits.read()).toEqual({
      restriction: {
        status: 'restricted',
        type: 'WEB_COMPANION_ONLY',
        endsAt: iso(48),
        checkedAt: iso(0),
        reason: null,
      },
      newChats: {
        status: 'available',
        limit: 30,
        used: 12,
        left: 18,
        renewsAt: iso(240),
        checkedAt: iso(0),
        reason: null,
      },
    });
    // As WhatsApp Web writes it.
    expect(asked()).toEqual([{}, { input: { type: 'INDIVIDUAL_NEW_CHAT_THREAD' } }]);
  });

  it.each([
    ['nothing', undefined],
    ['an empty answer', {}],
    ['only the date', { time_enforcement_ends: inHours(5) }],
    ['a text where a yes or a no goes', { is_active: 'false' }],
  ])('never says that there is no restriction when WhatsApp says %s', async (_, restriction) => {
    const { limits } = account({ restriction });
    expect((await limits.read()).restriction).toEqual({
      status: 'unknown',
      type: null,
      endsAt: null,
      checkedAt: null,
      reason: 'WhatsApp answered without saying it',
    });
  });

  it.each([
    ['nothing', undefined],
    ['a total of 0', counted(0, 'NONE', { total_quota: 0 })],
    ['no total', counted(3, 'NONE', { total_quota: null })],
  ])('never says how many new chats are left when WhatsApp says %s', async (_, newChats) => {
    const { limits } = account({ newChats });
    expect((await limits.read()).newChats).toMatchObject({
      status: 'unknown',
      limit: null,
      left: null,
      reason: 'WhatsApp answered without saying it',
    });
  });

  it('gives the numbers of a state that it does not know, without saying what it is', async () => {
    const { limits } = account({ newChats: counted(29, 'THIRD_WARNING') });
    const { newChats } = await limits.read();
    expect(newChats).toMatchObject({ status: 'unknown', limit: 30, used: 29, left: 1 });
    expect(newChats.reason).toContain('not known here');
  });

  it.each([
    ['a word that every object has', { capping_status: 'constructor' }],
    ['an object where a word or a number goes', { capping_status: { toString: 1 }, used_quota: { toString: 1 } }],
  ])('does not take for an answer %s', async (_, odd) => {
    const { limits, tellNewChats, announce } = account({ newChats: counted(1, 'NONE', odd) });
    expect((await limits.read()).newChats).toMatchObject({ status: 'unknown', limit: 30 });
    tellNewChats({ total_quota: { toString: 1 }, ...odd });
    expect(announce).not.toHaveBeenCalled();
  });

  it('cuts a kind of restriction that is too long', async () => {
    const { limits } = account({ restriction: restricted(1, 'X'.repeat(5000)) });
    expect((await limits.read()).restriction.type).toHaveLength(60);
  });

  it('gives the kind of restriction as it comes, also a new one, and no date when there is none', async () => {
    const { limits } = account({ restriction: { is_active: true, enforcement_type: 'RESTRICT_ALL_COMPANIONS' } });
    expect((await limits.read()).restriction).toMatchObject({
      status: 'restricted',
      type: 'RESTRICT_ALL_COMPANIONS',
      endsAt: null,
    });
  });

  it('tells each thing apart when WhatsApp refuses one of the questions', async () => {
    const { limits } = account({ restriction: new Boom('not-allowed', { data: 405 }), newChats: counted(1) });
    const { restriction, newChats } = await limits.read();
    expect(restriction).toMatchObject({ status: 'unknown', reason: 'WhatsApp did not say it: not-allowed' });
    expect(newChats).toMatchObject({ status: 'available', left: 29 });
  });

  it('pauses the sends when WhatsApp asks to go slower', async () => {
    const { limits, pause } = account({ restriction: new Boom('rate-overlimit', { data: 429 }) });
    await limits.read();
    expect(pause).toHaveBeenCalledWith('429');
  });

  it('answers with what it knows, and asks nothing, while the instance is not connected', async () => {
    const { limits, state, asked, tellRestriction } = account({ restriction: free });
    state.isOpen = false;
    expect((await limits.read()).restriction.reason).toContain('not connected');
    tellRestriction(restricted(2));
    expect((await limits.read()).restriction.status).toBe('restricted');
    expect(asked()).toEqual([]);
  });
});

describe('how often WhatsApp is asked', () => {
  const HALF = 2; // the two questions of one reading

  it('asks once for all who want to know at the same time', async () => {
    const { limits, asked } = account({ restriction: free, newChats: counted(1) });
    await Promise.all([limits.read(), limits.read(), limits.read()]);
    expect(asked()).toHaveLength(HALF);
  });

  it.each([
    ['WhatsApp answered', { restriction: free, newChats: counted(1) }],
    ['WhatsApp said nothing', {}],
    ['the questions failed', { restriction: new Error('x'), newChats: new Error('x') }],
  ])('does not ask again before six hours, when %s', async (_, says) => {
    const { limits, asked } = account(says);
    await limits.read();
    vi.setSystemTime(NOW + 6 * HOUR - 1);
    await limits.read();
    expect(asked()).toHaveLength(HALF);
    vi.setSystemTime(NOW + 6 * HOUR);
    await limits.read();
    expect(asked()).toHaveLength(2 * HALF);
  });

  it('does not ask sooner for a limit without a date, which counts until it is asked again', async () => {
    const { limits, asked, says } = account({
      restriction: { is_active: true, enforcement_type: 'DEFAULT' },
      newChats: counted(30, 'CAPPED', { cycle_end_timestamp: undefined }),
    });
    await limits.read();
    vi.setSystemTime(NOW + 6 * HOUR - 1);
    expect(await limits.read()).toMatchObject({
      restriction: { status: 'restricted', endsAt: null },
      newChats: { status: 'reached', renewsAt: null },
    });
    expect(asked()).toHaveLength(HALF);

    // It cannot count for ever.
    Object.assign(says, { restriction: undefined, newChats: undefined });
    vi.setSystemTime(NOW + 6 * HOUR);
    expect(await limits.read()).toMatchObject({ restriction: { status: 'unknown' }, newChats: { status: 'unknown' } });
    expect(asked()).toHaveLength(2 * HALF);
  });

  it('asks nothing on its own, whatever happens', async () => {
    const { asked, tellRestriction, tellNewChats, refuse, settings } = account();
    settings({ 29369: '30' });
    tellRestriction(restricted(1));
    tellNewChats(counted(30, 'CAPPED'));
    refuse('463');
    refuse('475');
    await vi.advanceTimersByTimeAsync(300 * HOUR);
    expect(asked()).toEqual([]);
  });

  it('does not ask for the new chats when WhatsApp says that it does not count them', async () => {
    const off = account({ newChats: counted(1) });
    off.settings({ 29369: '0' });
    expect((await off.limits.read()).newChats).toMatchObject({
      status: 'unknown',
      left: null,
      reason: expect.stringContaining('not counting'),
    });
    expect(off.asked()).toEqual([{}]);

    const switched = account({ newChats: counted(1) });
    switched.settings({ 29369: '30', 34795: '1' });
    await switched.limits.read();
    expect(switched.asked()).toEqual([{}]);
  });

  it('does not take a setting that did not come for one turned off', async () => {
    const { limits, settings } = account({ newChats: counted(1) });
    settings({ 10518: '1' });
    expect((await limits.read()).newChats.left).toBe(29);
  });
});

describe('what WhatsApp says on its own', () => {
  it('announces the restriction, its end and nothing twice', async () => {
    const { limits, announce, asked, tellRestriction } = account({ newChats: counted(1) });
    tellRestriction(restricted(48));
    tellRestriction(restricted(48));
    expect(announce).toHaveBeenCalledTimes(1);
    expect(announce).toHaveBeenCalledWith({
      changed: 'restriction',
      restriction: expect.objectContaining({ status: 'restricted', endsAt: iso(48), checkedAt: iso(0) }),
      newChats: expect.objectContaining({ status: 'unknown' }),
    });

    tellRestriction(free);
    expect(announce).toHaveBeenCalledTimes(2);
    expect(announce.mock.calls[1][0].restriction.status).toBe('none');
    // And there is no need to ask for what it has just said.
    expect((await limits.read()).restriction.status).toBe('none');
    expect(asked()).toEqual([{ input: { type: 'INDIVIDUAL_NEW_CHAT_THREAD' } }]);
  });

  it('announces how many new chats are left each time that it changes', () => {
    const { announce, tellNewChats } = account();
    tellNewChats(counted(10));
    tellNewChats(counted(10));
    tellNewChats(counted(25, 'FIRST_WARNING', { server_sent_timestamp: inHours(1) }));
    tellNewChats(counted(30, 'CAPPED', { server_sent_timestamp: inHours(2) }));
    expect(announce.mock.calls.map(([{ changed, newChats }]) => [changed, newChats.status, newChats.left])).toEqual([
      ['newChats', 'available', 20],
      ['newChats', 'running_out', 5],
      ['newChats', 'reached', 0],
    ]);
  });

  it('announces what it learns when somebody asks', async () => {
    const { limits, announce } = account({ restriction: restricted(3), newChats: counted(1) });
    await limits.read();
    expect(announce.mock.calls.map(([{ changed }]) => changed)).toEqual(['restriction']);
  });

  it('announces the end when it learns it after the date', async () => {
    const { limits, says, announce, tellRestriction } = account();
    tellRestriction(restricted(1));
    vi.setSystemTime(NOW + HOUR);
    says.restriction = free;
    expect((await limits.read()).restriction.status).toBe('none');
    expect(announce.mock.calls.map(([{ restriction }]) => restriction.status)).toEqual(['restricted', 'none']);
  });

  it('does not let a notice kept while it was away take the place of what is known', async () => {
    const { limits, announce, tellRestriction } = account({ restriction: restricted(48) });
    await limits.read();
    tellRestriction(free, { t: inHours(-1), offline: '0' });
    expect((await limits.read()).restriction.status).toBe('restricted');
    expect(announce).toHaveBeenCalledTimes(1);

    // The clock of this server may go ahead of the one of WhatsApp: what arrives now counts.
    tellRestriction(free, { t: inHours(-1) });
    expect((await limits.read()).restriction.status).toBe('none');
  });

  it('keeps the newest count of new chats, by the clock of WhatsApp', async () => {
    const { limits, tellNewChats } = account();
    tellNewChats(counted(20, 'FIRST_WARNING', { server_sent_timestamp: inHours(2) }));
    tellNewChats(counted(10, 'NONE', { server_sent_timestamp: inHours(1) }));
    expect((await limits.read()).newChats).toMatchObject({ status: 'running_out', used: 20 });
  });

  it.each([
    ['restricted', free, restricted(48)],
    ['none', restricted(48), free],
  ])('ends as %s when that is the last of what WhatsApp kept while it was away', async (status, first, last) => {
    const { limits, tellRestriction } = account();
    tellRestriction(first, { t: inHours(-3), offline: '1' });
    tellRestriction(last, { t: inHours(-2), offline: '0' });
    tellRestriction(first, { t: inHours(-3), offline: '0' });
    expect((await limits.read()).restriction.status).toBe(status);
  });

  it('announces that a restriction was lifted although it does not remember it, and before the connection is complete', () => {
    const { announce, state, tellRestriction } = account();
    state.isOpen = false;
    tellRestriction(free, { offline: '0' });
    expect(announce.mock.calls.map(([{ restriction }]) => restriction.status)).toEqual(['none']);
  });

  it('does not announce that there is no limit when it is the answer to the first question', async () => {
    const { limits, announce } = account({ restriction: free, newChats: counted(1) });
    await limits.read();
    expect(announce).not.toHaveBeenCalled();
  });

  it('announces again a limit that comes back long after, although it says the same', async () => {
    const { announce, refuse } = account();
    refuse('475');
    vi.setSystemTime(NOW + 720 * HOUR);
    refuse('475');
    expect(announce).toHaveBeenCalledTimes(2);
  });

  it('counts what it is told as an answer: it does not ask before six hours', async () => {
    const { limits, asked, tellRestriction } = account({ newChats: counted(1) });
    tellRestriction(free);
    vi.setSystemTime(NOW + 6 * HOUR - 1);
    await limits.read();
    expect(asked()).toEqual([{ input: { type: 'INDIVIDUAL_NEW_CHAT_THREAD' } }]);
  });

  it('keeps what it is told while a question fails', async () => {
    const { limits, says, tellRestriction } = account();
    const failed = Promise.withResolvers();
    says.restriction = failed.promise;
    const reading = limits.read();
    tellRestriction(free);
    failed.reject(new Error('x'));
    expect((await reading).restriction.status).toBe('none');
  });

  it('asks again in an hour when a message is refused as in a restricted account and nothing is known', async () => {
    const { limits, says, asked, refuse } = account({ restriction: new Error('x'), newChats: counted(1) });
    await limits.read();
    refuse('463');
    says.restriction = restricted(5);
    vi.setSystemTime(NOW + HOUR);
    expect((await limits.read()).restriction.status).toBe('restricted');
    expect(asked()).toHaveLength(3);
  });

  it('says nothing of a restriction that ended while it was away', async () => {
    const { limits, announce, tellRestriction } = account();
    tellRestriction(restricted(-1), { offline: '0' });
    expect(announce).not.toHaveBeenCalled();
    expect((await limits.read()).restriction.status).toBe('unknown');
  });

  it('ignores a notice that it cannot read, and the ones about something else', async () => {
    const { limits, announce } = account();
    const ws = new EventEmitter();
    limits.listen({ ws } as any);
    const update = (operation: string, content: any) =>
      node('notification', { type: 'mex' }, [node('update', { op_name: operation }, content)]);
    for (const [operation, content] of [
      ['NotificationUserReachoutTimelockUpdate', Buffer.from('{')],
      ['NotificationUserReachoutTimelockUpdate', Buffer.from('null')],
      ['MessageCappingInfoNotification', undefined],
      ['UsernameSetNotification', Buffer.from('{"data":{}}')],
    ] as const) {
      ws.emit('CB:notification,type:mex', update(operation, content));
    }
    ws.emit('CB:notification,type:mex', node('notification', { type: 'mex' }));
    expect(announce).not.toHaveBeenCalled();
  });

  it('knows that no new chats are left when WhatsApp refuses a message for it', async () => {
    const { limits, announce, tellNewChats, refuse } = account();
    refuse('475');
    expect((await limits.read()).newChats).toMatchObject({ status: 'reached', limit: null, left: 0, renewsAt: null });

    tellNewChats(counted(28, 'SECOND_WARNING'));
    refuse('475');
    refuse('475');
    expect((await limits.read()).newChats).toMatchObject({ limit: 30, used: 30, left: 0, renewsAt: iso(240) });
    expect(announce).toHaveBeenCalledTimes(3);
  });

  it('stops saying that there is no restriction when WhatsApp refuses a message as it does with one', async () => {
    const { limits, says, asked, refuse, announce } = account({ restriction: free });
    refuse('463');
    await limits.read();
    refuse('463');
    // It can also be that this account has no permission of that person: it is not a restriction.
    expect((await limits.read()).restriction).toMatchObject({ status: 'unknown', reason: expect.any(String) });
    expect(announce).not.toHaveBeenCalled();
    expect(asked()).toHaveLength(2);

    says.restriction = restricted(5);
    vi.setSystemTime(NOW + HOUR);
    expect((await limits.read()).restriction.status).toBe('restricted');
    refuse('463');
    expect((await limits.read()).restriction.status).toBe('restricted');
  });
});

describe('what stops being true', () => {
  it('no longer knows when the date has passed, and does not take it for the end of the limit', async () => {
    const { limits, tellRestriction, tellNewChats, state } = account();
    tellRestriction(restricted(1));
    tellNewChats(counted(30, 'CAPPED'));
    state.isOpen = false;
    vi.setSystemTime(NOW + 240 * HOUR);
    expect(await limits.read()).toMatchObject({
      restriction: { status: 'unknown', endsAt: null, checkedAt: iso(0) },
      newChats: { status: 'unknown', left: null, checkedAt: iso(0) },
    });
  });

  it('keeps a limit until its end although WhatsApp stops answering, but not that there is none', async () => {
    const { limits, says, asked } = account({ restriction: restricted(48), newChats: counted(1) });
    await limits.read();
    says.restriction = says.newChats = new Error('x');
    vi.setSystemTime(NOW + 7 * HOUR);
    expect(await limits.read()).toMatchObject({
      restriction: { status: 'restricted' },
      newChats: { status: 'unknown', left: null },
    });
    await limits.read();
    expect(asked()).toHaveLength(4);
  });

  it.each([
    [
      'says that there is no limit, without a total',
      (one: ReturnType<typeof account>) =>
        one.tellNewChats(counted(0, 'NONE', { total_quota: 0, server_sent_timestamp: inHours(1) })),
    ],
    ['turns off the count', (one: ReturnType<typeof account>) => one.settings({ 34795: '1' })],
    ['counts up to none', (one: ReturnType<typeof account>) => one.settings({ 29369: '0' })],
  ])('lets go of the new chats that ran out when WhatsApp %s, and tells it', async (_, happens) => {
    const one = account();
    one.tellNewChats(counted(30, 'CAPPED'));
    happens(one);
    expect(await one.limits.newChatsStop(false)).toBeUndefined();
    expect((await one.limits.read()).newChats).toMatchObject({ status: 'unknown', left: null });
    expect(one.announce.mock.calls.map(([{ newChats }]) => newChats.status)).toEqual(['reached', 'unknown']);
  });

  it('does not say that there is no limit while it is not connected, but keeps the ones that there are', async () => {
    const { limits, state, tellNewChats } = account({ restriction: free });
    tellNewChats(counted(30, 'CAPPED'));
    await limits.read();
    state.isOpen = false;
    expect(await limits.read()).toMatchObject({
      restriction: { status: 'unknown', checkedAt: iso(0), reason: expect.stringContaining('not connected') },
      newChats: { status: 'reached', left: 0 },
    });
    state.isOpen = true;
    expect((await limits.read()).restriction.status).toBe('none');
  });

  it('does not give to a number the answer that was for the one before', async () => {
    const { limits, user, says } = account();
    const late = Promise.withResolvers();
    says.restriction = late.promise;
    const reading = limits.read();
    user.id = '15550100009:3@s.whatsapp.net';
    late.resolve(restricted(48));
    expect((await reading).restriction.status).toBe('unknown');
  });

  it('belongs to the number: another one starts from nothing', async () => {
    const { limits, user, says, tellRestriction } = account();
    tellRestriction(restricted(48));
    says.restriction = undefined;
    user.id = '15550100009:3@s.whatsapp.net';
    expect((await limits.read()).restriction.status).toBe('unknown');
  });
});

describe('what stops the new chats', () => {
  it('asks the first time, because after a restart nothing is known', async () => {
    const { limits, asked } = account({ restriction: restricted(2) });
    expect(await limits.newChatsStop(true)).toEqual({
      reason: expect.stringContaining(`restricted the new chats of this account until ${iso(2)}`),
      waitMs: 2 * HOUR,
    });
    await limits.newChatsStop(true);
    expect(asked()).toEqual([{}, { input: { type: 'INDIVIDUAL_NEW_CHAT_THREAD' } }]);
  });

  it('asks nothing for a message that has already waited its turn', async () => {
    const { limits, asked, tellRestriction } = account({ restriction: restricted(2) });
    expect(await limits.newChatsStop(false)).toBeUndefined();
    tellRestriction(restricted(2));
    expect(await limits.newChatsStop(false)).toMatchObject({ waitMs: 2 * HOUR });
    expect(asked()).toEqual([]);
  });

  it('is also that no new chats are left, although WhatsApp did not say that it counts them', async () => {
    const { limits } = account({ restriction: free, newChats: counted(30, 'CAPPED') });
    expect(await limits.newChatsStop(true)).toEqual({
      reason: expect.stringContaining('no new chats left'),
      waitMs: 240 * HOUR,
    });
  });

  it.each([
    ['WhatsApp says that there is no limit', { restriction: free }],
    ['it is not known', {}],
    ['WhatsApp does not answer', { restriction: new Error('x') }],
  ])('is nothing when %s', async (_, says) => {
    expect(await account(says).limits.newChatsStop(true)).toBeUndefined();
  });

  it('gives no wait when WhatsApp does not say the end', async () => {
    const { limits, refuse } = account({ restriction: free });
    refuse('475');
    expect((await limits.newChatsStop(true)).waitMs).toBeUndefined();
  });
});
