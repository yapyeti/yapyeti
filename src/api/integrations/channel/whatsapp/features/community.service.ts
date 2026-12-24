import {
  CommunityAcceptPrivateInviteDto,
  CommunityCreateDto,
  CommunityCreateGroupDto,
  CommunityDescriptionDto,
  CommunityEphemeralDto,
  CommunityGroupDto,
  CommunityJoinRequestsDto,
  CommunityParticipantsDto,
  CommunityRevokePrivateInviteDto,
  CommunitySettingDto,
  CommunitySubjectDto,
} from '@api/dto/community.dto';
import { BadRequestException, NotFoundException } from '@exceptions';
import { Boom } from '@hapi/boom';
import { answeredInTime } from '@utils/answeredInTime';
import { createJid } from '@utils/createJid';
import {
  BinaryNode,
  getBinaryNodeChild,
  getBinaryNodeChildren,
  GroupMetadata,
  jidNormalizedUser,
  WASocket,
} from 'baileys';

import { ANSWER_TIMEOUT_MS, WhatsAppFeature } from './whatsapp.feature';

const NOT_READ_BACK =
  'WhatsApp accepted the request but the new group could not be read back. It probably exists: check before creating it again.';

const DEACTIVATE_INSTEAD = 'To end it, deactivate it with DELETE /community/deactivate, which is permanent.';

const ONLY_ADMINS_EDIT = 'In a community only the administrators edit its details, always.';

const WHO_ADDS_GROUPS =
  'To choose who adds groups, use POST /community/updateSetting with "not_allow_non_admin_sub_group_creation" (only administrators) or "allow_non_admin_sub_group_creation" (everyone).';

/** Who gets in and who adds groups. null: WhatsApp did not say it. */
export type CommunityAccess = {
  joinApprovalMode: boolean | null;
  allowNonAdminSubGroupCreation: boolean | null;
};

export type CommunityMetadata = Omit<GroupMetadata, 'joinApprovalMode'> & Partial<CommunityAccess>;

/**
 * Baileys looks for the approval where plain groups have it. A community has it in an attribute of `parent`, and
 * who can add groups in a child that Baileys does not read. The preview of an invite does not carry that child.
 */
export function withCommunityAccess(
  metadata: GroupMetadata,
  node: BinaryNode | undefined,
  isPreview = false,
): CommunityMetadata {
  if (!metadata.isCommunity) return metadata;

  const approval = node && getBinaryNodeChild(node, 'parent')?.attrs.default_membership_approval_mode;
  const everyoneAdds = !!node && !!getBinaryNodeChild(node, 'allow_non_admin_sub_group_creation');
  return {
    ...metadata,
    joinApprovalMode: approval ? approval === 'request_required' : metadata.joinApprovalMode || null,
    allowNonAdminSubGroupCreation: everyoneAdds || (node && !isPreview ? false : null),
  };
}

/** The groups and communities of an answer, by id. */
function groupNodes(answer: BinaryNode): [string, BinaryNode][] {
  const lists = ['groups', 'communities'].map((tag) => getBinaryNodeChild(answer, tag)).filter(Boolean);
  return [answer, ...lists]
    .flatMap((node) => [...getBinaryNodeChildren(node, 'group'), ...getBinaryNodeChildren(node, 'community')])
    .filter(({ attrs }) => attrs.id)
    .map((node) => [node.attrs.id.split('@')[0], node]);
}

// WhatsApp can accept a request and refuse the group or person inside the answer, which Baileys does not report.
export function hiddenRefusal(node: BinaryNode, jid: string): Boom | undefined {
  const { id, error, text } = node.attrs ?? {};
  if (error && (node.attrs.jid === jid || id === jid || `${id}@g.us` === jid)) {
    return new Boom(text || 'WhatsApp refused the change', { data: Number(error) });
  }
  if (!Array.isArray(node.content)) return undefined;
  for (const child of node.content) {
    const refusal = hiddenRefusal(child, jid);
    if (refusal) return refusal;
  }
}

function isOwn(user: WASocket['user'], ...jids: (string | undefined)[]): boolean {
  const own = [user?.id, user?.lid].filter(Boolean).map(jidNormalizedUser);
  return jids.some((jid) => !!jid && own.includes(jidNormalizedUser(jid)));
}

