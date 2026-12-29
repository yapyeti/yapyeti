import { Boom } from '@hapi/boom';
import { validate } from 'jsonschema';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@api/server.module', () => ({}));

import {
  isAboutJoinRequests,
  JoinRequestService,
  turnedAway,
} from '@api/integrations/channel/whatsapp/features/join-request.service';
import { EventController } from '@api/integrations/event/event.controller';
import { chatOf } from '@api/integrations/event/webhook/pending-webhooks';
import { Events } from '@api/types/wa.types';
import { ConfigService } from '@config/env.config';
import { eventSchema, instanceSchema, pusherSchema, webhookSchema } from '@validate/validate.schema';

const NAME = 'GROUP_JOIN_REQUEST';
const group = '120363000000000002@g.us';
const ana = { lid: '100000000000002@lid', pn: '15550100001@s.whatsapp.net' };
const hugo = { lid: '100000000000003@lid', pn: '15550100002@s.whatsapp.net' };

type Attrs = Record<string, string>;
const node = (tag: string, attrs: Attrs = {}, content?: any[]) => ({ tag, attrs, content });

/** `known`: the phones and LIDs stored before. `stored`: what is known of the group. */
function service(answer?: any, known: { lid: string; pn: string }[] = [], stored?: { addressingMode: string }) {
  const query = vi.fn(async (_order: any) => answer);
  const deps = {
    client: () => ({ query }),
    groupAtHand: async () => stored,
    knownLidOf: async (phone: string) => known.find(({ pn }) => pn === phone)?.lid ?? null,
    phoneOfLid: async (lid: string) => known.find((pair) => pair.lid === lid)?.pn ?? null,
    rememberAddresses: async (pairs: typeof known) => void known.push(...pairs),
    turnedAway: async () => undefined,
  };
  return { query, known, requests: new JoinRequestService(deps as any) };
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
const notification = (attrs: Attrs, request: any) =>
  node('notification', { from: group, type: 'w:gp2', id: 'N1', t: '1700000000', ...attrs }, [request]);

afterEach(() => vi.unstubAllEnvs());

describe('the event of the requests to join', () => {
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
    expect(NAME.toLowerCase().replaceAll('_', '.')).toBe(Events.GROUP_JOIN_REQUEST);
  });
});

describe('reading who is turned away from a group', () => {
  const removal = (attrs: Attrs, ...people: Attrs[]) =>
    notification(
      attrs,
      node(
        'remove',
        {},
        people.map((person) => node('participant', person)),
      ),
    );

  it('gives both addresses, whichever the group uses', () => {
    const byLid = { jid: ana.lid, phone_number: ana.pn };
    const byPhone = { jid: ana.pn, lid: ana.lid };
    for (const person of [byLid, byPhone]) {
      expect(turnedAway(removal({ participant: hugo.lid }, person))).toEqual([{ lid: ana.lid, phone: ana.pn }]);
    }
    // Nobody knows who did it.
    expect(turnedAway(removal({}, { jid: ana.lid }))).toEqual([{ lid: ana.lid, phone: null }]);
  });

  it('gives whoever is rejected, and not whoever withdraws', () => {
    const ended = (attrs: Attrs, tag = 'revoked_membership_requests') =>
      turnedAway(notification(attrs, node(tag, {}, [node('participant', { jid: ana.lid, phone_number: ana.pn })])));
    expect(ended({ participant: hugo.lid })).toEqual([{ lid: ana.lid, phone: ana.pn }]);
    expect(ended({})).toEqual([{ lid: ana.lid, phone: ana.pn }]);
    expect(ended({ participant: ana.lid })).toEqual([]);
    expect(ended({ participant: hugo.lid }, 'created_membership_requests')).toEqual([]);
  });

  it('does not count whoever leaves on their own, nor the other changes of the group', () => {
    expect(turnedAway(removal({ participant: ana.lid }, { jid: ana.lid }))).toEqual([]);
    expect(turnedAway(removal({ participant: hugo.lid, participant_pn: ana.pn }, { jid: ana.pn }))).toEqual([]);
    expect(
      turnedAway(notification({ participant: hugo.lid }, node('promote', {}, [node('participant', { jid: ana.lid })]))),
    ).toEqual([]);
    expect(turnedAway({ tag: 'notification', attrs: {} })).toEqual([]);
  });
});

