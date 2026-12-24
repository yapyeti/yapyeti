import { FeatureRouter } from '@api/abstract/feature.router';
import {
  CommunityAcceptPrivateInviteDto,
  CommunityCreateDto,
  CommunityCreateGroupDto,
  CommunityDescriptionDto,
  CommunityEphemeralDto,
  CommunityGroupDto,
  CommunityInviteCodeDto,
  CommunityJidDto,
  CommunityJoinApprovalDto,
  CommunityJoinRequestsDto,
  CommunityMemberAddModeDto,
  CommunityParticipantsDto,
  CommunityRevokePrivateInviteDto,
  CommunitySettingDto,
  CommunitySubjectDto,
} from '@api/dto/community.dto';
import { communityController } from '@api/server.module';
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
import { RequestHandler } from 'express';

/** /community/*, see docs/communities.md. */
export class CommunityRouter extends FeatureRouter {
  constructor(...guards: RequestHandler[]) {
    super(guards);
    this.read('find', communityJidSchema, CommunityJidDto, (i, d) => communityController.find(i, d));
    this.read('fetchAll', null, CommunityJidDto, (i) => communityController.fetchAll(i));
    this.read('linkedGroups', communityJidSchema, CommunityJidDto, (i, d) => communityController.linkedGroups(i, d));
    this.read('participants', communityJidSchema, CommunityJidDto, (i, d) => communityController.participants(i, d));
    this.read('inviteCode', communityJidSchema, CommunityJidDto, (i, d) => communityController.inviteCode(i, d));
    this.read('inviteInfo', communityInviteCodeSchema, CommunityInviteCodeDto, (i, d) =>
      communityController.inviteInfo(i, d),
    );
    this.read('joinRequests', communityJidSchema, CommunityJidDto, (i, d) => communityController.joinRequests(i, d));
    this.write('create', communityCreateSchema, CommunityCreateDto, (i, d) => communityController.create(i, d));
    this.write('createGroup', communityCreateGroupSchema, CommunityCreateGroupDto, (i, d) =>
      communityController.createGroup(i, d),
    );
    this.write('linkGroup', communityGroupSchema, CommunityGroupDto, (i, d) => communityController.linkGroup(i, d));
    this.write('unlinkGroup', communityGroupSchema, CommunityGroupDto, (i, d) => communityController.unlinkGroup(i, d));
    this.write('revokeInviteCode', communityJidSchema, CommunityJidDto, (i, d) =>
      communityController.revokeInviteCode(i, d),
    );
    this.write('acceptInviteCode', communityInviteCodeSchema, CommunityInviteCodeDto, (i, d) =>
      communityController.acceptInvite(i, d),
    );
    this.write('acceptPrivateInvite', communityAcceptPrivateInviteSchema, CommunityAcceptPrivateInviteDto, (i, d) =>
      communityController.acceptPrivateInvite(i, d),
    );
    this.write('revokePrivateInvite', communityRevokePrivateInviteSchema, CommunityRevokePrivateInviteDto, (i, d) =>
      communityController.revokePrivateInvite(i, d),
    );
    this.write('updateParticipant', communityParticipantsSchema, CommunityParticipantsDto, (i, d) =>
      communityController.updateParticipants(i, d),
    );
    this.write('updateJoinRequests', communityJoinRequestsSchema, CommunityJoinRequestsDto, (i, d) =>
      communityController.updateJoinRequests(i, d),
    );
    this.write('updateSubject', communitySubjectSchema, CommunitySubjectDto, (i, d) =>
      communityController.updateSubject(i, d),
    );
    this.write('updateDescription', communityDescriptionSchema, CommunityDescriptionDto, (i, d) =>
      communityController.updateDescription(i, d),
    );
    this.write('updateSetting', communitySettingSchema, CommunitySettingDto, (i, d) =>
      communityController.updateSetting(i, d),
    );
    this.write('updateMemberAddMode', communityMemberAddModeSchema, CommunityMemberAddModeDto, (i) =>
      communityController.updateMemberAddMode(i),
    );
    this.write('updateJoinApproval', communityJoinApprovalSchema, CommunityJoinApprovalDto, (i) =>
      communityController.updateJoinApproval(i),
    );
    this.write('toggleEphemeral', communityEphemeralSchema, CommunityEphemeralDto, (i, d) =>
      communityController.toggleEphemeral(i, d),
    );
    this.remove('leave', communityJidSchema, CommunityJidDto, (i, d) => communityController.leave(i, d));
    this.remove('deactivate', communityJidSchema, CommunityJidDto, (i, d) => communityController.deactivate(i, d));
  }
}
