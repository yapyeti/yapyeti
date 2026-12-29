import { EventEmitter } from 'node:events';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { featureOf } from '@api/integrations/channel/whatsapp/features/feature.lookup';
import { CommunityService, ownsCommunity } from '@api/integrations/channel/whatsapp/features/community.service';
import { ExtrasService } from '@api/integrations/channel/whatsapp/features/extras.service';
import { cancelWithCaller } from '@api/services/send-pace';
import { NewsletterService } from '@api/integrations/channel/whatsapp/features/newsletter.service';

const newsletterJid = '120363000000000003@newsletter';

/** A socket that answers a message with the given frames as soon as it leaves. */
function fakeSocket(...frames: { tag: string; attrs: Record<string, string>; content?: unknown }[]) {
  const ws = new EventEmitter();
  const sendMessage = vi.fn(async (remoteJid: string, _content: unknown, { messageId }: { messageId: string }) => {
    for (const frame of frames) ws.emit(`TAG:${messageId}`, frame);
    return { key: { id: messageId, remoteJid, fromMe: true } };
  });
  return { ws, sendMessage, user: { id: '34600000000:1@s.whatsapp.net' } };
}

function newsletters(client: unknown) {
  const recordSent = vi.fn(async (message: any) => message);
  const service = new NewsletterService({ client: () => client, recordSent } as any);
  return { recordSent, publish: () => service.publish({ newsletterJid, text: 'Hola' }) };
}

afterEach(() => vi.useRealTimers());

describe('waiting for the answer of WhatsApp to a message', () => {
  it('takes the answer, not a receipt with the same id', async () => {
    const socket = fakeSocket({ tag: 'receipt', attrs: {} }, { tag: 'ack', attrs: { error: '403' } });
    const { publish, recordSent } = newsletters(socket);

    await expect(publish()).rejects.toMatchObject({
      status: 400,
      message: ['Error publishing in the channel', { code: 403 }],
    });
    expect(recordSent).not.toHaveBeenCalled();
    expect(socket.ws.eventNames()).toEqual([]);
  });

  it('reads the refusal that comes as a child of the answer', async () => {
    const error = { tag: 'error', attrs: { code: '401', text: 'not-authorized' } };
    const { publish } = newsletters(fakeSocket({ tag: 'ack', attrs: {}, content: [error] }));

    await expect(publish()).rejects.toMatchObject({ message: [expect.any(String), { code: 401, reason: 'not-authorized' }] });
  });

  it('says that the message is not confirmed when no answer comes, and sends it only once', async () => {
    vi.useFakeTimers();
    const socket = fakeSocket();
    const result = newsletters(socket).publish();
    await vi.advanceTimersByTimeAsync(10_000);

    expect(await result).toMatchObject({ confirmed: false });
    expect(socket.sendMessage).toHaveBeenCalledTimes(1);
    expect(socket.ws.eventNames()).toEqual([]);
  });

  it('answers 400 when the instance has no socket yet', async () => {
    await expect(newsletters(undefined).publish()).rejects.toMatchObject({ status: 400 });
  });
});

describe('reading the posts of a channel', () => {
  it('gives up after 15 seconds instead of the minute Baileys waits', async () => {
    vi.useFakeTimers();
    const client = { newsletterFetchMessages: vi.fn(() => new Promise(() => {})) };
    const settled = vi.fn();
    const service = new NewsletterService({ client: () => client } as any);
    service.messages({ newsletterJid }).catch(settled);

    await vi.advanceTimersByTimeAsync(14_999);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    expect(settled).toHaveBeenCalledWith({
      status: 504,
      error: 'WhatsApp Error',
      message: [
        'Error fetching channel messages',
        { code: 408, reason: 'WhatsApp did not answer in time', outcomeUnknown: true },
      ],
    });
    expect(client.newsletterFetchMessages).toHaveBeenCalledTimes(1);
  });
});

