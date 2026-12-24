// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { InstanceDto, SetPresenceDto } from '@api/dto/instance.dto';
import { isLinked } from '@api/integrations/channel/whatsapp/baileys-reconnect';
import { shortErrorReason } from '@api/integrations/channel/whatsapp/helpers/dbError.helper';
import { ChatwootDto } from '@api/integrations/chatbot/chatwoot/dto/chatwoot.dto';
import { ChatwootService } from '@api/integrations/chatbot/chatwoot/services/chatwoot.service';
import { ProviderFiles } from '@api/provider/sessions';
import { PrismaRepository } from '@api/repository/repository.service';
import { channelController, eventManager } from '@api/server.module';
import { AuthService } from '@api/services/auth.service';
import { CacheService } from '@api/services/cache.service';
import { WAMonitoringService } from '@api/services/monitor.service';
import { SettingsService } from '@api/services/settings.service';
import { Events, Integration, wa } from '@api/types/wa.types';
import { Auth, Chatwoot, ConfigService, HttpServer, WaBusiness } from '@config/env.config';
import { Logger } from '@config/logger.config';
import { BadRequestException, InternalServerErrorException, UnauthorizedException } from '@exceptions';
import { isFolderName } from '@utils/folderName';
import { withCurrentNames } from '@utils/instanceCreateFields';
import { chatwootWebhookUrl, createWebhookSecret } from '@utils/webhookSecret';
import { delay, DisconnectReason } from 'baileys';
import { isArray, isURL } from 'class-validator';
import EventEmitter2 from 'eventemitter2';
import { v4 } from 'uuid';

import { ProxyController } from './proxy.controller';

/** Reasons of a close when the server, or its proxy, did not get to WhatsApp, or lost it on the way. */
const NOT_REACHED: number[] = [
  DisconnectReason.timedOut,
  DisconnectReason.connectionClosed,
  DisconnectReason.badSession,
  DisconnectReason.unavailableService,
  // What a proxy answers: its password is wrong, or it does not reach the address.
  ...[407, 502, 504],
];

type Codes = wa.QrCode & { waitingForCode?: string; instance?: { instanceName: string; state: string } };

export class InstanceController {
  constructor(
    private readonly waMonitor: WAMonitoringService,
    private readonly configService: ConfigService,
    private readonly prismaRepository: PrismaRepository,
    private readonly eventEmitter: EventEmitter2,
    private readonly chatwootService: ChatwootService,
    private readonly settingsService: SettingsService,
    private readonly proxyService: ProxyController,
    private readonly cache: CacheService,
    private readonly chatwootCache: CacheService,
    private readonly baileysCache: CacheService,
    private readonly providerFiles: ProviderFiles,
  ) {}

  private readonly logger = new Logger('InstanceController');

