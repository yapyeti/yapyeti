// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { afterEach, describe, expect, it, vi } from 'vitest';

// The channel services and server.module import each other; the module is not needed here.
vi.mock('@api/server.module', () => ({ chatbotController: { emit: vi.fn() } }));

// The numbers already seen are kept in the database, which these cases do without.
vi.hoisted(() => (process.env.DATABASE_SAVE_IS_ON_WHATSAPP = 'false'));

import { BaileysStartupService } from '@api/integrations/channel/whatsapp/whatsapp.baileys.service';
import { CacheService } from '@api/services/cache.service';

const groupJid = ['1203630', '00000001'].join('') + '@g.us';

function fakeService() {
  const service = Object.create(BaileysStartupService.prototype);
  Object.assign(service, {
    instance: { name: 'baileys-test', wuid: ['5511', '900000000'].join('') + '@s.whatsapp.net' },
    instanceId: 'instance-id',
    logger: { log: vi.fn(), error: vi.fn(), verbose: vi.fn(), warn: vi.fn(), info: vi.fn() },
    client: {},
    prismaRepository: { contact: { findMany: vi.fn(async () => []) } },
  });
  return service;
}

describe('BaileysStartupService.whatsappNumber for groups', () => {
  it('reads the group from the metadata cache instead of querying WhatsApp again', async () => {
    const service = fakeService();
    service.getGroupMetadataCache = vi.fn(async () => ({ id: groupJid, subject: 'Equipe' }));
    service.findGroup = vi.fn(async () => ({ id: groupJid, subject: 'Equipe' }));

    const result = await service.whatsappNumber({ numbers: [groupJid] });

    expect(service.getGroupMetadataCache).toHaveBeenCalledWith(groupJid);
    expect(service.findGroup).not.toHaveBeenCalled();
    expect(result).toEqual([expect.objectContaining({ jid: groupJid, exists: true, name: 'Equipe' })]);
  });

  it('reports a group missing from WhatsApp as not existing', async () => {
    const service = fakeService();
    service.getGroupMetadataCache = vi.fn(async () => null);
    service.findGroup = vi.fn(async () => null);

    const result = await service.whatsappNumber({ numbers: [groupJid] });

    expect(result).toEqual([expect.objectContaining({ jid: groupJid, exists: false })]);
  });
});

describe('BaileysStartupService and what the requests to join need', () => {
  const pair = { lid: '100000000000002@lid', pn: '15550100001@s.whatsapp.net' };

  function serviceKnowing(lid: string | null) {
    const service = fakeService();
    const done: string[] = [];
    service.client.signalRepository = {
      lidMapping: {
        getLIDForPN: async () => lid,
        storeLIDPNMappings: vi.fn(async () => void done.push('stored')),
      },
      migrateSession: vi.fn(async () => void done.push('moved')),
    };
    return { service, done };
  }

  it('moves the session of a phone to its LID when it learns it, as Baileys does with a message', async () => {
    const { service, done } = serviceKnowing(null);
    await service.rememberAddresses([pair]);
    expect(done).toEqual(['stored', 'moved']);
    expect(service.client.signalRepository.migrateSession).toHaveBeenCalledWith(pair.pn, pair.lid);
  });

  it('leaves alone what it already knew', async () => {
    const { service, done } = serviceKnowing(pair.lid);
    await service.rememberAddresses([pair]);
    expect(done).toEqual([]);
  });

  it('gives what is stored of a group only when it is not older than asked', async () => {
    const service = fakeService();
    service.keepsGroupMetadata = () => true;
    const data = { id: groupJid, addressingMode: 'pn' };
    vi.spyOn(CacheService.prototype, 'get').mockResolvedValue({ timestamp: Date.now() - 2 * 60 * 60 * 1000, data });

    expect(await service.groupAtHand(groupJid)).toEqual(data);
    expect(await service.groupAtHand(groupJid, 60 * 60 * 1000)).toBeUndefined();
  });
});