describe('ending a community', () => {
  const communityJid = '120363000000000001@g.us';
  const user = { id: '34600000000:1@s.whatsapp.net' };

  it('takes nobody for the owner when neither side has the data', () => {
    const participants = [{ id: '34600000001@s.whatsapp.net', admin: 'superadmin' }];
    expect(ownsCommunity(user, { participants: [] } as any)).toBe(false);
    expect(ownsCommunity(user, { participants } as any)).toBe(false);
    expect(ownsCommunity(undefined, { participants } as any)).toBe(false);
  });

  it('deletes nothing when the caller hangs up during the check', async () => {
    const response = Object.assign(new EventEmitter(), { writableEnded: false });
    const hangUp = async (data: unknown) => (response.emit('close'), data);
    const query = vi.fn();
    const newsletterDelete = vi.fn();
    const client = {
      user,
      query,
      newsletterDelete,
      communityMetadata: () =>
        hangUp({ id: communityJid, isCommunity: true, participants: [{ id: user.id, admin: 'superadmin' }] }),
      newsletterMetadata: () => hangUp({ id: newsletterJid, viewer_metadata: { role: 'OWNER' } }),
    };
    const deps = { client: () => client } as any;

    for (const change of [
      () => new CommunityService(deps).deactivate(communityJid),
      () => new NewsletterService(deps).delete(newsletterJid),
    ]) {
      await expect(cancelWithCaller({ res: response } as any, change)).rejects.toMatchObject({ status: 400 });
    }
    expect(query).not.toHaveBeenCalled();
    expect(newsletterDelete).not.toHaveBeenCalled();
  });

  it.each([
    ['leave', 'communityLeave', 'DELETE /community/deactivate'],
    ['deactivate', 'query', 'WhatsApp did not answer in time'],
  ] as const)('%s gives up after 15 seconds, asking once', async (action, request, reason) => {
    vi.useFakeTimers();
    const client = {
      user,
      ws: new EventEmitter(),
      communityMetadata: async () => ({
        id: communityJid,
        isCommunity: true,
        participants: action === 'deactivate' ? [{ id: user.id, admin: 'superadmin' }] : [],
      }),
      [request]: vi.fn(() => new Promise(() => {})),
    };
    const settled = vi.fn();
    new CommunityService({ client: () => client } as any)[action](communityJid).catch(settled);

    await vi.advanceTimersByTimeAsync(14_999);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    expect(settled.mock.calls[0][0]).toMatchObject({
      status: 504,
      message: [expect.any(String), { code: 408, outcomeUnknown: true, reason: expect.stringContaining(reason) }],
    });
    expect(client[request]).toHaveBeenCalledTimes(1);
  });
});

