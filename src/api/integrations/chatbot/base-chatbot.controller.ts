// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { IgnoreJidDto } from '@api/dto/chatbot.dto';
import { InstanceDto } from '@api/dto/instance.dto';
import { PrismaRepository } from '@api/repository/repository.service';
import { WAMonitoringService } from '@api/services/monitor.service';
import { Events } from '@api/types/wa.types';
import { Logger } from '@config/logger.config';
import { BadRequestException, NotFoundException } from '@exceptions';
import { IntegrationSession, TriggerOperator, TriggerType } from '@prisma/client';
import { getConversationMessage } from '@utils/getConversationMessage';

import { BaseChatbotDto } from './base-chatbot.dto';
import { Attention, ChatbotController, ChatbotControllerInterface, EmitData } from './chatbot.controller';
import { lastReplies } from './last-replies';
import { ReplyLimit } from './reply-limit';
import { isExpired } from './session-expiry';

// Common settings interface for all chatbot integrations
export interface ChatbotSettings {
  expire: number;
  keywordFinish: string;
  delayMessage: number;
  unknownMessage: string;
  listeningFromMe: boolean;
  stopBotFromMe: boolean;
  keepOpen: boolean;
  debounceTime: number;
  ignoreJids: string[];
  splitMessages: boolean;
  timePerChar: number;
  [key: string]: any;
}

// Common bot properties for all chatbot integrations
export interface BaseBotData {
  enabled?: boolean;
  description: string;
  expire?: number;
  keywordFinish?: string;
  delayMessage?: number;
  unknownMessage?: string;
  listeningFromMe?: boolean;
  stopBotFromMe?: boolean;
  keepOpen?: boolean;
  debounceTime?: number;
  triggerType: string | TriggerType;
  triggerOperator?: string | TriggerOperator;
  triggerValue?: string;
  ignoreJids?: string[];
  splitMessages?: boolean;
  timePerChar?: number;
  [key: string]: any;
}

const MAX_REGEX_LENGTH = 500;
const MAX_TRIGGER_LENGTH = 10_000;

// A provider that never answers does not keep the chat from the other integrations for longer.
const BUSY_MS = 10 * 60_000;

const takesEverything = (bot: { triggerType?: string }) => bot.triggerType === 'all' || bot.triggerType === 'none';

/** An audio, and what stands for it in the grouped text. */
type GroupedAudio = { audio: any; mark: string };

type BusyChat = {
  by: unknown;
  botId: string | null;
  uses: number;
  since: number;
  stop: AbortController;
  stopBotFromMe?: boolean;
};

