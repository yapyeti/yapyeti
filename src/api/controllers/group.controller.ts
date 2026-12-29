// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import {
  AcceptGroupInvite,
  CreateGroupDto,
  GetParticipant,
  GroupDescriptionDto,
  GroupInvite,
  GroupJid,
  GroupJoinApprovalDto,
  GroupJoinRequestsDto,
  GroupJoinRulesDto,
  GroupPictureDto,
  GroupSendInvite,
  GroupSubjectDto,
  GroupToggleEphemeralDto,
  GroupUpdateMemberAddModeDto,
  GroupUpdateParticipantDto,
  GroupUpdateSettingDto,
} from '@api/dto/group.dto';
import { InstanceDto } from '@api/dto/instance.dto';
import { featureOf } from '@api/integrations/channel/whatsapp/features/feature.lookup';
import { WAMonitoringService } from '@api/services/monitor.service';
import { withoutDataUrl } from '@utils/mediaFile';
import { assertPublicMediaUrl } from '@utils/outboundAddress';

export class GroupController {
  constructor(private readonly waMonitor: WAMonitoringService) {}

  public async createGroup(instance: InstanceDto, create: CreateGroupDto) {
    return await this.waMonitor.waInstances[instance.instanceName].createGroup(create);
  }

  public async updateGroupPicture(instance: InstanceDto, update: GroupPictureDto) {
    await assertPublicMediaUrl(update.image);
    const picture = { ...update, image: withoutDataUrl(update.image) };
    return await this.waMonitor.waInstances[instance.instanceName].updateGroupPicture(picture);
  }

  public async updateGroupSubject(instance: InstanceDto, update: GroupSubjectDto) {
    return await this.waMonitor.waInstances[instance.instanceName].updateGroupSubject(update);
  }

  public async updateGroupDescription(instance: InstanceDto, update: GroupDescriptionDto) {
    return await this.waMonitor.waInstances[instance.instanceName].updateGroupDescription(update);
  }

  public async findGroupInfo(instance: InstanceDto, groupJid: GroupJid) {
    return await this.waMonitor.waInstances[instance.instanceName].findGroup(groupJid);
  }

  public async fetchAllGroups(instance: InstanceDto, getPaticipants: GetParticipant) {
    return await this.waMonitor.waInstances[instance.instanceName].fetchAllGroups(getPaticipants);
  }

  public async inviteCode(instance: InstanceDto, groupJid: GroupJid) {
    return await this.waMonitor.waInstances[instance.instanceName].inviteCode(groupJid);
  }

  public async inviteInfo(instance: InstanceDto, inviteCode: GroupInvite) {
    return await this.waMonitor.waInstances[instance.instanceName].inviteInfo(inviteCode);
  }

  public async sendInvite(instance: InstanceDto, data: GroupSendInvite) {
    return await this.waMonitor.waInstances[instance.instanceName].sendInvite(data);
  }

  public async acceptInviteCode(instance: InstanceDto, inviteCode: AcceptGroupInvite) {
    return await this.waMonitor.waInstances[instance.instanceName].acceptInviteCode(inviteCode);
  }

  public async revokeInviteCode(instance: InstanceDto, groupJid: GroupJid) {
    return await this.waMonitor.waInstances[instance.instanceName].revokeInviteCode(groupJid);
  }

  public async findParticipants(instance: InstanceDto, groupJid: GroupJid) {
    return await this.waMonitor.waInstances[instance.instanceName].findParticipants(groupJid);
  }

  public async updateGParticipate(instance: InstanceDto, update: GroupUpdateParticipantDto) {
    return await this.waMonitor.waInstances[instance.instanceName].updateGParticipant(update);
  }

  public async updateGSetting(instance: InstanceDto, update: GroupUpdateSettingDto) {
    return await this.waMonitor.waInstances[instance.instanceName].updateGSetting(update);
  }

  public async updateMemberAddMode(instance: InstanceDto, update: GroupUpdateMemberAddModeDto) {
    return await this.waMonitor.waInstances[instance.instanceName].updateMemberAddMode(update);
  }

  public async toggleEphemeral(instance: InstanceDto, update: GroupToggleEphemeralDto) {
    return await this.waMonitor.waInstances[instance.instanceName].toggleEphemeral(update);
  }

  public async joinRequests({ instanceName }: InstanceDto, { groupJid }: GroupJid) {
    return await featureOf(this.waMonitor, instanceName, 'joinRequests').list(groupJid);
  }

  public async updateJoinRequests({ instanceName }: InstanceDto, update: GroupJoinRequestsDto) {
    const { groupJid, action, participants } = update;
    return await featureOf(this.waMonitor, instanceName, 'joinRequests').answer(groupJid, action, participants);
  }

  public async joinRules({ instanceName }: InstanceDto) {
    return await featureOf(this.waMonitor, instanceName, 'joinRules').read();
  }

  public async updateJoinRules({ instanceName }: InstanceDto, rules: GroupJoinRulesDto) {
    return await featureOf(this.waMonitor, instanceName, 'joinRules').save(rules);
  }

  public async updateJoinApproval({ instanceName }: InstanceDto, update: GroupJoinApprovalDto) {
    return await featureOf(this.waMonitor, instanceName, 'extras').updateGroupJoinApproval(update);
  }

  public async leaveGroup(instance: InstanceDto, groupJid: GroupJid) {
    return await this.waMonitor.waInstances[instance.instanceName].leaveGroup(groupJid);
  }
}