describe('who gets in and who adds groups to a community', () => {
  const communityJid = '120363000000000001@g.us';
  const parent = (attrs: Record<string, string> = {}) => ({ tag: 'parent', attrs });
  const closed = parent({ default_membership_approval_mode: 'request_required' });
  const everyoneAdds = { tag: 'allow_non_admin_sub_group_creation', attrs: {} };
  const node = (id: string, ...content: any[]) => ({ tag: 'group', attrs: { id }, content });
  const result = (...content: any[]) => ({ tag: 'iq', attrs: { type: 'result' }, content });
  // What Baileys makes of a community: it never finds the approval.
  const metadata = { id: communityJid, subject: 'Vecinos', isCommunity: true, joinApprovalMode: false, participants: [] };

  /** A socket that receives these answers during any read, as Baileys raises them, and then ends it with `read`. */
  function communities(answers: any[], read: unknown = metadata) {
    const ws = new EventEmitter();
    const receive = async () => {
      for (const answer of answers) {
        ws.emit('CB:iq,type:result', answer);
        ws.emit(`CB:iq,,${answer.content[0]?.tag}`, answer);
      }
      return read;
    };
    const query = vi.fn(async (): Promise<any> => result());
    const client = {
      ws,
      query,
      communityMetadata: receive,
      communityFetchAllParticipating: receive,
      communityGetInviteInfo: receive,
      communityCreate: receive,
    };
    return { ws, query, service: new CommunityService({ client: () => client } as any) };
  }

  it.each([
    ['asks for approval, everyone adds groups', [closed, everyoneAdds], true, true],
    ['asks for approval, only administrators add groups', [closed], true, false],
    ['does not ask for approval', [parent({ default_membership_approval_mode: 'open' })], false, false],
    ['does not say whether it asks for approval', [parent()], null, false],
    [
      'the mode of the community wins over the one of the plain groups',
      [parent({ default_membership_approval_mode: 'open' })],
      false,
      false,
      true,
    ],
  ])('find: %s', async (_, content, joinApprovalMode, allowNonAdminSubGroupCreation, asBaileys = false) => {
    const read = { ...metadata, joinApprovalMode: asBaileys };
    const { service, ws } = communities([result(node('120363000000000001', ...content))], read);

    expect(await service.find(communityJid)).toEqual({ ...metadata, joinApprovalMode, allowNonAdminSubGroupCreation });
    expect(ws.eventNames()).toEqual([]);
  });

  it('does not take the answer about another community that crosses with this one', async () => {
    const own = result(node('120363000000000001', closed));
    const other = result(node('120363000000000009', parent(), everyoneAdds));

    const read = await communities([own, other]).service.find(communityJid);

    expect(read).toMatchObject({ joinApprovalMode: true, allowNonAdminSubGroupCreation: false });
  });

  it('does not lose the answer when the preview of an invite to the same community comes right after', async () => {
    const own = result(node('120363000000000001', closed, everyoneAdds));
    const preview = result(node('120363000000000001', parent({ num_sub_groups: '2' })));

    const read = await communities([own, preview]).service.find(communityJid);

    expect(read).toMatchObject({ joinApprovalMode: true, allowNonAdminSubGroupCreation: true });
  });

  it('leaves both empty when the answer was not seen', async () => {
    const read = await communities([]).service.find(communityJid);

    expect(read).toMatchObject({ joinApprovalMode: null, allowNonAdminSubGroupCreation: null });
  });

  it('fetchAll reads the other shape of the list too', async () => {
    const listed = { ...node('120363000000000001', closed, everyoneAdds), tag: 'community' };
    const { service } = communities([result({ tag: 'communities', attrs: {}, content: [listed] })], { a: metadata });

    expect(await service.fetchAll()).toMatchObject([{ joinApprovalMode: true, allowNonAdminSubGroupCreation: true }]);
  });

  it('fetchAll says the same as find of each community', async () => {
    const other = { ...metadata, id: '120363000000000009@g.us' };
    const groups = [node('120363000000000001', closed), node('120363000000000009', parent(), everyoneAdds)];
    const { service } = communities([result({ tag: 'groups', attrs: {}, content: groups })], { a: metadata, b: other });

    expect(await service.fetchAll()).toEqual([
      { ...metadata, joinApprovalMode: true, allowNonAdminSubGroupCreation: false },
      { ...other, joinApprovalMode: null, allowNonAdminSubGroupCreation: true },
    ]);
  });

  it.each([
    ['with the approval of a community', [closed, everyoneAdds], false, true, true],
    ['with the approval of a plain group', [parent({ num_sub_groups: '2' })], true, true, null],
    ['without either', [parent({ num_sub_groups: '2' })], false, null, null],
  ])('inviteInfo %s does not make up what the preview lacks', async (_, content, asBaileys, approval, creation) => {
    const read = { ...metadata, joinApprovalMode: asBaileys };
    const { service } = communities([result(node('120363000000000001', ...content))], read);

    const info = await service.inviteInfo('AbCdEfGhIjKlMnOpQrStUv');

    expect(info).toMatchObject({ joinApprovalMode: approval, allowNonAdminSubGroupCreation: creation });
  });

  it('inviteInfo leaves a plain group as it was', async () => {
    const group = { ...metadata, isCommunity: false };
    const { service } = communities([result(node('120363000000000001'))], group);

    expect(await service.inviteInfo('AbCdEfGhIjKlMnOpQrStUv')).toEqual(group);
  });

  it.each([
    ['', closed],
    [
      ', even if it counts its groups as a preview does',
      parent({ default_membership_approval_mode: 'request_required', num_sub_groups: '2' }),
    ],
  ])('create reads the community, not the short answer that comes first%s', async (_, whole) => {
    const { service } = communities([
      result(node('120363000000000001')),
      result(node('120363000000000001', whole, everyoneAdds)),
    ]);

    expect(await service.create({ subject: 'Vecinos' })).toEqual({
      created: true,
      community: { ...metadata, joinApprovalMode: true, allowNonAdminSubGroupCreation: true },
    });
  });

  it.each(['allow_non_admin_sub_group_creation', 'not_allow_non_admin_sub_group_creation'] as const)(
    'updateSetting asks for %s',
    async (action) => {
      const { service, query } = communities([]);

      expect(await service.updateSetting({ communityJid, action })).toEqual({ update: 'success' });
      expect(query.mock.calls).toEqual([
        [
          {
            tag: 'iq',
            attrs: { to: communityJid, type: 'set', xmlns: 'w:g2' },
            content: [{ tag: action, attrs: {} }],
          },
        ],
      ]);
    },
  );

  it.each([
    ['of the community', { tag: 'group', attrs: { jid: communityJid, error: '405' } }],
    ['of the setting', { tag: 'not_allow_non_admin_sub_group_creation', attrs: { error: '405' } }],
    [
      'inside the setting',
      {
        tag: 'not_allow_non_admin_sub_group_creation',
        attrs: {},
        content: [{ tag: 'error', attrs: { code: '405', text: 'not-allowed' } }],
      },
    ],
  ])('updateSetting returns the refusal %s in an accepted answer', async (_, refused) => {
    const { service, query } = communities([]);
    query.mockResolvedValue(result(refused));

    const change = service.updateSetting({ communityJid, action: 'not_allow_non_admin_sub_group_creation' });

    await expect(change).rejects.toMatchObject({ status: 400, message: ['Error updating setting', { code: 405 }] });
  });

  it('updateSetting gives up after 15 seconds, asking once', async () => {
    vi.useFakeTimers();
    const { service, query } = communities([]);
    query.mockReturnValue(new Promise(() => {}));
    const settled = vi.fn();
    service.updateSetting({ communityJid, action: 'allow_non_admin_sub_group_creation' }).catch(settled);

    await vi.advanceTimersByTimeAsync(14_999);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    expect(settled.mock.calls[0][0]).toMatchObject({ status: 504, message: [expect.any(String), { outcomeUnknown: true }] });
    expect(query).toHaveBeenCalledTimes(1);
  });

  it.each([
    ...(['announcement', 'not_announcement', 'locked', 'unlocked'] as const).map(
      (action) =>
        [action, '/group/updateSetting', (s: CommunityService) => s.updateSetting({ communityJid, action })] as const,
    ),
    ['updateMemberAddMode', '/group/updateMemberAddMode', (s: CommunityService) => s.updateMemberAddMode()] as const,
    ['updateJoinApproval', '/group/updateJoinApproval', (s: CommunityService) => s.updateJoinApproval()] as const,
  ])('%s is refused at once, saying what to use, without a connection', async (_, instead, change) => {
    const client = vi.fn();

    await expect(change(new CommunityService({ client } as any))).rejects.toMatchObject({
      status: 400,
      message: [expect.stringContaining(instead)],
    });
    expect(client).not.toHaveBeenCalled();
  });
});