  public async createInstance(instanceData: InstanceDto) {
    // The cleanup on failure removes by name, so it only runs while the name is of the instance of this request.
    let isCreatedHere = () => false;

    try {
      withCurrentNames(instanceData);
      instanceData.instanceName = instanceData.instanceName?.trim();
      if (!instanceData.instanceName) throw new BadRequestException('The "instanceName" cannot be empty');
      // Only of the new ones: those created before keep working, and can be deleted.
      if (!isFolderName(instanceData.instanceName))
        throw new BadRequestException(
          'The "instanceName" cannot have slashes or control characters, nor be "." or ".."',
        );

      instanceData.integration ??= Integration.WHATSAPP_BAILEYS;

      const instance = channelController.init(instanceData, {
        configService: this.configService,
        eventEmitter: this.eventEmitter,
        prismaRepository: this.prismaRepository,
        cache: this.cache,
        chatwootCache: this.chatwootCache,
        baileysCache: this.baileysCache,
        providerFiles: this.providerFiles,
      });

      if (!instance) {
        throw new BadRequestException('Invalid integration');
      }

      // Before anything is stored: it can take a minute, and somebody could link meanwhile an instance to be deleted.
      const { proxyHost, proxyPort, proxyProtocol } = instanceData;
      const hasProxy = proxyHost && proxyPort && proxyProtocol;
      const proxy = hasProxy
        ? await this.proxyService.testedProxy({
            enabled: true,
            host: proxyHost,
            port: proxyPort,
            protocol: proxyProtocol,
            username: instanceData.proxyUsername,
            password: instanceData.proxyPassword,
          })
        : undefined;

      await new AuthService(this.prismaRepository).checkDuplicateToken(instanceData);

      const instanceId = v4();

      instanceData.instanceId = instanceId;

      let hash: string;

      if (!instanceData.token) hash = v4().toUpperCase();
      else hash = instanceData.token;

      await this.waMonitor.saveInstance({
        instanceId,
        integration: instanceData.integration,
        instanceName: instanceData.instanceName,
        ownerJid: instanceData.ownerJid,
        profileName: instanceData.profileName,
        profilePicUrl: instanceData.profilePicUrl,
        hash,
        number: instanceData.number,
        businessId: instanceData.businessId,
        status: instanceData.status,
      });
      isCreatedHere = () => true;

      instance.setInstance({
        instanceName: instanceData.instanceName,
        instanceId,
        integration: instanceData.integration,
        token: hash,
        number: instanceData.number,
        businessId: instanceData.businessId,
      });

      this.waMonitor.waInstances[instance.instanceName] = instance;
      isCreatedHere = () => this.waMonitor.waInstances[instance.instanceName] === instance;
      this.waMonitor.delInstanceTime(instance.instanceName);

      // set events
      await eventManager.setInstance(instance.instanceName, instanceData);

      instance.sendDataWebhook(Events.INSTANCE_CREATE, {
        instanceName: instanceData.instanceName,
        instanceId: instanceId,
      });

      const instanceDto: InstanceDto = {
        instanceName: instance.instanceName,
        instanceId: instance.instanceId,
        connectionStatus:
          typeof instance.connectionStatus === 'string'
            ? instance.connectionStatus
            : instance.connectionStatus?.state || 'unknown',
      };

      if (proxy) await instance.setProxy(proxy);

      const settings: wa.LocalSettings = {
        rejectCall: instanceData.rejectCall === true,
        msgCall: instanceData.msgCall || '',
        groupsIgnore: instanceData.groupsIgnore === true,
        alwaysOnline: instanceData.alwaysOnline === true,
        readMessages: instanceData.readMessages === true,
        readStatus: instanceData.readStatus === true,
        syncFullHistory: instanceData.syncFullHistory ?? instanceData.integration === 'WHATSAPP-BAILEYS',
        wavoipToken: instanceData.wavoipToken || '',
      };

      // They are saved by name, and another one can have it by now.
      if (!isCreatedHere()) throw new BadRequestException('The instance was deleted while it was being created');
      await this.settingsService.create(instanceDto, settings);

      let webhookWaBusiness = null,
        accessTokenWaBusiness = '';

      if (instanceData.integration === Integration.WHATSAPP_BUSINESS) {
        if (!instanceData.number) {
          throw new BadRequestException('number is required');
        }
        const urlServer = this.configService.get<HttpServer>('SERVER').URL;
        webhookWaBusiness = `${urlServer}/webhook/meta`;
        accessTokenWaBusiness = this.configService.get<WaBusiness>('WA_BUSINESS').TOKEN_WEBHOOK;
      }

      if (!instanceData.chatwootAccountId || !instanceData.chatwootToken || !instanceData.chatwootUrl) {
        let getQrcode: wa.QrCode;

        if (instanceData.qrcode && instanceData.integration === Integration.WHATSAPP_BAILEYS) {
          await instance.connectToWhatsapp(instanceData.number);
          await delay(5000);
          getQrcode = instance.qrCode;
        }

        if (instanceData.integration === Integration.EVOLUTION) {
          await instance.connectToWhatsapp();
        }

        const result = {
          instance: {
            instanceName: instance.instanceName,
            instanceId: instanceId,
            integration: instanceData.integration,
            webhookWaBusiness,
            accessTokenWaBusiness,
            status:
              typeof instance.connectionStatus === 'string'
                ? instance.connectionStatus
                : instance.connectionStatus?.state || 'unknown',
          },
          hash,
          webhook: {
            webhookUrl: instanceData?.webhook?.url,
            webhookHeaders: instanceData?.webhook?.headers,
            webhookByEvents: instanceData?.webhook?.byEvents,
            webhookBase64: instanceData?.webhook?.base64,
          },
          websocket: {
            enabled: instanceData?.websocket?.enabled,
          },
          rabbitmq: {
            enabled: instanceData?.rabbitmq?.enabled,
          },
          nats: {
            enabled: instanceData?.nats?.enabled,
          },
          sqs: {
            enabled: instanceData?.sqs?.enabled,
          },
          settings,
          qrcode: getQrcode,
        };

        return result;
      }

      if (!this.configService.get<Chatwoot>('CHATWOOT').ENABLED)
        throw new BadRequestException('Chatwoot is not enabled');

      if (!instanceData.chatwootAccountId) {
        throw new BadRequestException('accountId is required');
      }

      if (!instanceData.chatwootToken) {
        throw new BadRequestException('token is required');
      }

      if (!instanceData.chatwootUrl) {
        throw new BadRequestException('url is required');
      }

      if (!isURL(instanceData.chatwootUrl, { require_tld: false })) {
        throw new BadRequestException('Invalid "url" property in chatwoot');
      }

      if (instanceData.chatwootSignMsg !== true && instanceData.chatwootSignMsg !== false) {
        throw new BadRequestException('signMsg is required');
      }

      if (instanceData.chatwootReopenConversation !== true && instanceData.chatwootReopenConversation !== false) {
        throw new BadRequestException('reopenConversation is required');
      }

      if (instanceData.chatwootConversationPending !== true && instanceData.chatwootConversationPending !== false) {
        throw new BadRequestException('conversationPending is required');
      }

      const urlServer = this.configService.get<HttpServer>('SERVER').URL;
      const webhookSecret = createWebhookSecret();

      try {
        const chatwootData: ChatwootDto = {
          enabled: true,
          accountId: instanceData.chatwootAccountId,
          token: instanceData.chatwootToken,
          url: instanceData.chatwootUrl,
          signMsg: instanceData.chatwootSignMsg || false,
          nameInbox: instanceData.chatwootNameInbox ?? instance.instanceName.split('-cwId-')[0],
          number: instanceData.number,
          reopenConversation: instanceData.chatwootReopenConversation || false,
          conversationPending: instanceData.chatwootConversationPending || false,
          importContacts: instanceData.chatwootImportContacts ?? true,
          mergeBrazilContacts: instanceData.chatwootMergeBrazilContacts ?? false,
          importMessages: instanceData.chatwootImportMessages ?? true,
          daysLimitImportMessages: instanceData.chatwootDaysLimitImportMessages ?? 60,
          organization: instanceData.chatwootOrganization,
          logo: instanceData.chatwootLogo,
          autoCreate: instanceData.chatwootAutoCreate !== false,
        };
        this.chatwootService.create(instanceDto, chatwootData, webhookSecret);
      } catch (error) {
        this.logger.log(error);
      }

      return {
        instance: {
          instanceName: instance.instanceName,
          instanceId: instanceId,
          integration: instanceData.integration,
          webhookWaBusiness,
          accessTokenWaBusiness,
          status:
            typeof instance.connectionStatus === 'string'
              ? instance.connectionStatus
              : instance.connectionStatus?.state || 'unknown',
        },
        hash,
        webhook: {
          webhookUrl: instanceData?.webhook?.url,
          webhookHeaders: instanceData?.webhook?.headers,
          webhookByEvents: instanceData?.webhook?.byEvents,
          webhookBase64: instanceData?.webhook?.base64,
        },
        websocket: {
          enabled: instanceData?.websocket?.enabled,
        },
        rabbitmq: {
          enabled: instanceData?.rabbitmq?.enabled,
        },
        nats: {
          enabled: instanceData?.nats?.enabled,
        },
        sqs: {
          enabled: instanceData?.sqs?.enabled,
        },
        settings,
        chatwoot: {
          enabled: true,
          accountId: instanceData.chatwootAccountId,
          token: instanceData.chatwootToken,
          url: instanceData.chatwootUrl,
          signMsg: instanceData.chatwootSignMsg || false,
          reopenConversation: instanceData.chatwootReopenConversation || false,
          conversationPending: instanceData.chatwootConversationPending || false,
          mergeBrazilContacts: instanceData.chatwootMergeBrazilContacts ?? false,
          importContacts: instanceData.chatwootImportContacts ?? true,
          importMessages: instanceData.chatwootImportMessages ?? true,
          daysLimitImportMessages: instanceData.chatwootDaysLimitImportMessages || 60,
          number: instanceData.number,
          nameInbox: instanceData.chatwootNameInbox ?? instance.instanceName,
          webhookUrl: chatwootWebhookUrl(urlServer, instance.instanceName, webhookSecret),
        },
      };
    } catch (error) {
      if (isCreatedHere()) this.waMonitor.deleteInstance(instanceData.instanceName);
      this.logger.error(isArray(error.message) ? error.message[0] : error.message);
      throw new BadRequestException(isArray(error.message) ? error.message[0] : error.message);
    }
  }