describe('BaileysStartupService and the rules to join', () => {
  const phone = '15550100001@s.whatsapp.net';

  it('tells them who is taken out with the API, before asking WhatsApp, which may not answer', async () => {
    const service = fakeService();
    const done: unknown[] = [];
    service.featureDependencies = { turnedAway: async (...about: unknown[]) => void done.push(about) };
    service.client.groupParticipantsUpdate = async (_group: string, _people: string[], action: string) => {
      done.push(action);
      throw new Error('Timed Out');
    };
    const update = { groupJid, participants: ['15550100001', '100000000000002@lid'] };
    await expect(service.updateGParticipant({ ...update, action: 'remove' })).rejects.toBeDefined();
    await expect(service.updateGParticipant({ ...update, action: 'demote' })).rejects.toBeDefined();
    expect(done).toEqual([
      [
        groupJid,
        [
          { lid: null, phone },
          { lid: '100000000000002@lid', phone: null },
        ],
      ],
      'remove',
      'demote',
    ]);
  });

  it('tells them who is turned away also with the groups ignored, in the order in which it came', async () => {
    const service = fakeService();
    const done: unknown[] = [];
    service.featureDependencies = { turnedAway: async (...about: unknown[]) => void done.push(about) };
    service.eventProcessingQueue = Promise.resolve().then(() => void done.push('what came before'));
    service.findSettings = async () => ({ groupsIgnore: true });
    service.joinRules = { consider: vi.fn() };
    const participant = { tag: 'participant', attrs: { jid: '100000000000002@lid', phone_number: phone } };
    const rejection = {
      tag: 'notification',
      attrs: { from: groupJid, type: 'w:gp2', participant: '100000000000009@lid' },
      content: [{ tag: 'revoked_membership_requests', attrs: {}, content: [participant] }],
    };
    service.announceJoinRequests(rejection);
    service.keepOutTurnedAway(rejection);
    await service.eventProcessingQueue;
    expect(done).toEqual(['what came before', [groupJid, [{ lid: '100000000000002@lid', phone }]]]);
    expect(service.joinRules.consider).not.toHaveBeenCalled();
  });

  it('knows when WhatsApp has sent all that it kept during a disconnection, and it has been read', async () => {
    const service = fakeService();
    let says: (events: object) => Promise<void>;
    service.client.ev = { process: (listener: typeof says) => (says = listener) };
    service.connectionUpdate = vi.fn(async () => undefined);
    service.hasReceivedPending = false;
    service.eventProcessingQueue = Promise.resolve();
    service.eventHandler();
    const update = (state: object) => says({ 'connection.update': state });

    await update({ connection: 'open' });
    expect(await service.hasReadAll()).toBe(false);
    await update({ receivedPendingNotifications: true });
    expect(await service.hasReadAll()).toBe(true);

    let finish: () => void;
    service.eventProcessingQueue = new Promise<void>((resolve) => (finish = resolve));
    const isRead = vi.fn();
    const asked = service.hasReadAll().then(isRead);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(isRead).not.toHaveBeenCalled();
    finish();
    await asked;
    expect(isRead).toHaveBeenCalledWith(true);

    // It drops while it reads what had come.
    service.eventProcessingQueue = new Promise<void>((resolve) => (finish = resolve));
    const dropped = service.hasReadAll();
    await update({ connection: 'connecting', receivedPendingNotifications: false });
    finish();
    expect(await dropped).toBe(false);
  });

  it.each(['stopReconnecting', 'leave'])('stops them with the instance: %s', async (stop) => {
    const service = fakeService();
    const halt = vi.fn();
    const end = vi.fn();
    Object.assign(service, {
      joinRules: { halt, end },
      messageProcessor: { onDestroy: vi.fn() },
      voip: { detach: vi.fn() },
      client: { ev: { flush: vi.fn() }, end: vi.fn() },
    });
    await service[stop]();
    expect(halt).toHaveBeenCalledTimes(1);
    // Only the server that stops waits for them: whoever deletes the instance does not need what they say.
    expect(end).toHaveBeenCalledTimes(stop === 'leave' ? 1 : 0);
  });
});

