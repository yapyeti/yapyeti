import {
  communityAcceptPrivateInviteSchema,
  communityCreateGroupSchema,
  communityCreateSchema,
  communityDescriptionSchema,
  communityEphemeralSchema,
  communityGroupSchema,
  communityInviteCodeSchema,
  communityJidSchema,
  communityJoinApprovalSchema,
  communityJoinRequestsSchema,
  communityMemberAddModeSchema,
  communityParticipantsSchema,
  communityRevokePrivateInviteSchema,
  communitySettingSchema,
  communitySubjectSchema,
} from '@validate/validate.schema';

import { Area, examples, joinRequestTexts, whatsappErrors } from '../description';

const { community: communityJid, group: groupJid, phone, otherPhone, personLid, invite: inviteCode } = examples;
const changed = 'It was changed.';
const access =
  '`joinApprovalMode` says whether joining needs approval, and `allowNonAdminSubGroupCreation` whether everyone can add groups or only the administrators. `null` means that WhatsApp did not say it.';

export const communityArea: Area = {
  name: 'Communities',
  description:
    'A community joins several groups. These routes have no send limit: WhatsApp punishes creating groups or adding people in bulk, so space the calls out.',
  only: 'web',
  errors: whatsappErrors,
  routes: {
    'GET /community/find/:instanceName': {
      summary: 'Get a community',
      schema: communityJidSchema,
      example: { communityJid },
      returns: `The community, its settings and its participants. ${access}`,
    },
    'GET /community/fetchAll/:instanceName': {
      summary: 'List the communities of the account',
      returns: `The communities. ${access}`,
    },
    'GET /community/linkedGroups/:instanceName': {
      summary: 'List the groups of a community',
      details: 'Also takes the address of one of its groups.',
      schema: communityJidSchema,
      example: { communityJid },
      returns: 'The groups.',
    },
    'GET /community/participants/:instanceName': {
      summary: 'List the participants of a community',
      schema: communityJidSchema,
      example: { communityJid },
      returns: 'The participants and which ones are administrators.',
    },
    'GET /community/inviteCode/:instanceName': {
      summary: 'Get the invite link of a community',
      schema: communityJidSchema,
      example: { communityJid },
      returns: 'The link and its code.',
    },
    'GET /community/inviteInfo/:instanceName': {
      summary: 'See the community behind an invite link',
      schema: communityInviteCodeSchema,
      example: { inviteCode },
      returns:
        'The community. The account does not join it. An invite says less: `joinApprovalMode` and `allowNonAdminSubGroupCreation` can be `null`.',
    },
    'GET /community/joinRequests/:instanceName': {
      summary: 'List the requests to join a community',
      schema: communityJidSchema,
      example: { communityJid },
      returns: joinRequestTexts.waiting,
    },
    'POST /community/create/:instanceName': {
      summary: 'Create a community',
      details:
        'Joining it will need approval, and that cannot be changed later. Everyone in it can add groups: to leave that to the administrators, use `POST /community/updateSetting/{instanceName}`.',
      schema: communityCreateSchema,
      example: { subject: 'Neighbours', description: 'News of the building' },
      status: 201,
      returns:
        'The new community. With `warning`, it was created but could not be read: look for it before creating another.',
    },
    'POST /community/createGroup/:instanceName': {
      summary: 'Create a group inside a community',
      details: 'If a number does not have WhatsApp, it answers 400 and creates nothing.',
      schema: communityCreateGroupSchema,
      example: { communityJid, subject: 'Stairway A', participants: [phone] },
      status: 201,
      returns:
        'The new group and, in `notAdded`, the people who could not be added. With `warning`, the group was created and could not be read.',
    },
    'POST /community/linkGroup/:instanceName': {
      summary: 'Add an existing group to a community',
      schema: communityGroupSchema,
      example: { communityJid, groupJid },
      status: 201,
      returns: '`linked` is read from the group afterwards. `null` means that it could not be read.',
    },
    'POST /community/unlinkGroup/:instanceName': {
      summary: 'Take a group out of a community',
      details: 'The group goes on existing.',
      schema: communityGroupSchema,
      example: { communityJid, groupJid },
      status: 201,
      returns: '`linked` is read from the group afterwards. `null` means that it could not be read.',
    },
    'POST /community/revokeInviteCode/:instanceName': {
      summary: 'Replace the invite link of a community',
      details: 'The old link stops working.',
      schema: communityJidSchema,
      example: { communityJid },
      status: 201,
      returns: 'The new link and its code.',
    },
    'POST /community/acceptInviteCode/:instanceName': {
      summary: 'Join a community with an invite link',
      schema: communityInviteCodeSchema,
      example: { inviteCode },
      status: 201,
      returns: 'It was requested. An administrator may still have to approve it.',
    },
    'POST /community/acceptPrivateInvite/:instanceName': {
      summary: 'Join a community with a private invite',
      details: 'The data comes in the invite message.',
      schema: communityAcceptPrivateInviteSchema,
      example: { communityJid, inviteCode, inviteExpiration: 1900000000, inviter: phone },
      status: 201,
      returns: 'It was requested. An administrator may still have to approve it.',
    },
    'POST /community/revokePrivateInvite/:instanceName': {
      summary: 'Cancel a private invite',
      schema: communityRevokePrivateInviteSchema,
      example: { communityJid, participant: phone },
      status: 201,
      returns: 'It was cancelled.',
    },
    'POST /community/updateParticipant/:instanceName': {
      summary: 'Add, remove, promote or demote participants',
      details: '`remove` also takes the person out of the groups of the community.',
      schema: communityParticipantsSchema,
      example: { communityJid, action: 'add', participants: [phone] },
      status: 201,
      returns: 'One result per person. `status: "200"` is done; any other value is the reason WhatsApp gives.',
    },
    'POST /community/updateJoinRequests/:instanceName': {
      summary: 'Approve or reject requests to join',
      details: joinRequestTexts.order,
      schema: communityJoinRequestsSchema,
      example: { communityJid, action: 'approve', participants: [personLid, otherPhone] },
      status: 201,
      returns: joinRequestTexts.outcome,
    },
    'POST /community/updateSubject/:instanceName': {
      summary: 'Change the name of a community',
      schema: communitySubjectSchema,
      example: { communityJid, subject: 'Neighbours of number 12' },
      status: 201,
      returns: changed,
    },
    'POST /community/updateDescription/:instanceName': {
      summary: 'Change the description of a community',
      details: 'An empty text removes it.',
      schema: communityDescriptionSchema,
      example: { communityJid, description: 'Notices only' },
      status: 201,
      returns: changed,
    },
    'POST /community/updateSetting/:instanceName': {
      summary: 'Choose who can add groups to a community',
      details:
        '`not_allow_non_admin_sub_group_creation` is only the administrators, and `allow_non_admin_sub_group_creation` everyone. The other values are settings of plain groups: a community does not have them, and the answer is 400.',
      schema: communitySettingSchema,
      example: { communityJid, action: 'not_allow_non_admin_sub_group_creation' },
      status: 201,
      returns: 'WhatsApp did not refuse it. `GET /community/find/{instanceName}` says how it is now.',
    },
    'POST /community/updateMemberAddMode/:instanceName': {
      summary: 'Not available: who can add participants',
      details:
        'A community does not have this setting, so the answer is always 400. For one of its groups, use `POST /group/updateMemberAddMode/{instanceName}`.',
      schema: communityMemberAddModeSchema,
      example: { communityJid, mode: 'admin_add' },
      status: 400,
      returns: 'Always. The answer says what to use instead.',
    },
    'POST /community/updateJoinApproval/:instanceName': {
      summary: 'Not available: whether joining needs approval',
      details:
        'It is set when the community is created and cannot be changed, so the answer is always 400. For one of its groups, use `POST /group/updateJoinApproval/{instanceName}`.',
      schema: communityJoinApprovalSchema,
      example: { communityJid, mode: 'on' },
      status: 400,
      returns: 'Always. The answer says what to use instead.',
    },
    'POST /community/toggleEphemeral/:instanceName': {
      summary: 'Turn disappearing messages on or off',
      details: '`expiration` is in seconds: 24 hours, 7 days or 90 days. `0` turns them off.',
      schema: communityEphemeralSchema,
      example: { communityJid, expiration: 86400 },
      status: 201,
      returns: changed,
    },
    'DELETE /community/leave/:instanceName': {
      summary: 'Leave a community',
      details: 'The owner cannot leave: use `DELETE /community/deactivate/{instanceName}`.',
      schema: communityJidSchema,
      example: { communityJid },
      returns: 'The community it left.',
    },
    'DELETE /community/deactivate/:instanceName': {
      summary: 'Close a community for good',
      details: 'Only its owner can. There is no way back.',
      schema: communityJidSchema,
      example: { communityJid },
      returns: '`deactivated: true` means that WhatsApp no longer finds it, and `null` that it could not be confirmed.',
    },
  },
};