  /** The guard already answered 404 to a name that nobody has: without it here, it is still waiting to load. */
  private loadedInstance(instanceName: string, action: string) {
    const instance = this.waMonitor.waInstances[instanceName];
    if (instance?.connectionStatus?.state) return instance;

    throw new InternalServerErrorException(
      `The "${instanceName}" instance is not loaded, and it was not ${action}. ` +
        'If the server is starting, repeat it in a moment',
    );
  }

  /** A refusal goes as it came: it says why. A failure can carry a whole query, so only its reason is told. */
  private connectionFailed(error: any, instanceName: string, action: string): never {
    const reason = shortErrorReason(error);
    this.logger.error(`"${instanceName}" was not ${action}: ${reason}`);
    if (!(error instanceof Error) && error?.status && error.status !== 500) throw error;

    throw new InternalServerErrorException(
      `The "${instanceName}" instance was not ${action}. Use GET /instance/connect/${instanceName} in a moment. ${reason}`,
    );
  }

  /** Closed for good: the answer would be a success without a code, and nothing would happen later. */
  private assertNotClosed(instance: any, instanceName: string) {
    const { state, statusReason } = instance.connectionStatus;
    if (instance.integration !== Integration.WHATSAPP_BAILEYS || state !== 'close' || instance.isReconnecting) return;
    // What failed was the code by phone: it is told with the other codes.
    if (instance.qrCode.pairingCodeError) return;

    const again = `use GET /instance/connect/${instanceName} again`;
    let advice = `Check in GET /settings/sendLimits/${instanceName} if it stopped the account, wait, and ${again}`;
    if (NOT_REACHED.includes(statusReason)) {
      advice = `Check that the server, or its proxy, reaches web.whatsapp.com, and ${again}`;
    } else if (statusReason === DisconnectReason.loggedOut) {
      advice = `The phone is no longer linked: ${again} to get a new code`;
    } else if (statusReason === DisconnectReason.connectionReplaced) {
      advice = `Another session or server uses this account: close it first, and then ${again}`;
    }
    const reason = statusReason ? ` (reason ${statusReason})` : '';
    // Not a 502: some proxies put a page of theirs in its place, and some clients repeat it by themselves.
    throw {
      status: 424,
      error: 'Failed Dependency',
      message: [`The connection with WhatsApp closed${reason}. ${advice}`],
    };
  }

