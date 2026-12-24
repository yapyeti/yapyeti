// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { InstanceDto } from '@api/dto/instance.dto';
import { PrismaRepository } from '@api/repository/repository.service';
import {
  difyController,
  evoaiController,
  evolutionBotController,
  flowiseController,
  n8nController,
  openaiController,
  typebotController,
} from '@api/server.module';
import { WAMonitoringService } from '@api/services/monitor.service';
import { Logger } from '@config/logger.config';
import { IntegrationSession } from '@prisma/client';
import { findBotByTrigger } from '@utils/findBotByTrigger';

import { isIgnoredJid } from './chatwoot/utils/chat-address';

export type EmitData = {
  instance: InstanceDto;
  remoteJid: string;
  msg: any;
  pushName?: string;
};

/** `none`: its bot is off or was removed. `expired`: idle for too long, so it is over for the next message. */
export type Attention = 'none' | 'open' | 'expired';

export interface ChatbotControllerInterface {
  integrationEnabled: boolean;
  botRepository: any;
  settingsRepository: any;
  sessionRepository: any;
  userMessageDebounce: { [key: string]: { message: string; timeoutId: NodeJS.Timeout } };

  createBot(instance: InstanceDto, data: any): Promise<any>;
  findBot(instance: InstanceDto): Promise<any>;
  fetchBot(instance: InstanceDto, botId: string): Promise<any>;
  updateBot(instance: InstanceDto, botId: string, data: any): Promise<any>;
  deleteBot(instance: InstanceDto, botId: string): Promise<any>;

  settings(instance: InstanceDto, data: any): Promise<any>;
  fetchSettings(instance: InstanceDto): Promise<any>;

  changeStatus(instance: InstanceDto, botId: string, status: string): Promise<any>;
  fetchSessions(instance: InstanceDto, botId: string, remoteJid?: string): Promise<any>;
  ignoreJid(instance: InstanceDto, data: any): Promise<any>;

  emit(data: EmitData): Promise<void>;
}

export class ChatbotController {
  public prismaRepository: PrismaRepository;
  public waMonitor: WAMonitoringService;

  public readonly logger = new Logger('ChatbotController');

  constructor(prismaRepository: PrismaRepository, waMonitor: WAMonitoringService) {
    this.prisma = prismaRepository;
    this.monitor = waMonitor;
  }

  public set prisma(prisma: PrismaRepository) {
    this.prismaRepository = prisma;
  }

  public get prisma() {
    return this.prismaRepository;
  }

  public set monitor(waMonitor: WAMonitoringService) {
    this.waMonitor = waMonitor;
  }

  public get monitor() {
    return this.waMonitor;
  }

  public async emit({
    instance,
    remoteJid,
    msg,
    pushName,
    isIntegration = false,
  }: {
    instance: InstanceDto;
    remoteJid: string;
    msg: any;
    pushName?: string;
    isIntegration?: boolean;
  }): Promise<void> {
    const emitData = {
      instance,
      remoteJid,
      msg,
      pushName,
      isIntegration,
    };
    for (const integration of this.integrations()) integration.emit(emitData);
  }

  private integrations() {
    return [
      evolutionBotController,
      typebotController,
      openaiController,
      difyController,
      n8nController,
      evoaiController,
      flowiseController,
    ];
  }

  /** Every integration sees every message, so a fallback asks first whether another one has a bot for it. */
  protected async isTakenByAnother(
    content: string,
    instance: InstanceDto,
    addresses: string | string[],
    only: { withTrigger?: boolean; fromMe?: boolean },
  ): Promise<boolean> {
    for (const integration of this.integrations()) {
      if ((integration as ChatbotController) === this) continue;
      try {
        if (await integration.takes(content, instance, addresses, only)) return true;
      } catch (error) {
        // A trigger that cannot be read is no reason for the others to be silent.
        this.logger.error(error);
      }
    }
    return false;
  }

  /** Drops the messages that a bot is grouping for its next answer, in whichever integration. */
  protected stopWaitingEverywhere(chat: string) {
    for (const integration of this.integrations()) integration.stopWaiting(chat);
  }

  /** What the bot that has this open conversation does with it, in whichever integration. */
  protected async attention(session: IntegrationSession, instance: InstanceDto): Promise<Attention> {
    for (const integration of this.integrations()) {
      const attention = await integration.attends(session, instance);
      if (attention !== 'none') return attention;
    }
    return 'none';
  }

  public processDebounce(
    userMessageDebounce: any,
    content: string,
    debounceKey: string,
    debounceTime: number,
    callback: any,
  ) {
    if (userMessageDebounce[debounceKey]) {
      userMessageDebounce[debounceKey].message += `\n${content}`;
      this.logger.log('Message debounced');
      clearTimeout(userMessageDebounce[debounceKey].timeoutId);
    } else {
      userMessageDebounce[debounceKey] = {
        message: content,
        timeoutId: null,
      };
    }

    userMessageDebounce[debounceKey].timeoutId = setTimeout(() => {
      const myQuestion = userMessageDebounce[debounceKey].message;
      this.logger.log('Debounce complete. Processing message');

      delete userMessageDebounce[debounceKey];
      callback(myQuestion);
    }, debounceTime * 1000);
  }

  /** With every address of the chat: whoever writes from a LID can be in the list by their number. */
  public checkIgnoreJids(ignoreJids: any, addresses: string | string[]) {
    const jids = [addresses].flat();
    if (!isIgnoredJid(ignoreJids, ...jids)) return false;

    this.logger.warn('Ignoring message from jid: ' + jids[0]);
    return true;
  }

  public async getSession(remoteJid: string, instance: InstanceDto) {
    let session = await this.prismaRepository.integrationSession.findFirst({
      where: {
        remoteJid: remoteJid,
        instanceId: instance.instanceId,
      },
      orderBy: { createdAt: 'desc' },
    });

    if (session) {
      if (session.status !== 'closed' && !session.botId) {
        this.logger.warn('Session is already opened in another integration');
        return null;
      } else if (!session.botId) {
        session = null;
      }
    }

    return session;
  }

  public async findBotTrigger(
    botRepository: any,
    content: string,
    instance: InstanceDto,
    session?: IntegrationSession,
    canAttend?: (bot: any) => boolean,
  ) {
    let findBot: any = null;

    if (!session) {
      findBot = await findBotByTrigger(botRepository, content, instance.instanceId, canAttend);

      if (!findBot) {
        return null;
      }
    } else {
      findBot = await botRepository.findFirst({
        where: {
          id: session.botId,
          instanceId: instance.instanceId,
          enabled: true,
        },
      });
    }

    return findBot;
  }
}