export abstract class BaseChatbotController<BotType = any, BotData extends BaseChatbotDto = BaseChatbotDto>
  extends ChatbotController
  implements ChatbotControllerInterface
{
  public readonly logger: Logger;

  integrationEnabled: boolean;
  botRepository: any;
  settingsRepository: any;
  sessionRepository: any;
  userMessageDebounce: { [key: string]: { message: string; timeoutId: NodeJS.Timeout } } = {};

  // The bots that wait for more messages, by the same key as their messages.
  private readonly waitingBots = new Map<
    string,
    { stopBotFromMe: boolean; image?: any; audios: GroupedAudio[]; busy: BusyChat }
  >();

  private readonly replyLimit = new ReplyLimit();

  // Every integration gets every message at once. The first one that has a bot for it keeps the message, and the chat
  // until it has answered: the conversation is not stored before that.
  private static readonly takenMessages = new WeakMap<object, unknown>();
  private static readonly busyChats = new Map<string, BusyChat>();

  // Whether the bot gets the messages without any text to read, like a sticker.
  protected readonly answersWithoutText: boolean = false;

  // Name of the integration, to be set by the derived class
  protected abstract readonly integrationName: string;

  // Method to process bot-specific logic
  protected abstract processBot(
    waInstance: any,
    remoteJid: string,
    bot: BotType,
    session: any,
    settings: ChatbotSettings,
    content: string,
    pushName?: string,
    msg?: any,
  ): Promise<void>;

  // Method to get the fallback bot ID from settings
  protected abstract getFallbackBotId(settings: any): string | undefined;

  constructor(prismaRepository: PrismaRepository, waMonitor: WAMonitoringService) {
    super(prismaRepository, waMonitor);

    this.sessionRepository = this.prismaRepository.integrationSession;
  }

  /** What was asked for wrongly says why. The rest is only told to the log. */
  protected fail(error: any, message: string): never {
    if (error?.status === 400 || error?.status === 404) throw error;
    this.logger.error(error);
    throw new Error(message);
  }

  /** Its field has two names, and the validators know the old one. Only the current one, empty, takes the bot away. */
  protected fallbackOf(data: any): string | null | undefined {
    if (data.fallbackId !== undefined) return data.fallbackId || null;
    return data[this.getFallbackFieldName()] || data.botIdFallback || undefined;
  }

  // The rows of another instance answer as missing, so their ids cannot be probed.
  protected async givenFallback(instanceId: string, data: any): Promise<string | null | undefined> {
    const fallbackId = this.fallbackOf(data);
    if (!fallbackId) return fallbackId;

    const bot = await this.botRepository.findFirst({ where: { id: fallbackId, instanceId } });
    if (bot) return fallbackId;
    if (data.fallbackId !== undefined) throw new BadRequestException(`${this.integrationName} fallback not found`);

    // The old name was never read: who still sends it with a bot that is gone keeps saving the rest.
    this.logger.warn(`${this.integrationName} fallback not found: ${fallbackId}`);
    return undefined;
  }

  // A pattern that cannot be read would leave the instance without this bot and the ones that are looked up after it.
  private assertTrigger({ triggerType, triggerOperator, triggerValue }: BotData) {
    // Every trigger is compared with every message.
    if (triggerValue?.length > MAX_TRIGGER_LENGTH)
      throw new BadRequestException(`The trigger is over ${MAX_TRIGGER_LENGTH} characters`);
    if (triggerType === 'keyword' && !(triggerOperator && triggerValue))
      throw new BadRequestException('Trigger operator and value are required');
    if (triggerType === 'advanced' && !triggerValue) throw new BadRequestException('Trigger value is required');
    if (triggerType !== 'keyword' || triggerOperator !== 'regex') return;

    if (triggerValue.length > MAX_REGEX_LENGTH)
      throw new BadRequestException(`The regular expression of the trigger is over ${MAX_REGEX_LENGTH} characters`);
    try {
      new RegExp(triggerValue);
    } catch {
      throw new BadRequestException('The trigger is not a valid regular expression');
    }
  }

  /** The trigger is complete, and no other bot of the instance has it. */
  protected async assertFreeTrigger(instanceId: string, data: BotData, botId?: string) {
    this.assertTrigger(data);

    const { triggerType, triggerOperator, triggerValue } = data;
    const others = { instanceId, ...(botId && { id: { not: botId } }) };

    if (triggerType === 'all') {
      const bot = await this.botRepository.findFirst({ where: { ...others, enabled: true, triggerType } });
      if (bot)
        throw new BadRequestException(
          `You already have a ${this.integrationName} with an "All" trigger, you cannot have more bots while it is active`,
        );
    }

    if (triggerType === 'keyword' || triggerType === 'advanced') {
      const operator = triggerType === 'keyword' ? { triggerOperator } : {};
      const bot = await this.botRepository.findFirst({ where: { ...others, ...operator, triggerValue } });
      if (bot) throw new BadRequestException('Trigger already exists');
    }
  }

  // Base create bot implementation
  public async createBot(instance: InstanceDto, data: BotData) {
    if (!this.integrationEnabled) throw new BadRequestException(`${this.integrationName} is disabled`);

    const instanceId = await this.prismaRepository.instance
      .findFirst({
        where: {
          name: instance.instanceName,
        },
      })
      .then((instance) => instance.id);

    // Before the settings are stored: a request that is refused leaves nothing behind.
    await this.assertFreeTrigger(instanceId, data);

    // Set default settings if not provided
    if (
      !data.expire ||
      !data.keywordFinish ||
      !data.delayMessage ||
      !data.unknownMessage ||
      !data.listeningFromMe ||
      !data.stopBotFromMe ||
      !data.keepOpen ||
      !data.debounceTime ||
      !data.ignoreJids ||
      !data.splitMessages ||
      !data.timePerChar
    ) {
      const defaultSettingCheck = await this.settingsRepository.findFirst({
        where: {
          instanceId: instanceId,
        },
      });

      if (data.expire === undefined || data.expire === null) data.expire = defaultSettingCheck?.expire;
      if (data.keywordFinish === undefined || data.keywordFinish === null)
        data.keywordFinish = defaultSettingCheck?.keywordFinish;
      if (data.delayMessage === undefined || data.delayMessage === null)
        data.delayMessage = defaultSettingCheck?.delayMessage;
      if (data.unknownMessage === undefined || data.unknownMessage === null)
        data.unknownMessage = defaultSettingCheck?.unknownMessage;
      if (data.listeningFromMe === undefined || data.listeningFromMe === null)
        data.listeningFromMe = defaultSettingCheck?.listeningFromMe;
      if (data.stopBotFromMe === undefined || data.stopBotFromMe === null)
        data.stopBotFromMe = defaultSettingCheck?.stopBotFromMe;
      if (data.keepOpen === undefined || data.keepOpen === null) data.keepOpen = defaultSettingCheck?.keepOpen;
      if (data.debounceTime === undefined || data.debounceTime === null)
        data.debounceTime = defaultSettingCheck?.debounceTime;
      // ignoreJids is not copied: a bot without a list of its own follows the one of the settings, also when it changes.
      if (data.splitMessages === undefined || data.splitMessages === null)
        data.splitMessages = defaultSettingCheck?.splitMessages ?? false;
      if (data.timePerChar === undefined || data.timePerChar === null)
        data.timePerChar = defaultSettingCheck?.timePerChar ?? 0;

      if (!defaultSettingCheck) {
        await this.settings(instance, {
          expire: data.expire,
          keywordFinish: data.keywordFinish,
          delayMessage: data.delayMessage,
          unknownMessage: data.unknownMessage,
          listeningFromMe: data.listeningFromMe,
          stopBotFromMe: data.stopBotFromMe,
          keepOpen: data.keepOpen,
          debounceTime: data.debounceTime,
          ignoreJids: data.ignoreJids,
          splitMessages: data.splitMessages,
          timePerChar: data.timePerChar,
        });
      }
    }

    // Derived classes should implement the specific duplicate checking before calling this method
    // and add bot-specific fields to the data object

    try {
      const botData = {
        enabled: data?.enabled,
        description: data.description,
        expire: data.expire,
        keywordFinish: data.keywordFinish,
        delayMessage: data.delayMessage,
        unknownMessage: data.unknownMessage,
        listeningFromMe: data.listeningFromMe,
        stopBotFromMe: data.stopBotFromMe,
        keepOpen: data.keepOpen,
        debounceTime: data.debounceTime,
        instanceId: instanceId,
        triggerType: data.triggerType,
        triggerOperator: data.triggerOperator,
        triggerValue: data.triggerValue,
        ignoreJids: data.ignoreJids,
        splitMessages: data.splitMessages,
        timePerChar: data.timePerChar,
        ...this.getAdditionalBotData(data),
      };

      const bot = await this.botRepository.create({
        data: botData,
      });

      return bot;
    } catch (error) {
      this.logger.error(error);
      throw new Error(`Error creating ${this.integrationName}`);
    }
  }

  // Additional fields needed for specific bot types
  protected abstract getAdditionalBotData(data: BotData): Record<string, any>;

  // Common implementation for findBot
  public async findBot(instance: InstanceDto) {
    if (!this.integrationEnabled) throw new BadRequestException(`${this.integrationName} is disabled`);

    const instanceId = await this.prismaRepository.instance
      .findFirst({
        where: {
          name: instance.instanceName,
        },
      })
      .then((instance) => instance.id);

    try {
      const bots = await this.botRepository.findMany({
        where: {
          instanceId: instanceId,
        },
      });

      return bots;
    } catch (error) {
      this.logger.error(error);
      throw new Error(`Error finding ${this.integrationName}`);
    }
  }

  // Common implementation for fetchBot
  public async fetchBot(instance: InstanceDto, botId: string) {
    if (!this.integrationEnabled) throw new BadRequestException(`${this.integrationName} is disabled`);

    try {
      const owner = await this.prismaRepository.instance.findUnique({ where: { name: instance.instanceName } });

      return await this.botRepository.findFirst({ where: { id: botId, instanceId: owner.id } });
    } catch (error) {
      this.logger.error(error);
      throw new Error(`Error fetching ${this.integrationName}`);
    }
  }

  // Common implementation for settings
  public async settings(instance: InstanceDto, data: any) {
    if (!this.integrationEnabled) throw new BadRequestException(`${this.integrationName} is disabled`);

    try {
      const instanceId = await this.prismaRepository.instance
        .findFirst({
          where: {
            name: instance.instanceName,
          },
        })
        .then((instance) => instance.id);

      const fallbackId = await this.givenFallback(instanceId, data);

      const existingSettings = await this.settingsRepository.findFirst({
        where: {
          instanceId: instanceId,
        },
      });

      // Get the name of the fallback field for this integration type
      const fallbackFieldName = this.getFallbackFieldName();

      const settingsData = {
        expire: data.expire,
        keywordFinish: data.keywordFinish,
        delayMessage: data.delayMessage,
        unknownMessage: data.unknownMessage,
        listeningFromMe: data.listeningFromMe,
        stopBotFromMe: data.stopBotFromMe,
        keepOpen: data.keepOpen,
        debounceTime: data.debounceTime,
        ignoreJids: data.ignoreJids,
        splitMessages: data.splitMessages,
        timePerChar: data.timePerChar,
        [fallbackFieldName]: fallbackId, // Use the correct field name dynamically
      };

      if (existingSettings) {
        const settings = await this.settingsRepository.update({
          where: {
            id: existingSettings.id,
          },
          data: settingsData,
        });

        // Map the specific fallback field to a generic 'fallbackId' in the response
        return {
          ...settings,
          fallbackId: settings[fallbackFieldName],
        };
      } else {
        const settings = await this.settingsRepository.create({
          data: {
            ...settingsData,
            instanceId,
          },
        });

        // Map the specific fallback field to a generic 'fallbackId' in the response
        return {
          ...settings,
          fallbackId: settings[fallbackFieldName],
        };
      }
    } catch (error) {
      this.fail(error, 'Error setting default settings');
    }
  }

  // Abstract method to get the field name for the fallback ID
  protected abstract getFallbackFieldName(): string;

  // Abstract method to get the integration type (dify, n8n, evoai, etc.)
  protected abstract getIntegrationType(): string;

  // Common implementation for fetchSettings
  public async fetchSettings(instance: InstanceDto) {
    if (!this.integrationEnabled) throw new BadRequestException(`${this.integrationName} is disabled`);

    try {
      const instanceId = await this.prismaRepository.instance
        .findFirst({
          where: {
            name: instance.instanceName,
          },
        })
        .then((instance) => instance.id);

      const settings = await this.settingsRepository.findFirst({
        where: {
          instanceId: instanceId,
        },
        include: {
          Fallback: true,
        },
      });

      // Get the name of the fallback field for this integration type
      const fallbackFieldName = this.getFallbackFieldName();

      if (!settings) {
        return {
          expire: 300,
          keywordFinish: 'bye',
          delayMessage: 1000,
          unknownMessage: 'Sorry, I dont understand',
          listeningFromMe: true,
          stopBotFromMe: true,
          keepOpen: false,
          debounceTime: 1,
          ignoreJids: [],
          splitMessages: false,
          timePerChar: 0,
          fallbackId: '',
          fallback: null,
        };
      }

      // Return with standardized fallbackId field
      return {
        ...settings,
        fallbackId: settings[fallbackFieldName],
        ...this.ownFallback(settings, instanceId),
      };
    } catch (error) {
      this.logger.error(error);
      throw new Error('Error fetching settings');
    }
  }

  // Settings stored before the ownership check may still point to a bot of another instance.
  private ownFallback(settings: any, instanceId: string) {
    const fallback = settings.Fallback?.instanceId === instanceId ? settings.Fallback : null;
    return { Fallback: fallback, fallback };
  }

  // Common implementation for changeStatus
  public async changeStatus(instance: InstanceDto, data: any) {
    if (!this.integrationEnabled) throw new BadRequestException(`${this.integrationName} is disabled`);

    try {
      const instanceId = await this.prismaRepository.instance
        .findFirst({
          where: {
            name: instance.instanceName,
          },
        })
        .then((instance) => instance.id);

      const defaultSettingCheck = await this.settingsRepository.findFirst({
        where: {
          instanceId,
        },
      });

      const remoteJid = data.remoteJid;
      const status = data.status;
      const session = await this.getSession(remoteJid, { instanceName: instance.instanceName, instanceId });

      if (this.integrationName === 'Typebot') {
        const typebotData = {
          remoteJid: remoteJid,
          status: status,
          session,
        };
        this.waMonitor.waInstances[instance.instanceName].sendDataWebhook(Events.TYPEBOT_CHANGE_STATUS, typebotData);
      }

      const { busyChats } = BaseChatbotController;
      const chat = `${instanceId}:${remoteJid}`;
      if (data.stopReply) {
        busyChats.get(chat)?.stop.abort();
        busyChats.delete(chat);
      } else if (status === 'paused' && busyChats.has(chat)) busyChats.get(chat).botId = null;
      else if (status !== 'opened') busyChats.delete(chat);

      if (status === 'opened' || data.stopReply) lastReplies.stop(lastReplies.of(instanceId, remoteJid));
      else await this.allowLastReply(instanceId, remoteJid);
      if (data.stopReply) this.stopWaitingEverywhere(chat);

      if (status === 'delete') {
        await this.sessionRepository.deleteMany({
          where: {
            instanceId: instanceId,
            remoteJid: remoteJid,
            botId: { not: null },
          },
        });

        return { bot: { remoteJid: remoteJid, status: status } };
      }

      if (status === 'closed') {
        if (defaultSettingCheck?.keepOpen) {
          await this.sessionRepository.updateMany({
            where: {
              instanceId: instanceId,
              remoteJid: remoteJid,
              botId: { not: null },
            },
            data: {
              status: 'closed',
            },
          });
        } else {
          await this.sessionRepository.deleteMany({
            where: {
              instanceId: instanceId,
              remoteJid: remoteJid,
              botId: { not: null },
            },
          });
        }

        return { bot: { ...instance, bot: { remoteJid: remoteJid, status: status } } };
      } else {
        const session = await this.sessionRepository.updateMany({
          where: {
            instanceId: instanceId,
            remoteJid: remoteJid,
            botId: { not: null },
            // A conversation that ended stays so.
            ...(status === 'opened' ? { status: 'paused' } : {}),
          },
          data: {
            status: status,
          },
        });

        const botData = {
          remoteJid: remoteJid,
          status: status,
          session,
        };

        return { bot: { ...instance, bot: botData } };
      }
    } catch (error) {
      this.logger.error(error);
      throw new Error(`Error changing ${this.integrationName} status`);
    }
  }

  // Common implementation for fetchSessions
  public async fetchSessions(instance: InstanceDto, botId: string, remoteJid?: string) {
    if (!this.integrationEnabled) throw new BadRequestException(`${this.integrationName} is disabled`);

    try {
      const instanceId = await this.prismaRepository.instance
        .findFirst({
          where: {
            name: instance.instanceName,
          },
        })
        .then((instance) => instance.id);

      const bot = await this.botRepository.findFirst({
        where: {
          id: botId,
        },
      });

      // Get the integration type (dify, n8n, evoai, etc.)
      const integrationType = this.getIntegrationType();

      return await this.sessionRepository.findMany({
        where: {
          instanceId: instanceId,
          remoteJid,
          botId: bot?.instanceId === instanceId ? botId : { not: null },
          type: integrationType,
        },
      });
    } catch (error) {
      this.logger.error(error);
      throw new Error('Error fetching sessions');
    }
  }

  // Common implementation for ignoreJid
  public async ignoreJid(instance: InstanceDto, data: IgnoreJidDto) {
    if (!this.integrationEnabled) throw new BadRequestException(`${this.integrationName} is disabled`);

    try {
      const instanceId = await this.prismaRepository.instance
        .findFirst({
          where: {
            name: instance.instanceName,
          },
        })
        .then((instance) => instance.id);

      const settings = await this.settingsRepository.findFirst({
        where: {
          instanceId: instanceId,
        },
      });

      if (!settings) {
        if (data.action !== 'add') return { ignoreJids: [] };
        return { ignoreJids: (await this.settings(instance, { ignoreJids: [data.remoteJid] })).ignoreJids };
      }

      let ignoreJids: any = settings?.ignoreJids || [];

      if (data.action === 'add') {
        if (ignoreJids.includes(data.remoteJid)) return { ignoreJids: ignoreJids };

        ignoreJids.push(data.remoteJid);
      } else {
        ignoreJids = ignoreJids.filter((jid) => jid !== data.remoteJid);
      }

      const updateSettings = await this.settingsRepository.update({
        where: {
          id: settings.id,
        },
        data: {
          ignoreJids: ignoreJids,
        },
      });

      return {
        ignoreJids: updateSettings.ignoreJids,
      };
    } catch (error) {
      this.fail(error, 'Error setting default settings');
    }
  }

  // Base implementation for updateBot
  public async updateBot(instance: InstanceDto, botId: string, data: BotData) {
    if (!this.integrationEnabled) throw new BadRequestException(`${this.integrationName} is disabled`);

    try {
      const instanceId = await this.prismaRepository.instance
        .findFirst({
          where: {
            name: instance.instanceName,
          },
        })
        .then((instance) => instance.id);

      const bot = await this.botRepository.findFirst({
        where: {
          id: botId,
        },
      });

      if (bot?.instanceId !== instanceId) throw new NotFoundException(`${this.integrationName} not found`);

      await this.assertFreeTrigger(instanceId, data, botId);

      // Let subclasses check for integration-specific duplicates
      await this.validateNoDuplicatesOnUpdate(botId, instanceId, data);

      // Combine common fields with bot-specific fields
      const updateData = {
        enabled: data?.enabled,
        description: data.description,
        expire: data.expire,
        keywordFinish: data.keywordFinish,
        delayMessage: data.delayMessage,
        unknownMessage: data.unknownMessage,
        listeningFromMe: data.listeningFromMe,
        stopBotFromMe: data.stopBotFromMe,
        keepOpen: data.keepOpen,
        debounceTime: data.debounceTime,
        instanceId: instanceId,
        triggerType: data.triggerType,
        triggerOperator: data.triggerOperator,
        triggerValue: data.triggerValue,
        ignoreJids: data.ignoreJids,
        splitMessages: data.splitMessages,
        timePerChar: data.timePerChar,
        ...this.getAdditionalUpdateFields(data),
      };

      const updatedBot = await this.botRepository.update({
        where: {
          id: botId,
        },
        data: updateData,
      });

      return updatedBot;
    } catch (error) {
      this.fail(error, `Error updating ${this.integrationName}`);
    }
  }

  // Abstract method for validating bot-specific duplicates on update
  protected abstract validateNoDuplicatesOnUpdate(botId: string, instanceId: string, data: BotData): Promise<void>;

  // Abstract method for getting additional fields for update
  protected abstract getAdditionalUpdateFields(data: BotData): Record<string, any>;

  // Base implementation for deleteBot
  public async deleteBot(instance: InstanceDto, botId: string) {
    if (!this.integrationEnabled) throw new BadRequestException(`${this.integrationName} is disabled`);

    try {
      const instanceId = await this.prismaRepository.instance
        .findFirst({
          where: {
            name: instance.instanceName,
          },
        })
        .then((instance) => instance.id);

      const bot = await this.botRepository.findFirst({
        where: {
          id: botId,
        },
      });

      if (bot?.instanceId !== instanceId) throw new NotFoundException(`${this.integrationName} not found`);

      await this.prismaRepository.integrationSession.deleteMany({
        where: {
          botId: botId,
        },
      });

      await this.botRepository.delete({
        where: {
          id: botId,
        },
      });

      return { bot: { id: botId } };
    } catch (error) {
      this.fail(error, `Error deleting ${this.integrationName} bot`);
    }
  }

  // The oldest sessions have no type.
  private async isOwnSession(session: IntegrationSession, instance: InstanceDto): Promise<boolean> {
    if (session.type) return session.type === this.getIntegrationType();
    return !!(await this.botRepository.findFirst({
      where: { id: session.botId, instanceId: instance.instanceId },
    }));
  }

  /** Whether a bot can take a message of this chat, for the search of the one that does. */
  private canAttend(addresses: string | string[], fromMe: boolean, settings: any) {
    return (bot: any) =>
      !this.checkIgnoreJids(bot.ignoreJids, addresses) &&
      (!fromMe || !!(bot.listeningFromMe ?? settings?.listeningFromMe));
  }

  /** Whether a bot of this integration starts with this message, without its fallback. */
  public async takes(
    content: string,
    instance: InstanceDto,
    addresses: string | string[],
    only: { withTrigger?: boolean; fromMe?: boolean },
  ): Promise<boolean> {
    if (!this.integrationEnabled || (!content && !this.answersWithoutText)) return false;

    const settings = await this.settingsRepository.findFirst({ where: { instanceId: instance.instanceId } });
    const canAttend = this.canAttend(addresses, only.fromMe, settings);
    const bot = await this.findBotTrigger(this.botRepository, content, instance, null, canAttend);
    if (!bot || !canAttend(bot)) return false;
    if (only.withTrigger && takesEverything(bot)) return false;
    return !this.checkIgnoreJids(settings?.ignoreJids, addresses);
  }

  /** Whether this integration has the conversation, with its bot still on, and whether it has expired. */
  public async attends(session: IntegrationSession, instance: InstanceDto): Promise<Attention> {
    if (!this.integrationEnabled || (session.type && session.type !== this.getIntegrationType())) return 'none';

    const { instanceId } = instance;
    const bot = await this.botRepository.findFirst({ where: { id: session.botId, instanceId, enabled: true } });
    if (!bot) return 'none';

    const expire = bot.expire ?? (await this.settingsRepository.findFirst({ where: { instanceId } }))?.expire;
    return isExpired(session, expire) ? 'expired' : 'open';
  }

  /** Keeps the chat for this integration, or gives null when another one has it. Messages grouped are one use. */
  private take(chat: string, msg: object, botId: string | null, grouped?: BusyChat): BusyChat | null {
    const { takenMessages, busyChats } = BaseChatbotController;
    if ((takenMessages.get(msg) ?? this) !== this) return null;

    let busy = busyChats.get(chat);
    if (busy && busy.by !== this) {
      if (Date.now() - busy.since < BUSY_MS) return null;
      busy = undefined;
    }

    takenMessages.set(msg, this);
    if (!busy) busyChats.set(chat, (busy = { by: this, botId, uses: 0, since: 0, stop: new AbortController() }));
    busy.since = Date.now();
    // Null once there is a conversation: after it ends, the next message needs its trigger.
    busy.botId = botId;
    if (grouped === busy) return busy;
    busy.uses += 1;
    return busy;
  }

  private release(chat: string, busy: BusyChat) {
    const { busyChats } = BaseChatbotController;
    busy.uses -= 1;
    if (busy.uses === 0 && busyChats.get(chat) === busy) busyChats.delete(chat);
  }

  protected async allowLastReply(instanceId: string, remoteJid: string) {
    const where = { instanceId, remoteJid, status: 'opened' as const, botId: { not: null } };
    lastReplies.allow(await this.prismaRepository.integrationSession.findMany({ where }));
  }

  protected async stopOwnReplies(instance: InstanceDto, remoteJid: string) {
    for (const session of lastReplies.of(instance.instanceId, remoteJid))
      if (await this.isOwnSession(session, instance)) lastReplies.stop([session]);
  }

  /** A conversation started from the API does not wait for the bot that had the chat before. */
  protected freeChat(instanceId: string, remoteJid: string) {
    BaseChatbotController.busyChats.delete(`${instanceId}:${remoteJid}`);
  }

  /** The bot of this integration that is busy with the first message of the chat, or waits for more. */
  private async startingBot(chat: string, { instanceId }: InstanceDto) {
    const busy = BaseChatbotController.busyChats.get(chat);
    if (busy?.by !== this || !busy.botId || Date.now() - busy.since >= BUSY_MS) return null;
    return this.botRepository.findFirst({ where: { id: busy.botId, instanceId, enabled: true } });
  }

  /** Another bot goes on with the chat, so the conversation that had expired does not stay open. */
  private async closeExpired({ id }: IntegrationSession) {
    try {
      const where = { id, status: 'opened' as const };
      await this.prismaRepository.integrationSession.updateMany({ where, data: { status: 'closed' } });
    } catch (error) {
      this.logger.error(error);
    }
  }

  // The owner can answer by hand also in a closed conversation, or in one whose bot is off.
  private async pausesOnOwnMessage(session: IntegrationSession, instance: InstanceDto, settings: any) {
    const bot = await this.botRepository.findFirst({
      where: { id: session.botId, instanceId: instance.instanceId },
    });
    return !!(bot && (bot.stopBotFromMe ?? settings?.stopBotFromMe));
  }

  private async pauseSession(session: IntegrationSession, instance: InstanceDto, remoteJid: string) {
    await this.prismaRepository.integrationSession.update({
      where: {
        id: session.id,
      },
      data: {
        status: 'paused',
      },
    });
    // Two messages at once can open two conversations with the same contact.
    await this.prismaRepository.integrationSession.updateMany({
      where: { instanceId: instance.instanceId, remoteJid, status: 'opened', botId: { not: null } },
      data: { status: 'paused' },
    });
    // A change through the API can have come at the same time.
    lastReplies.stop(lastReplies.of(instance.instanceId, remoteJid));

    if (this.integrationName === 'Typebot') {
      const typebotData = {
        remoteJid: remoteJid,
        status: 'paused',
        session,
      };
      this.waMonitor.waInstances[instance.instanceName].sendDataWebhook(Events.TYPEBOT_CHANGE_STATUS, typebotData);
    }
  }

  public stopWaiting(debounceKey: string) {
    clearTimeout(this.userMessageDebounce[debounceKey]?.timeoutId);
    delete this.userMessageDebounce[debounceKey];
    const waiting = this.waitingBots.get(debounceKey);
    this.waitingBots.delete(debounceKey);
    if (waiting) this.release(debounceKey, waiting.busy);
  }

  /** The owner answers while the bot is still with the first message, so there is no conversation to pause yet. */
  private stopStarting(chat: string) {
    const { busyChats } = BaseChatbotController;
    const busy = busyChats.get(chat);
    if (busy?.by !== this || !busy.stopBotFromMe) return;

    busy.stop.abort();
    busyChats.delete(chat);
  }

  // The owner can pause or end a conversation while its bot waits for more messages.
  private endedMeanwhile(before: IntegrationSession | null, now: IntegrationSession | null) {
    if (now?.status === 'paused') return true;
    return !!before && (now?.id !== before.id || now.status !== 'opened');
  }

  // Base implementation for emit
  public async emit({ instance, remoteJid, msg }: EmitData, isAgain = false) {
    if (!this.integrationEnabled) return;

    // Statuses, broadcast lists and channels are not conversations.
    if (/@(broadcast|newsletter)$/.test(remoteJid)) return;

    try {
      const settings = await this.settingsRepository.findFirst({
        where: {
          instanceId: instance.instanceId,
        },
      });

      const addresses = [remoteJid, msg.key?.remoteJidAlt].filter(Boolean);
      if (this.checkIgnoreJids(settings?.ignoreJids, addresses)) return;

      // The same contact can write to several instances: each one waits for its own messages.
      const debounceKey = `${instance.instanceId}:${remoteJid}`;

      if (msg.key?.fromMe && this.waitingBots.get(debounceKey)?.stopBotFromMe) this.stopWaiting(debounceKey);
      if (msg.key?.fromMe) this.stopStarting(debounceKey);

      // The owner answers: neither does the last reply go out that a change through the API had allowed.
      if (msg.key?.fromMe) lastReplies.stop(lastReplies.of(instance.instanceId, remoteJid));

      const stored = await this.getSession(remoteJid, instance);

      // Only the owner ends a pause: no integration answers, whichever one was talking.
      if (stored?.status === 'paused' && !msg.key?.fromMe) return;

      // One conversation, one bot: the message is for the integration that has it open.
      const isOwn = stored && (await this.isOwnSession(stored, instance));
      if (stored?.status === 'paused' && !isOwn) return;
      const attention = stored?.status === 'opened' ? await this.attention(stored, instance) : 'none';
      // A message of the owner pauses it instead, as in any other conversation.
      const expired = attention === 'expired' && !msg.key?.fromMe;
      if (!isOwn && attention !== 'none' && !expired) return;

      if (isOwn && msg.key?.fromMe && (await this.pausesOnOwnMessage(stored, instance, settings))) {
        await this.pauseSession(stored, instance, remoteJid);
        return;
      }

      // A closed conversation is over: the next one needs its trigger, as the first one did.
      let session = isOwn && stored.status !== 'closed' ? stored : null;

      // After the pause: a reaction or a sticker of the owner stops the bot like any other message.
      if (msg.message?.reactionMessage) return;

      const content = getConversationMessage(msg);
      if (!content && !this.answersWithoutText) return;

      // Get integration type
      // const integrationType = this.getIntegrationType();

      // Find a bot for this message
      const hasChat = () => BaseChatbotController.busyChats.get(debounceKey)?.by === this;
      const canAttend = this.canAttend(addresses, msg.key?.fromMe, settings);
      const find = (of: IntegrationSession | null) =>
        this.findBotTrigger(this.botRepository, content, instance, of, canAttend);
      let findBot: any = await find(expired ? null : session);

      // An expired conversation is over for whoever has a trigger for the message. If nobody has, its bot starts over.
      if (expired && this.checkIgnoreJids(findBot?.ignoreJids, addresses)) findBot = null;
      if (!findBot && expired) findBot = await this.startingBot(debounceKey, instance);
      if (!findBot && expired) {
        if (!isOwn) return;
        if (!hasChat() && (await this.isTakenByAnother(content, instance, addresses, {})) && !hasChat()) return;
        findBot = await find(session);
      }

      // The bot of this conversation was turned off or removed.
      if (!findBot && session) {
        if (session.status === 'paused') return;
        session = null;
        findBot = await find(null);
      }

      // One chat, one bot: until there is a conversation, the one that waits or starts has the next messages too.
      if ((!session || expired) && hasChat()) findBot = (await this.startingBot(debounceKey, instance)) ?? findBot;

      // If no bot is found, try to use fallback
      if (!findBot) {
        const fallback = await this.settingsRepository.findFirst({
          where: {
            instanceId: instance.instanceId,
          },
        });

        // Get the fallback ID for this integration type
        const fallbackId = this.getFallbackBotId(fallback);

        if (fallbackId) {
          if (await this.isTakenByAnother(content, instance, addresses, { fromMe: msg.key?.fromMe })) return;

          const findFallback = await this.botRepository.findFirst({
            where: {
              id: fallbackId,
              instanceId: instance.instanceId,
              enabled: true,
            },
          });

          if (!findFallback)
            this.logger.error(`The fallback bot of ${instance.instanceName} is off or is not one of its own bots`);

          findBot = findFallback;
        } else {
          return;
        }
      }

      // If we still don't have a bot, return
      if (!findBot) {
        return;
      }

      // A new conversation is for the bot whose trigger is this text, before the one that takes everything.
      if ((!session || expired) && !hasChat() && takesEverything(findBot)) {
        const only = { withTrigger: true, fromMe: msg.key?.fromMe };
        if ((await this.isTakenByAnother(content, instance, addresses, only)) && !hasChat()) return;
      }

      // Collect settings with fallbacks to default settings
      let expire = findBot.expire;
      let keywordFinish = findBot.keywordFinish;
      let delayMessage = findBot.delayMessage;
      let unknownMessage = findBot.unknownMessage;
      let listeningFromMe = findBot.listeningFromMe;
      let stopBotFromMe = findBot.stopBotFromMe;
      let keepOpen = findBot.keepOpen;
      let debounceTime = findBot.debounceTime;
      let ignoreJids = findBot.ignoreJids;
      let splitMessages = findBot.splitMessages;
      let timePerChar = findBot.timePerChar;

      if (expire === undefined || expire === null) expire = settings.expire;
      if (keywordFinish === undefined || keywordFinish === null) keywordFinish = settings.keywordFinish;
      if (delayMessage === undefined || delayMessage === null) delayMessage = settings.delayMessage;
      if (unknownMessage === undefined || unknownMessage === null) unknownMessage = settings.unknownMessage;
      if (listeningFromMe === undefined || listeningFromMe === null) listeningFromMe = settings.listeningFromMe;
      if (stopBotFromMe === undefined || stopBotFromMe === null) stopBotFromMe = settings.stopBotFromMe;
      if (keepOpen === undefined || keepOpen === null) keepOpen = settings.keepOpen;
      if (debounceTime === undefined || debounceTime === null) debounceTime = settings.debounceTime;
      if (ignoreJids === undefined || ignoreJids === null) ignoreJids = settings.ignoreJids;
      if (splitMessages === undefined || splitMessages === null) splitMessages = settings?.splitMessages ?? false;
      if (timePerChar === undefined || timePerChar === null) timePerChar = settings?.timePerChar ?? 0;

      const key = msg.key as {
        id: string;
        remoteJid: string;
        fromMe: boolean;
        participant: string;
      };

      if (this.checkIgnoreJids(ignoreJids, addresses)) return;

      // Skip if not listening to messages from me
      if (!listeningFromMe && key.fromMe) {
        return;
      }

      // Merged settings
      const mergedSettings = {
        ...settings,
        expire,
        keywordFinish,
        delayMessage,
        unknownMessage,
        listeningFromMe,
        stopBotFromMe,
        keepOpen,
        debounceTime,
        ignoreJids,
        splitMessages,
        timePerChar,
      };

      const answer = async (text: string, conversation: IntegrationSession | null, grouped: object = {}) => {
        const ends = conversation && !!keywordFinish && text.trim().toLowerCase() === keywordFinish.toLowerCase();
        if (!ends && !this.replyLimit.allows(instance.instanceId, remoteJid, msg.key?.participant)) return;

        if (isOver) await this.closeExpired(stored);
        await this.processBot(
          this.waMonitor.waInstances[instance.instanceName],
          remoteJid,
          findBot,
          conversation,
          mergedSettings,
          text,
          msg?.pushName,
          { ...msg, ...grouped, stopped: busy.stop.signal },
        );
        // The bot can still be thinking about an earlier message of the conversation that ends here.
        if (ends) this.freeChat(instance.instanceId, remoteJid);
      };

      const isOver = expired && stored.botId !== findBot.id;
      if (isOver) session = null;

      // Another message took the chat for its bot while this one looked for its own.
      const holder = BaseChatbotController.busyChats.get(debounceKey);
      const isLate = (!session || expired) && holder?.by === this && holder.botId && holder.botId !== findBot.id;
      if (isLate && !isAgain && Date.now() - holder.since < BUSY_MS)
        return await this.emit({ instance, remoteJid, msg } as EmitData, true);

      const waiting = debounceTime > 0 ? this.waitingBots.get(debounceKey) : undefined;
      const busy = this.take(debounceKey, msg, session && !expired ? null : findBot.id, waiting?.busy);
      if (!busy) return;
      busy.stopBotFromMe = stopBotFromMe;

      // Process with debounce if needed
      if (debounceTime && debounceTime > 0) {
        // A photo or an audio followed by a text is one question: they wait with it.
        const image = msg.message?.imageMessage ? msg : waiting?.image;
        const audios = [
          ...(waiting?.audios ?? []),
          ...(msg.message?.audioMessage ? [{ audio: msg, mark: content }] : []),
        ];
        this.processDebounce(this.userMessageDebounce, content, debounceKey, debounceTime, async (debouncedContent) => {
          this.waitingBots.delete(debounceKey);
          try {
            const current = await this.getSession(remoteJid, instance);
            if (this.endedMeanwhile(session, current)) return;

            // Another bot got the chat meanwhile, like a flow started from the API.
            const holder = BaseChatbotController.busyChats.get(debounceKey);
            const isNew = current?.status === 'opened' && current.id !== stored?.id;
            if ((holder && holder.by !== this) || (isNew && current.botId !== findBot.id)) return;

            // Switched off or deleted while it waited.
            const stillOn = { id: findBot.id, instanceId: instance.instanceId, enabled: true };
            if (!(await this.botRepository.findFirst({ where: stillOn }))) return;

            const goesOn = current?.status === 'opened' && current.botId === findBot.id;
            await answer(debouncedContent, goesOn ? current : null, { groupedImage: image, groupedAudios: audios });
          } catch (error) {
            this.logger.error(error);
          } finally {
            this.release(debounceKey, busy);
          }
        });
        this.waitingBots.set(debounceKey, { stopBotFromMe, image, audios, busy });
      } else {
        try {
          await answer(content, session);
        } finally {
          this.release(debounceKey, busy);
        }
      }
    } catch (error) {
      this.logger.error(error);
    }
  }
}