describe('BaileysStartupService.updateGParticipant', () => {
  const blocked = ['5511', '900000002'].join('') + '@s.whatsapp.net';
  const added = ['5511', '900000003'].join('') + '@s.whatsapp.net';

  // groupParticipantsUpdate result when the first number only accepts invites from contacts.
  function addResult(addRequest: object | null) {
    return [
      {
        status: '403',
        jid: blocked,
        content: {
          tag: 'participant',
          attrs: { jid: blocked, error: '403' },
          content: addRequest ? [{ tag: 'add_request', attrs: addRequest }] : undefined,
        },
      },
      { status: '200', jid: added, content: { tag: 'participant', attrs: { jid: added } } },
    ];
  }

  function serviceWith(result: object[]) {
    const service = fakeService();
    service.client = {
      groupParticipantsUpdate: vi.fn(async () => result),
      groupMetadata: vi.fn(async () => ({ id: groupJid, subject: 'Equipe' })),
    };
    service.sendMessageWithTyping = vi.fn(async () => ({}));
    return service;
  }

  it('sends a private invite to a participant whose add was blocked', async () => {
    const service = serviceWith(addResult({ code: 'INVITECODE', expiration: '1767225600' }));

    const { updateParticipants } = await service.updateGParticipant({
      groupJid,
      action: 'add',
      participants: [blocked, added],
      inviteOnAddFailure: true,
      inviteCaption: 'Entre no grupo',
    });

    // Sent like any other message, so it is stored, emitted as SEND_MESSAGE and mirrored to Chatwoot.
    expect(service.sendMessageWithTyping).toHaveBeenCalledTimes(1);
    expect(service.sendMessageWithTyping).toHaveBeenCalledWith(blocked, {
      groupInviteMessage: {
        groupJid,
        inviteCode: 'INVITECODE',
        inviteExpiration: 1767225600,
        groupName: 'Equipe',
        caption: 'Entre no grupo',
      },
    });
    expect(updateParticipants[0].invite).toEqual({ sent: true, code: 'INVITECODE', expiration: '1767225600' });
    expect(updateParticipants[1].invite).toBeUndefined();
  });

  it('reports the invite as not sent when WhatsApp returns no add_request', async () => {
    const service = serviceWith(addResult(null));

    const { updateParticipants } = await service.updateGParticipant({
      groupJid,
      action: 'add',
      participants: [blocked, added],
      inviteOnAddFailure: true,
    });

    expect(service.sendMessageWithTyping).not.toHaveBeenCalled();
    expect(updateParticipants[0].invite).toEqual({ sent: false, reason: 'missing_add_request' });
  });

  it('reports the invite as not sent when sending it fails', async () => {
    const service = serviceWith(addResult({ code: 'INVITECODE', expiration: '1767225600' }));
    service.sendMessageWithTyping.mockRejectedValueOnce(new Error('send failed'));

    const { updateParticipants } = await service.updateGParticipant({
      groupJid,
      action: 'add',
      participants: [blocked, added],
      inviteOnAddFailure: true,
    });

    expect(updateParticipants[0].invite).toEqual({ sent: false, reason: 'send_failed' });
  });

  it('keeps the plain add when inviteOnAddFailure is not set', async () => {
    const service = serviceWith(addResult({ code: 'INVITECODE', expiration: '1767225600' }));

    const { updateParticipants } = await service.updateGParticipant({
      groupJid,
      action: 'add',
      participants: [blocked, added],
    });

    expect(service.sendMessageWithTyping).not.toHaveBeenCalled();
    expect(service.client.groupMetadata).not.toHaveBeenCalled();
    expect(updateParticipants[0].invite).toBeUndefined();
  });
});