/** Only if WhatsApp says so. The creator is not enough: they can hand the community over. */
export function ownsCommunity(user: WASocket['user'], { participants }: GroupMetadata): boolean {
  return participants.some(
    ({ id, phoneNumber, lid, admin }) => admin === 'superadmin' && isOwn(user, id, phoneNumber, lid),
  );
}

export class CommunityService extends WhatsAppFeature {
  public create({ subject, description }: CommunityCreateDto) {
    return this.run('Error creating community', async (client) => {
      const { result, access } = await this.readAccess(client, () =>
        client.communityCreate(subject, description ?? ''),
      );
      const community = result && access(result);
      return { created: true, community, ...(community ? {} : { warning: NOT_READ_BACK }) };
    });
  }

  public find(communityJid: string) {
    return this.run('Error fetching community', async (client) => {
      const { result, access } = await this.readAccess(client, () => client.communityMetadata(communityJid));
      if (!result.isCommunity) this.rejectPlainGroup(result);
      return access(result);
    });
  }

  public fetchAll() {
    return this.run('Error fetching communities', async (client) => {
      const { result, access } = await this.readAccess(client, () => client.communityFetchAllParticipating());
      return Object.values(result).map((community) => access(community));
    });
  }

  public linkedGroups(jid: string) {
    return this.run('Error fetching linked groups', async (client) => {
      const metadata = await client.communityMetadata(jid);
      // Baileys answers isCommunity for any group without a parent, a plain group included.
      if (!metadata.isCommunity && !metadata.linkedParent) this.rejectPlainGroup(metadata);
      return await client.communityFetchLinkedGroups(jid);
    });
  }

  public linkGroup(data: CommunityGroupDto) {
    return this.changeLink('links', 'Error linking group', data);
  }

  public unlinkGroup(data: CommunityGroupDto) {
    return this.changeLink('unlink', 'Error unlinking group', data);
  }

  public createGroup({ communityJid, subject, participants = [] }: CommunityCreateGroupDto) {
    return this.run('Error creating group in the community', async (client) => {
      const jids = await this.existingJids(participants);
      const group = await client.communityCreateGroup(subject, jids, communityJid);
      if (!group) return { created: true, group, warning: NOT_READ_BACK };

      const members = new Set(group.participants.flatMap(({ id, phoneNumber, lid }) => [id, phoneNumber, lid]));
      return { created: true, group, notAdded: jids.filter((jid) => !members.has(jid)) };
    });
  }

  public inviteCode(communityJid: string) {
    return this.run('Error fetching the invite code', async (client) =>
      this.inviteLink(await client.communityInviteCode(communityJid)),
    );
  }

  public revokeInviteCode(communityJid: string) {
    return this.run('Error revoking the invite code', async (client) =>
      this.inviteLink(await client.communityRevokeInvite(communityJid)),
    );
  }

  public inviteInfo(inviteCode: string) {
    return this.run('Error fetching the invite', async (client) => {
      const { result, access } = await this.readAccess(client, () => client.communityGetInviteInfo(inviteCode));
      return access(result, true);
    });
  }

  /** If the community asks for approval, as those created here do, this only sends the request to join. */
  public acceptInvite(inviteCode: string) {
    return this.run('Error accepting the invite', async (client) => ({
      requested: true,
      communityJid: (await client.communityAcceptInvite(inviteCode)) ?? null,
    }));
  }

  public acceptPrivateInvite(data: CommunityAcceptPrivateInviteDto) {
    const { communityJid, inviteCode, inviteExpiration, inviter } = data;
    return this.run('Error accepting the invite', async (client) => {
      const invite = { groupJid: communityJid, inviteCode, inviteExpiration };
      return { requested: true, communityJid: await client.communityAcceptInviteV4(createJid(inviter), invite) };
    });
  }

  public revokePrivateInvite({ communityJid, participant }: CommunityRevokePrivateInviteDto) {
    const person = createJid(participant);
    return this.run('Error revoking the invite', async (client) => {
      await this.rejectHidden(client, 'revoke', person, () => client.communityRevokeInviteV4(communityJid, person));
      return { revoked: true };
    });
  }

  public async participants(communityJid: string) {
    return { participants: (await this.find(communityJid)).participants };
  }

