import { JSONSchema7Definition } from 'json-schema';

import { groupId, inviteCode, oneOf, people, person, schema } from './common.schema';

const communityJid = groupId('communityJid');
const subject: JSONSchema7Definition = {
  type: 'string',
  pattern: '\\S',
  maxLength: 100,
  description: '"subject" must have between 1 and 100 characters',
};
const description: JSONSchema7Definition = {
  type: 'string',
  maxLength: 2048,
  description: '"description" must have at most 2048 characters',
};

export const communityCreateSchema = schema({ subject, description }, ['subject']);
export const communityJidSchema = schema({ communityJid });
export const communityGroupSchema = schema({ communityJid, groupJid: groupId('groupJid') });
export const communityCreateGroupSchema = schema({ communityJid, subject, participants: people(0) }, [
  'communityJid',
  'subject',
]);
export const communityInviteCodeSchema = schema({ inviteCode });
export const communityAcceptPrivateInviteSchema = schema({
  communityJid,
  inviteCode,
  inviteExpiration: { type: 'integer', minimum: 1 },
  inviter: person,
});
export const communityRevokePrivateInviteSchema = schema({ communityJid, participant: person });
export const communityParticipantsSchema = schema({
  communityJid,
  action: oneOf('add', 'remove', 'promote', 'demote'),
  participants: people(),
});
export const communityJoinRequestsSchema = schema({
  communityJid,
  action: oneOf('approve', 'reject'),
  participants: people(),
});
export const communitySubjectSchema = schema({ communityJid, subject });
export const communityDescriptionSchema = schema({ communityJid, description });
export const communitySettingSchema = schema({
  communityJid,
  action: oneOf(
    'allow_non_admin_sub_group_creation',
    'not_allow_non_admin_sub_group_creation',
    // Not for communities: they pass so that the service can say why.
    'announcement',
    'not_announcement',
    'locked',
    'unlocked',
  ),
});
export const communityMemberAddModeSchema = schema({
  communityJid,
  mode: oneOf('admin_add', 'all_member_add'),
});
export const communityJoinApprovalSchema = schema({ communityJid, mode: oneOf('on', 'off') });
export const communityEphemeralSchema = schema({
  communityJid,
  expiration: oneOf(0, 86400, 604800, 7776000),
});
