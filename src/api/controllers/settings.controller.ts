// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { InstanceDto } from '@api/dto/instance.dto';
import { SettingsDto } from '@api/dto/settings.dto';
import { featureOf } from '@api/integrations/channel/whatsapp/features/feature.lookup';
import { WAMonitoringService } from '@api/services/monitor.service';
import { SettingsService } from '@api/services/settings.service';

export class SettingsController {
  constructor(
    private readonly settingsService: SettingsService,
    private readonly waMonitor: WAMonitoringService,
  ) {}

  public async createSettings(instance: InstanceDto, data: SettingsDto) {
    return this.settingsService.create(instance, data);
  }

  public async findSettings(instance: InstanceDto) {
    const settings = this.settingsService.find(instance);
    return settings;
  }

  public async accountLimits({ instanceName }: InstanceDto) {
    return await featureOf(this.waMonitor, instanceName, 'accountLimits').read();
  }
}