  /** `remove` also takes the person out of the groups linked to the community. */
  public updateParticipants({ communityJid, action, participants }: CommunityParticipantsDto) {
    return this.run('Error updating participants', async (client) => {
      const result = await client.communityParticipantsUpdate(communityJid, participants.map(createJid), action);
      return { participants: result.map(({ jid, status }) => ({ jid, status })) };
    });
  }

  public joinRequests(communityJid: string) {
    return this.run('Error fetching join requests', async (client) => ({
      requests: await client.communityRequestParticipantsList(communityJid),
    }));
  }

  public updateJoinRequests({ communityJid, action, participants }: CommunityJoinRequestsDto) {
    return this.run('Error updating join requests', async (client) => ({
      participants: await client.communityRequestParticipantsUpdate(communityJid, participants.map(createJid), action),
    }));
  }

  public updateSubject({ communityJid, subject }: CommunitySubjectDto) {
    return this.update('Error updating subject', (client) => client.communityUpdateSubject(communityJid, subject));
  }

  public updateDescription({ communityJid, description }: CommunityDescriptionDto) {
    return this.update('Error updating description', (client) =>
      client.communityUpdateDescription(communityJid, description),
    );
  }

  /** Only who can add groups: WhatsApp refuses the settings of the plain groups in a community. */
  public async updateSetting({ communityJid, action }: CommunitySettingDto) {
    if (action !== 'allow_non_admin_sub_group_creation' && action !== 'not_allow_non_admin_sub_group_creation') {
      throw new BadRequestException(
        `A community has no "${action}" setting. ${ONLY_ADMINS_EDIT} For one of its groups, except the announcements one, use POST /group/updateSetting. ${WHO_ADDS_GROUPS}`,
      );
    }

    return this.update('Error updating setting', (client) => this.change(client, communityJid, action));
  }

  public async updateMemberAddMode(): Promise<never> {
    throw new BadRequestException(
      `A community has no setting for who adds people. For one of its groups, use POST /group/updateMemberAddMode. ${WHO_ADDS_GROUPS}`,
    );
  }

  public async updateJoinApproval(): Promise<never> {
    throw new BadRequestException(
      'The approval of a community is set when it is created: WhatsApp has no known way to change it. GET /community/find says whether it asks for it. For one of its groups, use POST /group/updateJoinApproval.',
    );
  }

  public toggleEphemeral({ communityJid, expiration }: CommunityEphemeralDto) {
    return this.update('Error updating disappearing messages', (client) =>
      client.communityToggleEphemeral(communityJid, expiration),
    );
  }

  public leave(communityJid: string) {
    const action = 'Error leaving community';
    return this.run(action, async (client) => {
      const metadata = await this.communityToEnd(action, client, communityJid);
      const { participants, owner, ownerPn } = metadata;
      const ownerIsListed = participants.some(({ admin }) => admin === 'superadmin');
      // WhatsApp does not answer the owner, so this is said before asking.
      if (ownsCommunity(client.user, metadata) || (!ownerIsListed && isOwn(client.user, owner, ownerPn))) {
        throw new BadRequestException(`The owner of a community cannot leave it. ${DEACTIVATE_INSTEAD}`);
      }

      await this.rejectHidden(client, 'leave', communityJid, () =>
        answeredInTime(
          client.communityLeave(communityJid),
          ANSWER_TIMEOUT_MS,
          `WhatsApp did not answer in time: check whether you left. The owner cannot leave. ${DEACTIVATE_INSTEAD}`,
        ),
      );
      return { communityJid, leave: true };
    });
  }

  /** Permanent. Nothing is sent unless WhatsApp says that this is a community and this account owns it. */
  public deactivate(communityJid: string) {
    const action = 'Error deactivating community';
    return this.run(action, async (client) => {
      if (!ownsCommunity(client.user, await this.communityToEnd(action, client, communityJid))) {
        throw new BadRequestException('Only the owner of the community can deactivate it');
      }

      this.assertStillWanted();
      await this.change(client, communityJid, 'delete_parent');
      return { communityJid, deactivated: await this.isGone(client.communityMetadata(communityJid)) };
    });
  }

  private async communityToEnd(action: string, client: WASocket, communityJid: string) {
    const metadata = await this.readBefore(action, client.communityMetadata(communityJid));
    if (metadata.id !== communityJid) throw new BadRequestException('WhatsApp answered about another community');
    if (!metadata.isCommunity) this.rejectPlainGroup(metadata);
    return metadata;
  }

