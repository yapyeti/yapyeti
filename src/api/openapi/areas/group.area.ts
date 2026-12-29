import {
  AcceptGroupInviteSchema,
  createGroupSchema,
  getParticipantsSchema,
  groupInviteSchema,
  groupJidSchema,
  groupJoinApprovalSchema,
  groupJoinRequestsSchema,
  groupJoinRulesSchema,
  groupRequestsJidSchema,
  groupSendInviteSchema,
  toggleEphemeralSchema,
  updateGroupDescriptionSchema,
  updateGroupPictureSchema,
  updateGroupSubjectSchema,
  updateMemberAddModeSchema,
  updateParticipantsSchema,
  updateSettingsSchema,
} from '@validate/validate.schema';

import { Area, examples, joinRequestTexts, whatsappErrors } from '../description';

const { group: groupJid, phone, otherPhone, personLid, invite: inviteCode } = examples;
const changed = 'It was changed.';

const joined =
  'The group it joined. If the group asks for approval there is no `groupJid`, and `waitingForApproval: true` says that an administrator has to accept the account.';
const joinRules =
  'The rules, as they are now. `stopped` says why they stopped on their own, or is `null`. `lastDay` has whom they asked WhatsApp to accept in the last 24 hours, in `person`, and how it ended, in `decision`: `approved`, `refused`, or `asked` when WhatsApp did not say it or refused the whole order.';
const joinErrors = {
  400: 'The code is not valid, or the instance is not of WhatsApp Web.',
  404: 'There is no instance with that name, or it could not join: `message` says why. Ask for a new link only if this one expired or was revoked. After a timeout, look first if the account is already in the group.',
};