  /** The codes to link the phone. While one is expected and there is none, it says so; if none is, it says the state. */
  private codesOf(instance: any, instanceName: string): Codes {
    this.assertNotClosed(instance, instanceName);
    const { qrCode, integration, connectionStatus } = instance;
    const isAnswered = qrCode.code || qrCode.pairingCode || qrCode.pairingCodeError;
    // Only an account of WhatsApp Web that has no phone yet gets a code.
    const isExpected =
      integration === Integration.WHATSAPP_BAILEYS && !isLinked(instance.instance?.authState?.state?.creds);
    if (!isExpected || connectionStatus.state === 'open') {
      return { ...qrCode, instance: { instanceName, state: connectionStatus.state } };
    }
    if (isAnswered) return qrCode;

    return {
      ...qrCode,
      waitingForCode:
        `The code has not arrived yet: use GET /instance/connect/${instanceName} again in a few seconds. ` +
        'If it takes more than a minute, check that the server, or its proxy, reaches web.whatsapp.com',
    };
  }

  public async connectToWhatsapp({ instanceName, number = null }: InstanceDto) {
    const instance = this.loadedInstance(instanceName, 'connected');

    try {
      const state = instance.connectionStatus.state;

      if (state == 'open') {
        return await this.connectionState({ instanceName });
      }

      if (state == 'connecting') {
        return this.codesOf(instance, instanceName);
      }

      if (state == 'close') {
        await instance.releaseDisconnectStop?.();
        // To the other channels, what comes here is a message that they receive.
        await instance.connectToWhatsapp(instance.integration === Integration.WHATSAPP_BAILEYS ? number : undefined);

        await delay(2000);
        return this.codesOf(instance, instanceName);
      }

      return {
        instance: {
          instanceName: instanceName,
          status: state,
        },
        qrcode: instance?.qrCode,
      };
    } catch (error) {
      this.connectionFailed(error, instanceName, 'connected');
    }
  }

