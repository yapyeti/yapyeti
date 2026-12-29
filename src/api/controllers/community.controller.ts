import {
  CommunityAcceptPrivateInviteDto,
  CommunityCreateDto,
  CommunityCreateGroupDto,
  CommunityDescriptionDto,
  CommunityEphemeralDto,
  CommunityGroupDto,
  CommunityInviteCodeDto,
  CommunityJidDto,
  CommunityJoinRequestsDto,
  CommunityParticipantsDto,
  CommunityRevokePrivateInviteDto,
  CommunitySettingDto,
  CommunitySubjectDto,
} from '@api/dto/community.dto';
import { InstanceDto } from '@api/dto/instance.dto';
import { featureOf } from '@api/integrations/channel/whatsapp/features/feature.lookup';
import { WAMonitoringService } from '@api/services/monitor.service';

/** WhatsApp communities on Baileys instances. */
export class CommunityController {
  constructor(private readonly waMonitor: WAMonitoringService) {}

  public async find({ instanceName }: InstanceDto, data: CommunityJidDto) {
    return await this.communities(instanceName).find(data.communityJid);
  }

  public async fetchAll({ instanceName }: InstanceDto) {
    return await this.communities(instanceName).fetchAll();
  }

  public async linkedGroups({ instanceName }: InstanceDto, data: CommunityJidDto) {
    return await this.communities(instanceName).linkedGroups(data.communityJid);
  }

  public async participants({ instanceName }: InstanceDto, data: CommunityJidDto) {
    return await this.communities(instanceName).participants(data.communityJid);
  }

  public async inviteCode({ instanceName }: InstanceDto, data: CommunityJidDto) {
    return await this.communities(instanceName).inviteCode(data.communityJid);
  }

  public async inviteInfo({ instanceName }: InstanceDto, data: CommunityInviteCodeDto) {
    return await this.communities(instanceName).inviteInfo(data.inviteCode);
  }

  public async joinRequests({ instanceName }: InstanceDto, data: CommunityJidDto) {
    return await featureOf(this.waMonitor, instanceName, 'joinRequests').list(data.communityJid);
  }

  public async create({ instanceName }: InstanceDto, data: CommunityCreateDto) {
    return await this.communities(instanceName).create(data);
  }

  public async createGroup({ instanceName }: InstanceDto, data: CommunityCreateGroupDto) {
    return await this.communities(instanceName).createGroup(data);
  }

  public async linkGroup({ instanceName }: InstanceDto, data: CommunityGroupDto) {
    return await this.communities(instanceName).linkGroup(data);
  }

  public async unlinkGroup({ instanceName }: InstanceDto, data: CommunityGroupDto) {
    return await this.communities(instanceName).unlinkGroup(data);
  }

  public async revokeInviteCode({ instanceName }: InstanceDto, data: CommunityJidDto) {
    return await this.communities(instanceName).revokeInviteCode(data.communityJid);
  }

  public async acceptInvite({ instanceName }: InstanceDto, data: CommunityInviteCodeDto) {
    return await this.communities(instanceName).acceptInvite(data.inviteCode);
  }

  public async acceptPrivateInvite({ instanceName }: InstanceDto, data: CommunityAcceptPrivateInviteDto) {
    return await this.communities(instanceName).acceptPrivateInvite(data);
  }

  public async revokePrivateInvite({ instanceName }: InstanceDto, data: CommunityRevokePrivateInviteDto) {
    return await this.communities(instanceName).revokePrivateInvite(data);
  }

  public async updateParticipants({ instanceName }: InstanceDto, data: CommunityParticipantsDto) {
    return await this.communities(instanceName).updateParticipants(data);
  }

  public async updateJoinRequests({ instanceName }: InstanceDto, data: CommunityJoinRequestsDto) {
    const { communityJid, action, participants } = data;
    return await featureOf(this.waMonitor, instanceName, 'joinRequests').answer(communityJid, action, participants);
  }

  public async updateSubject({ instanceName }: InstanceDto, data: CommunitySubjectDto) {
    return await this.communities(instanceName).updateSubject(data);
  }

  public async updateDescription({ instanceName }: InstanceDto, data: CommunityDescriptionDto) {
    return await this.communities(instanceName).updateDescription(data);
  }

  public async updateSetting({ instanceName }: InstanceDto, data: CommunitySettingDto) {
    return await this.communities(instanceName).updateSetting(data);
  }

  public async updateMemberAddMode({ instanceName }: InstanceDto) {
    return await this.communities(instanceName).updateMemberAddMode();
  }

  public async updateJoinApproval({ instanceName }: InstanceDto) {
    return await this.communities(instanceName).updateJoinApproval();
  }

  public async toggleEphemeral({ instanceName }: InstanceDto, data: CommunityEphemeralDto) {
    return await this.communities(instanceName).toggleEphemeral(data);
  }

  public async leave({ instanceName }: InstanceDto, data: CommunityJidDto) {
    return await this.communities(instanceName).leave(data.communityJid);
  }

  public async deactivate({ instanceName }: InstanceDto, data: CommunityJidDto) {
    return await this.communities(instanceName).deactivate(data.communityJid);
  }

  private communities(instanceName: string) {
    return featureOf(this.waMonitor, instanceName, 'communities');
  }
}