export const groupArea: Area = {
  name: 'Groups',
  description: 'Create and manage groups. In most changes, the account must be an administrator of the group.',
  only: 'web',
  routes: {
    'POST /group/create/:instanceName': {
      summary: 'Create a group',
      details: 'Give `profilePicture` as a public URL or in base64.',
      schema: createGroupSchema,
      example: { subject: 'Neighbours', description: 'News of the building', participants: [phone, otherPhone] },
      status: 201,
      returns:
        'The new group and its participants. With `warnings`, the group exists and something was left undone: do not create it again.',
    },
    'POST /group/updateGroupSubject/:instanceName': {
      summary: 'Change the name of a group',
      schema: updateGroupSubjectSchema,
      example: { groupJid, subject: 'Neighbours of number 12' },
      status: 201,
      returns: changed,
    },
    'POST /group/updateGroupPicture/:instanceName': {
      summary: 'Change the picture of a group',
      details: 'Give `image` as a public URL or in base64.',
      schema: updateGroupPictureSchema,
      example: { groupJid, image: examples.image },
      status: 201,
      returns: changed,
    },
    'POST /group/updateGroupDescription/:instanceName': {
      summary: 'Change the description of a group',
      schema: updateGroupDescriptionSchema,
      example: { groupJid, description: 'Notices only' },
      status: 201,
      returns: changed,
    },
    'GET /group/findGroupInfos/:instanceName': {
      summary: 'Get a group',
      schema: groupJidSchema,
      example: { groupJid },
      returns: 'The group, its settings and its participants.',
    },
    'GET /group/fetchAllGroups/:instanceName': {
      summary: 'List the groups of the account',
      details: 'Asking for the participants makes the answer much larger.',
      schema: getParticipantsSchema,
      example: { getParticipants: 'false' },
      returns: 'The groups, with their participants if asked for.',
    },
    'GET /group/participants/:instanceName': {
      summary: 'List the participants of a group',
      schema: groupJidSchema,
      example: { groupJid },
      returns: 'The participants and which ones are administrators.',
    },
    'GET /group/inviteCode/:instanceName': {
      summary: 'Get the invite link of a group',
      schema: groupJidSchema,
      example: { groupJid },
      returns: 'The link and its code.',
    },
    'GET /group/inviteInfo/:instanceName': {
      summary: 'See the group behind an invite link',
      details: 'For the invite of a community, use `GET /community/inviteInfo/{instanceName}`.',
      schema: groupInviteSchema,
      example: { inviteCode },
      returns: 'The group. The account does not join it.',
    },
    'POST /group/acceptInviteCode/:instanceName': {
      summary: 'Join a group with an invite link',
      details: 'For the invite of a community, use `POST /community/acceptInviteCode/{instanceName}`.',
      schema: AcceptGroupInviteSchema,
      example: { inviteCode },
      status: 201,
      returns: joined,
      errors: joinErrors,
    },
    'GET /group/acceptInviteCode/:instanceName': {
      summary: 'Join a group with an invite link (old)',
      details:
        '**Old:** use `POST /group/acceptInviteCode/{instanceName}`. This one still works, and it changes things although it is a GET: opening it joins the group.',
      schema: AcceptGroupInviteSchema,
      example: { inviteCode },
      returns: joined,
      errors: joinErrors,
    },
    'POST /group/sendInvite/:instanceName': {
      summary: 'Send the invite link of a group to several people',
      details: 'Each person counts as a message for the send limits.',
      schema: groupSendInviteSchema,
      example: { groupJid, description: 'Join our group', numbers: [phone] },
      returns: 'The link that was sent and, in `refused`, the numbers that did not get it and why.',
      errors: { 429: 'A send limit is full and nobody got it. Try again after `Retry-After` seconds.' },
    },
    'POST /group/revokeInviteCode/:instanceName': {
      summary: 'Replace the invite link of a group',
      details: 'The old link stops working.',
      schema: groupJidSchema,
      example: { groupJid },
      status: 201,
      returns: 'The code of the new link.',
    },
    'POST /group/updateParticipant/:instanceName': {
      summary: 'Add, remove, promote or demote participants',
      details: 'With `inviteOnAddFailure`, people whose privacy settings do not let you add them get a private invite.',
      schema: updateParticipantsSchema,
      example: { groupJid, action: 'add', participants: [phone] },
      status: 201,
      returns: 'One result per person. `status: "200"` is done; any other value is the reason WhatsApp gives.',
    },
    'POST /group/updateSetting/:instanceName': {
      summary: 'Change who can write and who can edit the group',
      details:
        '`announcement`: only administrators write. `not_announcement`: everyone writes. `locked`: only administrators edit the group. `unlocked`: everyone edits it.',
      schema: updateSettingsSchema,
      example: { groupJid, action: 'announcement' },
      status: 201,
      returns: changed,
    },
    'POST /group/updateMemberAddMode/:instanceName': {
      summary: 'Change who can add participants',
      schema: updateMemberAddModeSchema,
      example: { groupJid, mode: 'admin_add' },
      status: 201,
      returns: changed,
    },
    'POST /group/toggleEphemeral/:instanceName': {
      summary: 'Turn disappearing messages on or off',
      details: '`expiration` is in seconds: 24 hours, 7 days or 90 days. `0` turns them off.',
      schema: toggleEphemeralSchema,
      example: { groupJid, expiration: 604800 },
      status: 201,
      returns: changed,
    },
    'GET /group/joinRequests/:instanceName': {
      summary: 'List the requests to join a group',
      errors: whatsappErrors,
      schema: groupRequestsJidSchema,
      example: { groupJid },
      returns: joinRequestTexts.waiting,
    },
    'POST /group/updateJoinRequests/:instanceName': {
      summary: 'Approve or reject requests to join',
      details: joinRequestTexts.order,
      errors: whatsappErrors,
      schema: groupJoinRequestsSchema,
      example: { groupJid, action: 'approve', participants: [personLid, otherPhone] },
      status: 201,
      returns: joinRequestTexts.outcome,
    },
    'GET /group/joinRules/:instanceName': {
      summary: 'Get the rules that accept the requests to join',
      returns: joinRules,
    },
    'POST /group/joinRules/:instanceName': {
      summary: 'Accept with rules the requests to join',
      details:
        'Off until you turn it on. Each rule is for one group, and accepts the phones of `phones`, those that begin with one of `phonePrefixes`, or, with both, those that meet both. `perDay` is the most people that WhatsApp is asked to accept in 24 hours, in all the groups together, and there is no default. `secondsBetween` is the time between one person and the next, 60 if you do not say it.\n\n**In doubt, nobody is accepted**: the event `GROUP_JOIN_REQUEST` arrives again, with `data.action` in `needs_review` and the reason in `data.reason`. When WhatsApp does not answer an order, asks to go slower or refuses something that is not about the person, such as a full group, the rules stop until you send `"enabled": true` again.\n\nWhat you do not send stays as it was: `{"enabled": false}` turns them off and keeps them.',
      schema: groupJoinRulesSchema,
      example: { enabled: true, perDay: 20, rules: [{ groupJid, phones: [phone, otherPhone], phonePrefixes: ['1'] }] },
      status: 201,
      returns: joinRules,
    },
    'POST /group/updateJoinApproval/:instanceName': {
      summary: 'Choose whether joining needs approval',
      errors: whatsappErrors,
      schema: groupJoinApprovalSchema,
      example: { groupJid, mode: 'on' },
      status: 201,
      returns: changed,
    },
    'DELETE /group/leaveGroup/:instanceName': {
      summary: 'Leave a group',
      query: { groupJid: { type: 'string', description: 'Address of the group.' } },
      required: ['groupJid'],
      example: { groupJid },
      returns: 'The group it left.',
    },
  },
};