  public async restartInstance({ instanceName }: InstanceDto) {
    const instance = this.loadedInstance(instanceName, 'restarted');

    try {
      const state = instance.connectionStatus.state;

      if (state === 'close') {
        throw new BadRequestException(
          `The "${instanceName}" instance is not connected: use GET /instance/connect/${instanceName}`,
        );
      }
      this.logger.info(`Restarting instance: ${instanceName}`);

      if (typeof instance.restart === 'function') {
        await instance.restart();
        // Wait a bit for the reconnection to be established
        await new Promise((r) => setTimeout(r, 2000));
        return {
          instance: {
            instanceName: instanceName,
            status: instance.connectionStatus?.state || 'connecting',
          },
        };
      }

      if (state === 'open' || state === 'connecting') {
        if (this.configService.get<Chatwoot>('CHATWOOT').ENABLED) instance.clearCacheChatwoot();

        if (typeof instance.restartConnection === 'function') {
          await instance.restartConnection();
          await delay(2000);
          return this.codesOf(instance, instanceName);
        }

        instance.client?.ws?.close();
        instance.client?.end(new Error('restart'));
        return await this.connectToWhatsapp({ instanceName });
      }

      return {
        instance: {
          instanceName: instanceName,
          status: state,
        },
      };
    } catch (error) {
      this.connectionFailed(error, instanceName, 'restarted');
    }
  }

  public async historyStatus({ instanceName }: InstanceDto) {
    return { history: this.waMonitor.waInstances[instanceName]?.historyStatus ?? null };
  }

  public async connectionState({ instanceName }: InstanceDto) {
    return {
      instance: {
        instanceName: instanceName,
        state: this.waMonitor.waInstances[instanceName]?.connectionStatus?.state,
      },
    };
  }

  public async fetchInstances({ instanceName, instanceId, number }: InstanceDto, key: string) {
    const env = this.configService.get<Auth>('AUTHENTICATION').API_KEY;
    const exposeToken = this.configService.get<Auth>('AUTHENTICATION').EXPOSE_IN_FETCH_INSTANCES;
    const hideTokens = (instances: any[]) => {
      if (exposeToken) return instances;

      const without = (relation: Record<string, any> | null | undefined, ...secrets: string[]) => {
        if (!relation) return relation;
        const publicRelation = { ...relation };
        for (const secret of secrets) delete publicRelation[secret];
        return publicRelation;
      };

      return instances.map((instance) => {
        const publicInstance = {
          ...instance,
          Chatwoot: without(instance.Chatwoot, 'token', 'webhookSecret'),
          Proxy: without(instance.Proxy, 'password'),
          Setting: without(instance.Setting, 'wavoipToken'),
        };
        delete publicInstance.token;
        return publicInstance;
      });
    };

    if (env.KEY !== key) {
      const instancesByKey = await this.prismaRepository.instance.findMany({
        where: {
          token: key,
          name: instanceName || undefined,
          id: instanceId || undefined,
        },
      });

      if (instancesByKey.length > 0) {
        const names = instancesByKey.map((instance) => instance.name);

        return hideTokens(await this.waMonitor.instanceInfo(names));
      } else {
        throw new UnauthorizedException();
      }
    }

    if (instanceId || number) {
      return hideTokens(await this.waMonitor.instanceInfoById(instanceId, number));
    }

    const instanceNames = instanceName ? [instanceName] : null;

    return hideTokens(await this.waMonitor.instanceInfo(instanceNames));
  }