describe('reading who asks to join', () => {
  it('looks only at the notifications of a group about its requests', () => {
    const request = node('created_membership_requests');
    expect(isAboutJoinRequests(notification({}, request))).toBe(true);
    expect(isAboutJoinRequests(notification({}, node('add')))).toBe(false);
    expect(isAboutJoinRequests(notification({ from: ana.pn }, request))).toBe(false);
    expect(isAboutJoinRequests({ tag: 'notification', attrs: {} })).toBe(false);
  });

  it('keeps the order of the webhooks of its group', async () => {
    const [notice] = await service().requests.notices(
      notification({ participant: ana.lid }, node('created_membership_requests')),
    );
    expect(chatOf('a', notice)).toBe(chatOf('a', { key: { remoteJid: group } }));
  });

  it('gives the phone that was already known, and keeps the ones it learns', async () => {
    const { requests, known } = service(undefined, [ana]);
    const people = [ana.lid, hugo.lid].map((jid) => node('requested_user', { jid }));
    const added = { participant: hugo.lid, participant_pn: hugo.pn };
    const read = await requests.notices(notification(added, node('created_membership_requests', {}, people)));

    expect(read.map(({ participantPn }) => participantPn)).toEqual([ana.pn, hugo.pn]);
    expect(known).toContainEqual(hugo);
  });

  it('does not take for the person who added somebody, when it cannot tell whom', async () => {
    const request = node('created_membership_requests', { request_method: 'non_admin_add' });
    expect(await service().requests.notices(notification({ participant: hugo.lid }, request))).toEqual([]);
  });

  it.each([
    ['the person, by the same address', { participant: ana.lid }, 'revoked'],
    ['the person, by their phone', { participant: ana.pn }, 'revoked'],
    ['somebody else', { participant: hugo.lid }, 'rejected'],
    ['nobody that WhatsApp names', {}, 'revoked'],
  ])('tells who ends a request: %s', async (_who, by, action) => {
    const request = node('revoked_membership_requests', {}, [node('participant', { jid: ana.lid })]);
    const [notice] = await service(undefined, [ana]).requests.notices(notification(by as Attrs, request));
    expect(notice.action).toBe(action);
  });

  it('does not say that somebody rejected them when the two addresses may be of the same person', async () => {
    const request = node('revoked_membership_requests', {}, [node('participant', { jid: ana.lid })]);
    const [notice] = await service().requests.notices(notification({ participant: ana.pn }, request));
    expect(notice).toMatchObject({ action: 'revoked', participantPn: null, name: null });
  });
});

describe('how each person goes in the order', () => {
  it.each([
    ['the LID with the phone', undefined, [ana], ana.pn, { jid: ana.lid, phone_number: ana.pn }],
    [
      'the LID with the phone in a group of LIDs',
      { addressingMode: 'lid' },
      [ana],
      ana.lid,
      { jid: ana.lid, phone_number: ana.pn },
    ],
    ['the LID alone, without its phone', { addressingMode: 'lid' }, [], ana.lid, { jid: ana.lid }],
    ['the phone alone, without its LID', undefined, [], ana.pn, { jid: ana.pn }],
    ['the phone alone in a group that goes by phones', { addressingMode: 'pn' }, [ana], ana.lid, { jid: ana.pn }],
    [
      'the LID in a group that goes by phones, without the phone',
      { addressingMode: 'pn' },
      [],
      ana.lid,
      { jid: ana.lid },
    ],
  ])('%s', async (_what, stored, known, asked, attrs) => {
    const { requests, query } = service(answered(attrs as Attrs), [...known], stored);
    expect(await requests.answer(group, 'approve', [asked])).toMatchObject({ allDone: true });

    const [{ content }] = query.mock.calls[0];
    expect(content).toEqual([
      node('membership_requests_action', {}, [node('approve', {}, [{ tag: 'participant', attrs }])]),
    ]);
  });
});

describe('a phone of a country that writes it in two ways', () => {
  const order = async (phone: string, stored: string) => {
    const { requests, query } = service(answered({ jid: ana.lid }), [{ lid: ana.lid, pn: `${stored}@s.whatsapp.net` }]);
    await requests.answer(group, 'approve', [phone]);
    return query.mock.calls[0][0].content[0].content[0].content.map(({ attrs }: any) => attrs);
  };

  it.each([
    ['Argentina', '5491100000001', '5491100000001'],
    ['Argentina, without its 9', '541100000001', '5491100000001'],
    ['Mexico', '5215500000001', '5215500000001'],
    ['Brazil', '5531980000001', '5531980000001'],
  ])('goes with the LID and the writing that WhatsApp gave: %s', async (_country, phone, stored) => {
    expect(await order(phone, stored)).toEqual([{ jid: ana.lid, phone_number: `${stored}@s.whatsapp.net` }]);
  });

  it('is not taken for another person, when each writing can be of one', async () => {
    expect(await order('551130000001', '5511930000001')).toEqual([{ jid: '551130000001@s.whatsapp.net' }]);
  });
});

