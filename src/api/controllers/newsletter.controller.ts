import { InstanceDto } from '@api/dto/instance.dto';
import {
  NewsletterCreateDto,
  NewsletterFindDto,
  NewsletterJidDto,
  NewsletterMessagesDto,
  NewsletterPublishDto,
} from '@api/dto/newsletter.dto';
import { featureOf } from '@api/integrations/channel/whatsapp/features/feature.lookup';
import { WAMonitoringService } from '@api/services/monitor.service';

/** WhatsApp channels on Baileys instances. */
export class NewsletterController {
  constructor(private readonly waMonitor: WAMonitoringService) {}

  public async find({ instanceName }: InstanceDto, data: NewsletterFindDto) {
    return await this.newsletters(instanceName).find(data);
  }

  public async messages({ instanceName }: InstanceDto, data: NewsletterMessagesDto) {
    return await this.newsletters(instanceName).messages(data);
  }

  public async create({ instanceName }: InstanceDto, data: NewsletterCreateDto) {
    return await this.newsletters(instanceName).create(data);
  }

  public async follow({ instanceName }: InstanceDto, data: NewsletterJidDto) {
    return await this.newsletters(instanceName).follow(data.newsletterJid);
  }

  public async unfollow({ instanceName }: InstanceDto, data: NewsletterJidDto) {
    return await this.newsletters(instanceName).unfollow(data.newsletterJid);
  }

  public async publish({ instanceName }: InstanceDto, data: NewsletterPublishDto) {
    return await this.newsletters(instanceName).publish(data);
  }

  public async delete({ instanceName }: InstanceDto, data: NewsletterJidDto) {
    return await this.newsletters(instanceName).delete(data.newsletterJid);
  }

  private newsletters(instanceName: string) {
    return featureOf(this.waMonitor, instanceName, 'newsletters');
  }
}
