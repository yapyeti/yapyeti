import { InstanceDto } from '@api/dto/instance.dto';
import {
  VoipAcceptDto,
  VoipCallIdDto,
  VoipHistoryDto,
  VoipLimitsDto,
  VoipPlaceDto,
  VoipPlayDto,
  VoipRecordingDto,
  VoipSettingsDto,
  VoipStatusDto,
  VoipTransferDto,
} from '@api/dto/voip.dto';
import { VoipCallService } from '@api/integrations/channel/whatsapp/voip/voip.service';
import { WAMonitoringService } from '@api/services/monitor.service';
import { BadRequestException, NotFoundException } from '@exceptions';
import { createJid } from '@utils/createJid';

/** Real WhatsApp voice calls (baileys-voip) on Baileys instances. */
export class VoipController {
  constructor(private readonly waMonitor: WAMonitoringService) {}

  public place({ instanceName }: InstanceDto, data: VoipPlaceDto) {
    const { number, ...options } = data;
    return this.voip(instanceName).place(createJid(number), options);
  }

  public accept({ instanceName }: InstanceDto, data: VoipAcceptDto) {
    const { callId, ...options } = data;
    return this.voip(instanceName).accept(callId, options);
  }

  public reject({ instanceName }: InstanceDto, data: VoipCallIdDto) {
    return this.voip(instanceName).reject(data.callId);
  }

  public hangup({ instanceName }: InstanceDto, data: VoipCallIdDto) {
    return this.voip(instanceName).hangup(data.callId);
  }

  public play({ instanceName }: InstanceDto, data: VoipPlayDto) {
    return this.voip(instanceName).play(data.callId, data.audio);
  }

  public transfer({ instanceName }: InstanceDto, { target, ...which }: VoipTransferDto) {
    return this.voip(instanceName).transfer(which, target);
  }

  public async status({ instanceName }: InstanceDto, data: VoipStatusDto) {
    const voip = this.voip(instanceName);
    await voip.restoreSettings();
    return voip.status(data?.callId);
  }

  public history({ instanceName }: InstanceDto, data: VoipHistoryDto) {
    return this.voip(instanceName).history(data);
  }

  public recording({ instanceName }: InstanceDto, { callId, id }: VoipRecordingDto) {
    return this.voip(instanceName).recording(callId, id);
  }

  public async settings({ instanceName }: InstanceDto, data: VoipSettingsDto) {
    return this.voip(instanceName).updateSettings(data);
  }

  public async limits({ instanceName }: InstanceDto, { add, remove, maxConcurrentCalls }: VoipLimitsDto) {
    return this.voip(instanceName).changeLimits({ add, remove, maxConcurrentCalls });
  }

  private voip(instanceName: string): VoipCallService {
    const instance = this.waMonitor.waInstances[instanceName];
    if (!instance) throw new NotFoundException(`The "${instanceName}" instance does not exist`);
    const voip = instance.voip;
    if (!(voip instanceof VoipCallService)) {
      throw new BadRequestException('Voice calls are only available on Baileys (WhatsApp Web) instances');
    }
    return voip;
  }
}