describe('reading what WhatsApp did with each person', () => {
  const approve = (answer: any, participants: string[], known?: (typeof ana)[]) =>
    service(answer, known).requests.answer(group, 'approve', participants);
  const outcome = ({ participants }: Awaited<ReturnType<typeof approve>>) =>
    participants.map(({ jid, status, done }) => [jid, status, done]);

  it('finds each one by the LID or by the phone, whatever the order', async () => {
    const answer = answered({ jid: hugo.lid, phone_number: hugo.pn, error: '404' }, { jid: ana.lid });
    const result = await approve(answer, [ana.pn, hugo.pn], [ana]);

    expect(result.allDone).toBe(false);
    expect(outcome(result)).toEqual([
      [ana.pn, '200', true],
      [hugo.pn, '404', false],
    ]);
  });

  it('knows by elimination who has an address never seen', async () => {
    const answer = answered({ jid: ana.lid }, { jid: hugo.lid, error: '404' });
    expect(outcome(await approve(answer, [ana.pn, hugo.pn], [ana]))).toEqual([
      [ana.pn, '200', true],
      [hugo.pn, '404', false],
    ]);
    const all = await approve(answered({ jid: ana.lid }, { jid: hugo.lid }), [ana.pn, hugo.pn]);
    expect(all.allDone).toBe(true);
  });

  it('does not say that somebody is in because another person is', async () => {
    const result = await approve(answered({ jid: hugo.lid }), [ana.lid]);
    expect(result.allDone).toBe(false);
    expect(outcome(result)).toEqual([
      [ana.lid, 'unknown', null],
      [hugo.lid, '200', true],
    ]);
  });

  it('gives the address that it did not know, and keeps it', async () => {
    const { requests, known } = service(answered({ jid: ana.lid, phone_number: ana.pn }));
    const { participants } = await requests.answer(group, 'approve', [ana.pn]);
    expect(participants).toMatchObject([{ jid: ana.pn, lid: ana.lid, phoneNumber: ana.pn, done: true }]);
    expect(known).toContainEqual(ana);

    const byElimination = await approve(answered({ jid: ana.lid }), [ana.pn]);
    expect(byElimination.participants).toMatchObject([{ jid: ana.pn, lid: ana.lid, done: true }]);
  });

  it('believes the answer before what was stored, when the phone has changed hands', async () => {
    const answer = answered({ jid: hugo.lid, phone_number: ana.pn });
    const { participants } = await approve(answer, [ana.pn], [ana]);
    expect(participants).toMatchObject([{ jid: ana.pn, lid: hugo.lid, phoneNumber: ana.pn, done: true }]);
  });

  it('does not say which address is whose when there are several', async () => {
    const { participants } = await approve(answered({ jid: ana.lid }, { jid: hugo.lid }), [ana.pn, hugo.pn]);
    expect(participants.map(({ lid, done }) => [lid, done])).toEqual([
      [null, true],
      [null, true],
    ]);
  });

  it('takes whoever was already in for somebody who is in, but not for a rejection', async () => {
    const already = { status: '409', reason: 'This person is already in the group' };
    const twice = await approve(answered({ jid: ana.lid, error: '409' }), [ana.lid]);
    expect(twice).toMatchObject({ allDone: true, participants: [{ ...already, done: true }] });

    const rejected = node('iq', {}, [
      node('membership_requests_action', {}, [
        node('reject', {}, [node('participant', { jid: ana.lid, error: '409' })]),
      ]),
    ]);
    const { requests } = service(rejected);
    expect(await requests.answer(group, 'reject', [ana.lid])).toMatchObject({
      allDone: false,
      participants: [{ ...already, done: false }],
    });
  });

  it.each([
    [400, 400, 'read them again'],
    [401, 400, 'administrators'],
    [403, 400, 'administrators'],
    [404, 404, 'deleted'],
    [423, 400, 'suspended'],
    [429, 429, 'wait'],
  ])('says what to do when WhatsApp refuses the whole order with %i', async (code, status, advice) => {
    const { requests, query } = service();
    query.mockRejectedValue(new Boom('refused', { data: code }));
    await expect(requests.answer(group, 'approve', [ana.lid])).rejects.toMatchObject({
      status,
      message: [expect.any(String), { code, advice: expect.stringContaining(advice) }],
    });
  });

  it('does not guess who is who when the outcomes are not the same', async () => {
    const answer = answered({ jid: ana.lid }, { jid: hugo.lid, error: '500' });
    const result = await approve(answer, [ana.pn, hugo.pn]);

    expect(result.allDone).toBe(false);
    expect(outcome(result)).toEqual([
      [ana.pn, 'unknown', null],
      [hugo.pn, 'unknown', null],
      [ana.lid, '200', true],
      [hugo.lid, '500', false],
    ]);
  });

  it('says it of the one that WhatsApp leaves out, also when its answer is empty', async () => {
    expect(outcome(await approve(answered({ jid: ana.lid }), [ana.lid, hugo.lid]))).toEqual([
      [ana.lid, '200', true],
      [hugo.lid, 'unknown', null],
    ]);
    expect(outcome(await approve(node('iq'), [ana.lid]))).toEqual([[ana.lid, 'unknown', null]]);
  });

  it('gives the code when there is no word for it', async () => {
    const { participants } = await approve(answered({ jid: ana.lid, error: '403' }), [ana.lid]);
    expect(participants[0]).toMatchObject({ status: '403', done: false, reason: expect.stringContaining('403') });
  });

  it('stops waiting after 15 seconds, and asks only once', async () => {
    vi.useFakeTimers();
    try {
      const { requests, query } = service();
      query.mockReturnValue(new Promise(() => {}));
      const failed = expect(requests.answer(group, 'approve', [ana.lid])).rejects.toMatchObject({
        status: 504,
        message: [expect.any(String), { code: 408, outcomeUnknown: true, advice: expect.any(String) }],
      });
      await vi.advanceTimersByTimeAsync(15_000);
      await failed;
      expect(query).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
