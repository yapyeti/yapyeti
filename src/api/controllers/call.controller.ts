// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { CallLinkDto, OfferCallDto } from '@api/dto/call.dto';
import { InstanceDto } from '@api/dto/instance.dto';
import { featureOf } from '@api/integrations/channel/whatsapp/features/feature.lookup';
import { WAMonitoringService } from '@api/services/monitor.service';

export class CallController {
  constructor(private readonly waMonitor: WAMonitoringService) {}

  public async offerCall({ instanceName }: InstanceDto, data: OfferCallDto) {
    return await this.waMonitor.waInstances[instanceName].offerCall(data);
  }

  public async createLink({ instanceName }: InstanceDto, data: CallLinkDto) {
    return await featureOf(this.waMonitor, instanceName, 'extras').createCallLink(data);
  }
}