describe('taking people out of a community', () => {
  const communityJid = '120363000000000001@g.us';
  const change = async (action: 'add' | 'remove') => {
    const steps: unknown[] = [];
    const client = {
      communityParticipantsUpdate: async (_: string, people: string[]) => {
        steps.push('WhatsApp');
        return people.map((jid) => ({ jid, status: '200' }));
      },
    };
    const turnedAway = async (...told: unknown[]) => void steps.push(told);
    const service = new CommunityService({ client: () => client, turnedAway } as any);
    await service.updateParticipants({ communityJid, action, participants: ['15550100001', '100000000000002@lid'] });
    return steps;
  };

  it('tells the rules to join before asking WhatsApp, so that they do not let them in again', async () => {
    const people = [
      { lid: null, phone: '15550100001@s.whatsapp.net' },
      { lid: '100000000000002@lid', phone: null },
    ];

    // It takes them out of its groups too, and which those are is not known here.
    expect(await change('remove')).toEqual([[null, people], 'WhatsApp']);
  });

  it('says nothing to them when it adds people', async () => {
    expect(await change('add')).toEqual(['WhatsApp']);
  });
});

describe('what reaches client.sendMessage', () => {
  const extras = (client: unknown) =>
    new ExtrasService({
      client: () => client,
      recordSent: async (message: any) => message,
      whatsappNumber: async () => [{ jid: '34600000001@s.whatsapp.net', exists: true }],
    } as any);
  const accepted = { tag: 'ack', attrs: {} };
  const key = { id: 'ABC', remoteJid: '34600000001@s.whatsapp.net', fromMe: true };

  it.each([
    [{ action: 'pin', duration: '24h' }, { pin: key, type: 1, time: 86400 }],
    [{ action: 'pin' }, { pin: key, type: 1, time: 604800 }],
    [{ action: 'pin', duration: '30d' }, { pin: key, type: 1, time: 2592000 }],
    [{ action: 'unpin' }, { pin: key, type: 2 }],
  ])('%o', async (request, content) => {
    const socket = fakeSocket(accepted);
    await extras(socket).pinMessage({ key, ...request } as any);
    expect(socket.sendMessage.mock.calls[0].slice(0, 2)).toEqual([key.remoteJid, content]);
  });

  const video = { mediatype: 'video' as const, media: Buffer.from('\0\0\0\x18ftypmp42').toString('base64') };

  it('announces how many photos and videos the album has', async () => {
    const socket = fakeSocket(accepted);
    await extras(socket).sendAlbum({ number: '34600000001', medias: [video, video] });
    expect(socket.sendMessage.mock.calls[0][1]).toEqual({ album: { expectedImageCount: 0, expectedVideoCount: 2 } });
  });

  it('stops the album at the first answer that does not come', async () => {
    vi.useFakeTimers();
    const socket = fakeSocket();
    const result = extras(socket).sendAlbum({ number: '34600000001', medias: [video, video] }).catch((error) => error);
    await vi.advanceTimersByTimeAsync(60_000);

    expect(await result).toMatchObject({
      status: 504,
      message: [expect.any(String), { outcomeUnknown: true }, { album: { fromMe: true } }],
    });
    expect(socket.sendMessage).toHaveBeenCalledTimes(1);
  });
});

describe('featureOf', () => {
  const lookup = (instance: unknown) => featureOf({ waInstances: { one: instance } } as any, 'one', 'communities');
  const thrown = (action: () => unknown) => {
    try {
      action();
    } catch (error) {
      return error;
    }
  };

  it('answers 400 on a channel without these functions and 404 without instance', () => {
    expect(thrown(() => lookup({}))).toMatchObject({ status: 400 });
    expect(thrown(() => lookup(undefined))).toMatchObject({ status: 404 });
  });
});