describe('group metadata cache after the instance leaves a group', () => {
  const ownNumber = ['5511', '900000000'].join('');
  const ownLid = ['1987', '00000000'].join('');
  const other = ['5511', '900000003'].join('') + '@s.whatsapp.net';

  afterEach(() => vi.restoreAllMocks());

  function serviceWithCache() {
    const cacheDelete = vi.spyOn(CacheService.prototype, 'delete').mockResolvedValue(undefined);
    const service = fakeService();
    service.client = {
      user: { id: `${ownNumber}:12@s.whatsapp.net`, lid: `${ownLid}:12@lid` },
      groupLeave: vi.fn(async () => undefined),
    };
    service.updateGroupMetadataCache = vi.fn(async () => null);
    return { service, cacheDelete };
  }

  it('drops the group when the instance is removed by phone number', async () => {
    const { service, cacheDelete } = serviceWithCache();

    await service.syncGroupMetadataCache({
      id: groupJid,
      participants: [`${ownNumber}@s.whatsapp.net`],
      action: 'remove',
    });

    expect(cacheDelete).toHaveBeenCalledWith(`instance-id:${groupJid}`);
    expect(service.updateGroupMetadataCache).not.toHaveBeenCalled();
  });

  it('drops the group when the instance is removed by LID', async () => {
    const { service, cacheDelete } = serviceWithCache();

    await service.syncGroupMetadataCache({ id: groupJid, participants: [{ id: `${ownLid}@lid` }], action: 'remove' });

    expect(cacheDelete).toHaveBeenCalledWith(`instance-id:${groupJid}`);
  });

  it('refreshes the group when someone else is removed', async () => {
    const { service, cacheDelete } = serviceWithCache();

    await service.syncGroupMetadataCache({ id: groupJid, participants: [{ id: other }], action: 'remove' });

    expect(cacheDelete).not.toHaveBeenCalled();
    expect(service.updateGroupMetadataCache).toHaveBeenCalledWith(groupJid);
  });

  it('refreshes the group when the instance is added back', async () => {
    const { service, cacheDelete } = serviceWithCache();

    await service.syncGroupMetadataCache({
      id: groupJid,
      participants: [`${ownNumber}@s.whatsapp.net`],
      action: 'add',
    });

    expect(cacheDelete).not.toHaveBeenCalled();
    expect(service.updateGroupMetadataCache).toHaveBeenCalledWith(groupJid);
  });

  it('drops the group after leaving it through the API', async () => {
    const { service, cacheDelete } = serviceWithCache();

    await expect(service.leaveGroup({ groupJid })).resolves.toEqual({ groupJid, leave: true });

    expect(cacheDelete).toHaveBeenCalledWith(`instance-id:${groupJid}`);
  });
});

describe('BaileysStartupService.acceptInviteCode', () => {
  it.each([
    ['joins the group', groupJid, { accepted: true, groupJid }],
    ['says that an administrator has to accept it', undefined, { accepted: true, waitingForApproval: true }],
  ])('%s', async (_, jid, answer) => {
    const service = fakeService();
    service.client = { groupAcceptInvite: vi.fn(async () => jid) };
    expect(await service.acceptInviteCode({ inviteCode: 'AbCdEfGhIjKlMnOpQrStUv' })).toEqual(answer);
  });
});

describe('BaileysStartupService.sendPresence', () => {
  it('to a number without WhatsApp says which one, and not in the log', async () => {
    const service = fakeService();
    const unknown = { exists: false, jid: '15550100001@s.whatsapp.net', number: '15550100001' };
    Object.assign(service, { isPaced: async () => false, whatsappNumber: async () => [unknown] });
    await expect(service.sendPresence({ number: '15550100001', presence: 'composing', delay: 1 })).rejects.toEqual({
      status: 400,
      error: 'Bad Request',
      message: [unknown],
    });
    expect(service.logger.error).not.toHaveBeenCalled();
  });
});
