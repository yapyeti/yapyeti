// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { InstanceDto } from '@api/dto/instance.dto';
import { PrismaRepository } from '@api/repository/repository.service';
import { WAMonitoringService } from '@api/services/monitor.service';
import { Integration } from '@api/types/wa.types';
import { configService, Database } from '@config/env.config';
import { Logger } from '@config/logger.config';
import { BadRequestException, UnauthorizedException } from '@exceptions';
import { createWebhookSecret } from '@utils/webhookSecret';
import { createHash } from 'crypto';

import { ChannelController, ChannelControllerInterface } from '../channel.controller';
import { storing, WebhookNotStoredError } from '../meta/webhook-store';

type Credentials = { received?: unknown; isCommonAccepted: boolean };

const hashOf = (secret: string) => createHash('sha256').update(secret).digest('hex');

export class EvolutionController extends ChannelController implements ChannelControllerInterface {
  private readonly logger = new Logger('EvolutionController');

  constructor(prismaRepository: PrismaRepository, waMonitor: WAMonitoringService) {
    super(prismaRepository, waMonitor);
  }

  integrationEnabled: boolean;

  private readonly warnedOfCommonSecret = new Set<string>();

  /** The secret is only shown here: the database keeps its hash. */
  public async createSecret({ instanceName }: InstanceDto) {
    const webhookSecret = createWebhookSecret();
    await this.saveSecret(instanceName, hashOf(webhookSecret));
    return { webhookSecret, header: 'x-webhook-secret' };
  }

  /** The instance takes the common one again. */
  public async removeSecret({ instanceName }: InstanceDto) {
    await this.saveSecret(instanceName, null);
    return { webhookSecret: null };
  }

  private async saveSecret(name: string, webhookSecret: string | null) {
    const { count } = await this.prismaRepository.instance.updateMany({
      where: { name, integration: Integration.EVOLUTION },
      data: { webhookSecret },
    });
    if (count === 0) throw new BadRequestException('Only the instances of the EVOLUTION integration have this secret');
  }

  /**
   * Several instances can have the same number. A secret of its own decides which one; the common one is refused as soon
   * as one of them has its own, or its messages would end in another without anyone knowing.
   */
  private async findInstance(number: string, { received, isCommonAccepted }: Credentials) {
    const find = (webhookSecret: string | null | { not: null }, clientName?: string) =>
      storing(() =>
        this.prismaRepository.instance.findFirst({
          where: { number, integration: Integration.EVOLUTION, webhookSecret, clientName },
        }),
      );

    const owner = typeof received === 'string' && received ? await find(hashOf(received)) : null;
    if (owner) return owner;

    if (!isCommonAccepted || (await find({ not: null }))) {
      this.logger.error('Evolution webhook rejected: x-webhook-secret is not the one of the instance');
      throw new UnauthorizedException('invalid secret');
    }

    // Another server can have the same number in this database, and its instance is never loaded here.
    const { CLIENT_NAME } = configService.get<Database>('DATABASE').CONNECTION;
    const shared = (await find(null, CLIENT_NAME)) ?? (await find(null));
    if (shared) this.warnOfCommonSecret(shared.id, shared.name);
    return shared;
  }

  private warnOfCommonSecret(id: string, name: string) {
    if (this.warnedOfCommonSecret.has(id)) return;
    this.warnedOfCommonSecret.add(id);
    this.logger.warn(
      `The instance "${name}" has no webhook secret of its own: EVOLUTION_WEBHOOK_SECRET opens it, as it does every ` +
        `other instance without one. Create it with POST /webhook/evolution/secret/${name}`,
    );
  }

  public async receiveWebhook(data: any, credentials: Credentials = { isCommonAccepted: true }) {
    const numberId = data.numberId;

    if (!numberId || typeof numberId !== 'string') {
      if (!credentials.isCommonAccepted) throw new UnauthorizedException('invalid secret');
      this.logger.error('WebhookService -> receiveWebhookEvolution -> numberId not found');
      return;
    }

    const instance = await this.findInstance(numberId, credentials);

    if (!instance) {
      this.logger.error('WebhookService -> receiveWebhook -> instance not found');
      return;
    }

    // An incoming message needs its chat.
    const remoteJid = data.key?.remoteJid;
    if (data.message && (typeof remoteJid !== 'string' || !remoteJid.trim())) {
      throw new BadRequestException('key.remoteJid is required, as text');
    }

    const channel = this.waMonitor.waInstances[instance.name];
    if (!channel) {
      const { CLIENT_NAME } = configService.get<Database>('DATABASE').CONNECTION;
      if (this.waMonitor.isLoading || instance.clientName === CLIENT_NAME) {
        throw new WebhookNotStoredError('The instance is not loaded');
      }
      // It would never be loaded here: asking for it again would not end.
      this.logger.error('WebhookService -> receiveWebhookEvolution -> instance of another client name');
      return;
    }

    await channel.connectToWhatsapp(data);

    return {
      status: 'success',
    };
  }
}
