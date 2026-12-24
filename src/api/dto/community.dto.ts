export class CommunityJidDto {
  communityJid: string;
}

export class CommunityCreateDto {
  subject: string;
  description?: string;
}

export class CommunityGroupDto extends CommunityJidDto {
  groupJid: string;
}

export class CommunityCreateGroupDto extends CommunityJidDto {
  subject: string;
  participants?: string[];
}

export class CommunityInviteCodeDto {
  inviteCode: string;
}

export class CommunityAcceptPrivateInviteDto extends CommunityJidDto {
  inviteCode: string;
  inviteExpiration: number;
  /** Who sent the invite message. */
  inviter: string;
}

export class CommunityRevokePrivateInviteDto extends CommunityJidDto {
  participant: string;
}

export class CommunityParticipantsDto extends CommunityJidDto {
  action: 'add' | 'remove' | 'promote' | 'demote';
  participants: string[];
}

export class CommunityJoinRequestsDto extends CommunityJidDto {
  action: 'approve' | 'reject';
  participants: string[];
}

export class CommunitySubjectDto extends CommunityJidDto {
  subject: string;
}

export class CommunityDescriptionDto extends CommunityJidDto {
  description: string;
}

export class CommunitySettingDto extends CommunityJidDto {
  action:
    | 'allow_non_admin_sub_group_creation'
    | 'not_allow_non_admin_sub_group_creation'
    // Settings of the plain groups: answered with a 400 that says what to use.
    | 'announcement'
    | 'not_announcement'
    | 'locked'
    | 'unlocked';
}

export class CommunityMemberAddModeDto extends CommunityJidDto {
  mode: 'admin_add' | 'all_member_add';
}

export class CommunityJoinApprovalDto extends CommunityJidDto {
  mode: 'on' | 'off';
}

export class CommunityEphemeralDto extends CommunityJidDto {
  expiration: 0 | 86400 | 604800 | 7776000;
}