  public async setPresence({ instanceName }: InstanceDto, data: SetPresenceDto) {
    return await this.waMonitor.waInstances[instanceName].setPresence(data);
  }

  public async logout({ instanceName }: InstanceDto) {
    // While the server starts: it would connect when its turn comes.
    if (!this.waMonitor.waInstances[instanceName]) {
      throw new InternalServerErrorException(
        `The "${instanceName}" instance is not loaded, and it was not logged out. ` +
          'If the server is starting, repeat the logout in a moment',
      );
    }
    const { instance } = await this.connectionState({ instanceName });

    // Idempotente: se já está desconectada, também responde sucesso. O logout é feito de qualquer forma: ela pode
    // estar esperando para reconectar, com as credenciais guardadas, e voltaria sozinha.
    const message = instance.state === 'close' ? 'Instance was already disconnected' : 'Instance logged out';

    try {
      await this.waMonitor.waInstances[instanceName].logoutInstance();

      return { status: 'SUCCESS', error: false, response: { message } };
    } catch (error) {
      throw new InternalServerErrorException(error?.message ?? String(error));
    }
  }

  /** Its data is deleted after the answer: without the database nothing would be, and it would be back at a restart. */
  private async assertCanBeDeleted(instanceName: string) {
    try {
      await this.prismaRepository.instance.findFirst({ where: { name: instanceName }, select: { id: true } });
    } catch (error) {
      this.logger.error(`"${instanceName}" was not deleted: ${shortErrorReason(error)}`);
      throw new InternalServerErrorException(
        `The database does not answer, and the "${instanceName}" instance was not deleted: repeat it in a moment`,
      );
    }
  }

  public async deleteInstance({ instanceName }: InstanceDto) {
    const waInstances = this.waMonitor.waInstances[instanceName];
    // Another request deleted it meanwhile: the name is free, or of a new instance that nobody asked to delete.
    const isGone = () => this.waMonitor.waInstances[instanceName] !== waInstances;
    const deleted = { status: 'SUCCESS', error: false, response: { message: 'Instance deleted' } };

    // It would lose its session without telling WhatsApp, and the phone would go on showing it as linked.
    if (this.waMonitor.isLoading && !waInstances) {
      throw new InternalServerErrorException(
        `The "${instanceName}" instance is not loaded, and it was not deleted. ` +
          'The server is starting: repeat it in a moment',
      );
    }
    await this.assertCanBeDeleted(instanceName);
    if (isGone()) return deleted;
    const { instance } = await this.connectionState({ instanceName });

    try {
      if (this.configService.get<Chatwoot>('CHATWOOT').ENABLED) waInstances?.clearCacheChatwoot();
    } catch (error) {
      this.logger.warn(`clearCacheChatwoot failed for "${instanceName}": ${error?.message ?? String(error)}`);
    }

    if (instance.state) {
      try {
        await this.logout({ instanceName });
      } catch (error) {
        this.logger.warn(
          `Logout failed for "${instanceName}": ${error?.message ?? String(error)}. Continuing cleanup.`,
        );
        // It can have failed because the database went down meanwhile.
        await this.assertCanBeDeleted(instanceName);
      }
    }
    if (isGone()) return deleted;

    try {
      waInstances?.sendDataWebhook(Events.INSTANCE_DELETE, {
        instanceName,
        instanceId: waInstances?.instanceId,
      });
    } catch (error) {
      this.logger.error(error);
    }

    this.eventEmitter.emit('remove.instance', instanceName, 'inner');
    return deleted;
  }
}
