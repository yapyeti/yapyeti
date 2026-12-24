// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { PrismaRepository } from '@api/repository/repository.service';
import { WAMonitoringService } from '@api/services/monitor.service';
import { Integration } from '@api/types/wa.types';
import { configService, Database } from '@config/env.config';
import { Logger } from '@config/logger.config';
import { publicHttpAgents } from '@utils/publicHttpAgents';
import axios from 'axios';

import { ChannelController, ChannelControllerInterface } from '../channel.controller';
import { webhookChanges } from './meta.webhook';
import { noticeLimits } from './request-limits';
import { storing, Task, WebhookNotStoredError } from './webhook-store';

const TEMPLATE_STATUS = 'message_template_status_update';

export class MetaController extends ChannelController implements ChannelControllerInterface {
  private readonly logger = new Logger('MetaController');

  constructor(prismaRepository: PrismaRepository, waMonitor: WAMonitoringService) {
    super(prismaRepository, waMonitor);
  }

  integrationEnabled: boolean;

  // Each webhook only reaches the instances of its own channel: the signature it checks is the one of that channel.
  protected readonly integration: string = Integration.WHATSAPP_BUSINESS;

  public async receiveWebhook(data: any) {
    if (data.object === 'whatsapp_business_account') {
      const changes = webhookChanges(data);
      const templates = changes.filter(({ change }) => change.field === TEMPLATE_STATUS);
      const messages = changes.filter(({ change }) => change.field !== TEMPLATE_STATUS);

      const tasks: Task[] = [];
      const notStored = await this.store(data, messages, tasks);
      const failure = notStored ?? (await this.announceTemplates(templates, messages.length > 0 ? tasks : undefined));

      // Not awaited: Meta expects its answer as soon as the messages are safe.
      void this.runInOrder(tasks);

      // Meta sends all of it again, and what is already stored is not repeated.
      if (failure) throw failure;
    }

    return {
      status: 'success',
    };
  }

  /**
   * All of them are tried, and the first failure is returned. With messages (`tasks`), the addresses are called after the
   * answer: one that fails does not bring the whole batch again, but a database that does not answer does.
   */
  private async announceTemplates(templates: ReturnType<typeof webhookChanges>, tasks?: Task[]) {
    const notices: Task[] = [];
    let failure: unknown;

    for (const { change } of templates) {
      try {
        const notice = await this.templateNotice(change.value);
        if (!notice) continue;
        if (tasks) notices.push(notice);
        else await notice();
      } catch (error) {
        this.logger.error(['Template status not announced', error]);
        if (!tasks || error instanceof WebhookNotStoredError) failure ??= error;
      }
    }

    // They come again with the batch.
    if (!failure) tasks?.push(...notices);
    return failure;
  }

  private async templateNotice(value: any): Promise<Task | undefined> {
    const template = await storing(() =>
      this.prismaRepository.template.findFirst({
        where: { templateId: `${value.message_template_id}`, Instance: { integration: this.integration } },
      }),
    );

    if (!template) this.logger.warn('Template status of a template that is not stored');
    if (!template?.webhookUrl) return;

    return async () => {
      await axios.post(template.webhookUrl, value, {
        ...publicHttpAgents(),
        ...noticeLimits(),
        headers: { 'Content-Type': 'application/json' },
      });
    };
  }

  /** One after another, in the order they came. One that fails does not stop the rest. */
  private async store(data: any, changes: ReturnType<typeof webhookChanges>, tasks: Task[]) {
    let notStored: WebhookNotStoredError | undefined;

    for (const { entry, change } of changes) {
      try {
        const numberId = change.value?.metadata?.phone_number_id;
        if (!numberId || typeof numberId !== 'string') {
          this.logger.error('WebhookService -> receiveWebhookMeta -> numberId not found');
          continue;
        }

        const instance = await storing(() =>
          this.prismaRepository.instance.findFirst({
            where: { number: numberId, integration: this.integration },
          }),
        );
        if (!instance) {
          this.logger.error('WebhookService -> receiveWebhookMeta -> instance not found');
          continue;
        }

        const channel = this.waMonitor.waInstances[instance.name];
        if (!channel) {
          const { CLIENT_NAME } = configService.get<Database>('DATABASE').CONNECTION;
          if (this.waMonitor.isLoading || instance.clientName === CLIENT_NAME) {
            throw new WebhookNotStoredError('The instance is not loaded');
          }
          // It would never be loaded here: asking for it again would not end.
          this.logger.error('WebhookService -> receiveWebhookMeta -> instance of another client name');
          continue;
        }

        await channel.connectToWhatsapp({ ...data, entry: [entry] }, (task: Task) => tasks.push(task));
      } catch (error) {
        this.logger.error(['Webhook change not processed', error]);
        if (error instanceof WebhookNotStoredError) notStored ??= error;
      }
    }

    return notStored;
  }

  private async runInOrder(tasks: Task[]) {
    for (const task of tasks) {
      try {
        await task();
      } catch (error) {
        this.logger.error(['Webhook change not announced', error]);
      }
    }
  }
}
