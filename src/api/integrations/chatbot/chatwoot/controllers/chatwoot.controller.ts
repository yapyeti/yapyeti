// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { InstanceDto } from '@api/dto/instance.dto';
import { ChatwootDto } from '@api/integrations/chatbot/chatwoot/dto/chatwoot.dto';
import { ChatwootService } from '@api/integrations/chatbot/chatwoot/services/chatwoot.service';
import { Chatwoot, ConfigService } from '@config/env.config';
import { Logger } from '@config/logger.config';
import { BadRequestException, UnauthorizedException } from '@exceptions';
import { createWebhookSecret } from '@utils/webhookSecret';
import { isURL } from 'class-validator';

export class ChatwootController {
  private readonly logger = new Logger('ChatwootController');

  constructor(
    private readonly chatwootService: ChatwootService,
    private readonly configService: ConfigService,
  ) {}

  public async createChatwoot(instance: InstanceDto, data: ChatwootDto) {
    if (!this.configService.get<Chatwoot>('CHATWOOT').ENABLED) throw new BadRequestException('Chatwoot is disabled');

    if (data?.enabled) {
      if (!isURL(data.url, { require_tld: false })) {
        throw new BadRequestException('url is not valid');
      }

      if (!data.accountId) {
        throw new BadRequestException('accountId is required');
      }

      if (!data.token) {
        throw new BadRequestException('token is required');
      }

      if (data.signMsg !== true && data.signMsg !== false) {
        throw new BadRequestException('signMsg is required');
      }
      if (data.signMsg === false) data.signDelimiter = null;
    }

    if (!data.nameInbox || data.nameInbox === '') {
      data.nameInbox = instance.instanceName;
    }

    const newSecret = data.secureWebhook ? createWebhookSecret() : undefined;
    const result = await this.chatwootService.create(instance, data, newSecret);

    const response = {
      ...result,
      webhook_url: await this.chatwootService.webhookUrl(instance.instanceName),
    };

    return response;
  }

  public async findChatwoot(instance: InstanceDto): Promise<ChatwootDto & { webhook_url: string }> {
    if (!this.configService.get<Chatwoot>('CHATWOOT').ENABLED) throw new BadRequestException('Chatwoot is disabled');

    const result = await this.chatwootService.find(instance);

    if (Object.keys(result || {}).length === 0) {
      return {
        enabled: false,
        url: '',
        accountId: '',
        token: '',
        signMsg: false,
        nameInbox: '',
        webhook_url: '',
      };
    }

    const response = {
      ...result,
      webhook_url: await this.chatwootService.webhookUrl(instance.instanceName),
    };

    return response;
  }

  public async receiveWebhook(instance: InstanceDto, data: any, secret: unknown) {
    if (!this.configService.get<Chatwoot>('CHATWOOT').ENABLED) throw new BadRequestException('Chatwoot is disabled');

    if (!(await this.chatwootService.isWebhookAccepted(instance.instanceName, secret))) {
      this.logger.error(`Chatwoot webhook of ${instance.instanceName} rejected: the secret in its URL does not match`);
      throw new UnauthorizedException();
    }

    return this.chatwootService.receiveWebhook(instance, data);
  }
}