  /** For the changes Baileys has no function for. Fails too if the refusal comes inside an accepted answer. */
  private async change(client: WASocket, communityJid: string, tag: string) {
    const request: Promise<BinaryNode> = client.query({
      tag: 'iq',
      attrs: { to: communityJid, type: 'set', xmlns: 'w:g2' },
      content: [{ tag, attrs: {} }],
    });
    const answer = await answeredInTime(request, ANSWER_TIMEOUT_MS);
    const result = getBinaryNodeChild(answer, tag);
    const nested = result && getBinaryNodeChild(result, 'error');
    const code = result?.attrs.error ?? nested?.attrs.code;
    if (code) throw new Boom(nested?.attrs.text || 'WhatsApp refused the change', { data: Number(code) });
    const refusal = hiddenRefusal(answer, communityJid);
    if (refusal) throw refusal;
  }

  /** Runs a read of Baileys, keeping what WhatsApp answered to complete it: see withCommunityAccess. */
  private async readAccess<T>(client: WASocket, read: () => Promise<T>) {
    const answered = new Map<string, BinaryNode>();
    const event = 'CB:iq,type:result';
    // Other answers may cross with this one. The last one counts, because creating ends by reading the community,
    // but the preview of an invite, which says less, never replaces another that describes the community.
    const keep = (answer: BinaryNode) => {
      for (const [id, node] of groupNodes(answer)) {
        const known = answered.get(id);
        const isPreview = !!getBinaryNodeChild(node, 'parent')?.attrs.num_sub_groups;
        if (!isPreview || !known || !getBinaryNodeChild(known, 'parent')) answered.set(id, node);
      }
    };

    client.ws.on(event, keep);
    try {
      const result = await read();
      const access = (metadata: GroupMetadata, isPreview?: boolean) =>
        withCommunityAccess(metadata, answered.get(metadata.id.split('@')[0]), isPreview);
      return { result, access };
    } finally {
      client.ws.off(event, keep);
    }
  }

  private async changeLink(
    answerTag: 'links' | 'unlink',
    action: string,
    { communityJid, groupJid }: CommunityGroupDto,
  ) {
    return this.run(action, async (client) => {
      await this.rejectHidden(client, answerTag, groupJid, () =>
        answerTag === 'links'
          ? client.communityLinkGroup(groupJid, communityJid)
          : client.communityUnlinkGroup(groupJid, communityJid),
      );

      // Read once, never retried. null: WhatsApp accepted the change but the group could not be read.
      const linked = await client.groupMetadata(groupJid).then(
        ({ linkedParent }) => linkedParent === communityJid,
        (): null => null,
      );
      return { communityJid, groupJid, linked };
    });
  }

  /** Runs a change whose answer Baileys discards, reading in it whether `jid` was refused. */
  private async rejectHidden(client: WASocket, answerTag: string, jid: string, change: () => Promise<unknown>) {
    let refusal: Boom | undefined;
    const readAnswer = (node: BinaryNode) => void (refusal ??= hiddenRefusal(node, jid));
    const event = `CB:iq,,${answerTag}`;

    client.ws.on(event, readAnswer);
    try {
      await change();
    } finally {
      client.ws.off(event, readAnswer);
    }
    if (refusal) throw refusal;
  }

  private async existingJids(participants: string[]): Promise<string[]> {
    if (!participants.length) return [];

    const found = await this.deps.whatsappNumber({ numbers: participants });
    const missing = found.filter(({ exists }) => !exists).map(({ number }) => number);
    if (missing.length) throw new BadRequestException('These numbers are not on WhatsApp', missing);

    return [...new Set(found.map(({ jid }) => jid))];
  }

  private inviteLink(inviteCode?: string) {
    if (!inviteCode) throw new NotFoundException('WhatsApp returned no invite code');
    return { inviteUrl: `https://chat.whatsapp.com/${inviteCode}`, inviteCode };
  }

  private rejectPlainGroup({ id, linkedParent }: GroupMetadata): never {
    const message = linkedParent ? `${id} is a group of the community ${linkedParent}` : `${id} is not a community`;
    throw new BadRequestException(message);
  }
}
