// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { InstanceDto } from '@api/dto/instance.dto';
import { isLinked, RECONNECT_NOTES, reconnectNote } from '@api/integrations/channel/whatsapp/baileys-reconnect';
import { shortErrorReason } from '@api/integrations/channel/whatsapp/helpers/dbError.helper';
import { startHistoryRetention } from '@api/integrations/channel/whatsapp/voip/call-history';
import { RecordingStore, startRecordingRetention } from '@api/integrations/channel/whatsapp/voip/recording-store';
import { deleteInstanceFiles } from '@api/integrations/storage/s3/libs/minio.server';
import { ProviderFiles } from '@api/provider/sessions';
import { PrismaRepository } from '@api/repository/repository.service';
import { channelController } from '@api/server.module';
import { isOfficialChannel } from '@api/services/auth.service';
import { Events, Integration } from '@api/types/wa.types';
import {
  CacheConf,
  Chatwoot,
  ConfigService,
  Database,
  DelInstance,
  Env,
  ProviderSession,
  Voip,
} from '@config/env.config';
import { Logger } from '@config/logger.config';
import { INSTANCE_DIR, STORE_DIR } from '@config/path.config';
import { NotFoundException } from '@exceptions';
import { Instance } from '@prisma/client';
import { bootConnectDelay, limitConcurrency } from '@utils/bootConnect';
import { isFolderName } from '@utils/folderName';
import { REDIS_ANSWER_MS, within } from '@utils/within';
import EventEmitter2 from 'eventemitter2';
import { rmSync } from 'fs';
import { join } from 'path';
import { setTimeout as delay } from 'timers/promises';

import { CacheService } from './cache.service';
import { defaults } from './send-limits';
import { dropLane } from './send-pace';

const BAILEYS = Integration.WHATSAPP_BAILEYS;
/** WhatsApp blocks the account for a time: the phone is still linked, and its session works again afterwards. */
const TEMPORARY_BLOCK = 402;
/** Between the tries to delete the session of a logout, when the database or Redis fails. */
const CLEANING_RETRIES_MS = [1000, 5000, 15_000, 30_000];
/** The most between two tries to read the instances at the start, when the database does not answer. */
const LOADING_RETRY_MS = 30_000;

/** Node runs at once a timer that is longer than this, about 24 days. */
const MAX_TIMER_MS = 2_147_483_647;

export class WAMonitoringService {
  constructor(
    private readonly eventEmitter: EventEmitter2,
    private readonly configService: ConfigService,
    private readonly prismaRepository: PrismaRepository,
    private readonly providerFiles: ProviderFiles,
    private readonly cache: CacheService,
    private readonly chatwootCache: CacheService,
    private readonly baileysCache: CacheService,
  ) {
    this.removeInstance();
    this.noConnection();
    // Linked: from here on, being disconnected is not a reason to delete it.
    this.eventEmitter.on('open.instance', (instanceName: string) => this.clearDelInstanceTime(instanceName));

    Object.assign(this.db, configService.get<Database>('DATABASE'));
    Object.assign(this.redis, configService.get<CacheConf>('CACHE'));

    (this as any).providerSession = Object.freeze(configService.get<ProviderSession>('PROVIDER'));
  }

  private readonly db: Partial<Database> = {};
  private readonly redis: Partial<CacheConf> = {};

  private readonly logger = new Logger('WAMonitoringService');
  public readonly waInstances: Record<string, any> = {};
  /** Until the saved instances are in `waInstances`. It stays on when they could not be read. */
  public isLoading = true;
  private isStopping = false;
  /** Being deleted: their rows are still there for a moment. */
  private readonly removing = new Set<string>();
  private readonly delInstanceTimeouts: Record<string, NodeJS.Timeout> = {};

  private readonly providerSession: ProviderSession;

  public delInstanceTime(instance: string) {
    const time = this.configService.get<DelInstance>('DEL_INSTANCE');
    if (typeof time === 'number' && time > 0) {
      // Clear previous timeout if exists
      if (this.delInstanceTimeouts[instance]) {
        clearTimeout(this.delInstanceTimeouts[instance]);
      }

      // Set new timeout and store reference
      this.delInstanceTimeouts[instance] = setTimeout(
        async () => {
          // Before anything is awaited: later it can be the one of a new instance with the same name.
          delete this.delInstanceTimeouts[instance];
          const current = this.waInstances[instance];
          // It can be reconnecting, such as right after the phone read the QR code.
          if (isLinked(current?.instance?.authState?.state?.creds)) return;
          if (current?.connectionStatus?.state === 'open') return;

          if (
            current?.connectionStatus?.state === 'connecting' &&
            current.integration === Integration.WHATSAPP_BAILEYS
          ) {
            try {
              await current.client?.logout('Log out instance: ' + instance);
            } catch (error) {
              // Its connection was still opening. It is deleted all the same.
              this.logger.warn(`Logout failed for "${instance}": ${shortErrorReason(error)}. It is deleted`);
            }
            current.client?.ws?.close();
            current.client?.end(undefined);
          }
          if (this.waInstances[instance] === current) this.eventEmitter.emit('remove.instance', instance, 'inner');
        },
        Math.min(1000 * 60 * time, MAX_TIMER_MS),
      );
    }
  }

  public clearDelInstanceTime(instance: string) {
    if (this.delInstanceTimeouts[instance]) {
      clearTimeout(this.delInstanceTimeouts[instance]);
      delete this.delInstanceTimeouts[instance];
    }
  }

  public async instanceInfo(instanceNames?: string[]): Promise<any> {
    if (instanceNames && instanceNames.length > 0) {
      const inexistentInstances = instanceNames ? instanceNames.filter((instance) => !this.waInstances[instance]) : [];

      if (inexistentInstances.length > 0) {
        throw new NotFoundException(
          `Instance${inexistentInstances.length > 1 ? 's' : ''} "${inexistentInstances.join(', ')}" not found`,
        );
      }
    }

    const clientName = this.configService.get<Database>('DATABASE').CONNECTION.CLIENT_NAME;

    const where =
      instanceNames && instanceNames.length > 0
        ? {
            name: {
              in: instanceNames,
            },
            clientName,
          }
        : { clientName };

    const instances = await this.prismaRepository.instance.findMany({
      where,
      include: {
        Chatwoot: true,
        Proxy: true,
        Rabbitmq: true,
        Nats: true,
        Sqs: true,
        Websocket: true,
        Setting: true,
        _count: {
          select: {
            Message: true,
            Contact: true,
            Chat: true,
          },
        },
      },
    });

    return instances;
  }

  public async instanceInfoById(instanceId?: string, number?: string) {
    let instanceName: string;
    if (instanceId) {
      instanceName = await this.prismaRepository.instance.findFirst({ where: { id: instanceId } }).then((r) => r?.name);
      if (!instanceName) {
        throw new NotFoundException(`Instance "${instanceId}" not found`);
      }
    } else if (number) {
      instanceName = await this.prismaRepository.instance.findFirst({ where: { number } }).then((r) => r?.name);
      if (!instanceName) {
        throw new NotFoundException(`Instance "${number}" not found`);
      }
    }

    if (!instanceName) {
      throw new NotFoundException(`Instance "${instanceId}" not found`);
    }

    if (instanceName && !this.waInstances[instanceName]) {
      throw new NotFoundException(`Instance "${instanceName}" not found`);
    }

    const instanceNames = instanceName ? [instanceName] : null;

    return this.instanceInfo(instanceNames);
  }

  public async cleaningUp(instanceName: string) {
    const findInstance = await this.prismaRepository.instance.findFirst({
      where: { name: instanceName },
    });
    if (this.db.SAVE_DATA.INSTANCE) {
      if (findInstance) {
        const instance = await this.prismaRepository.instance.update({
          where: { name: instanceName },
          data: { connectionStatus: 'close' },
        });

        rmSync(join(INSTANCE_DIR, instance.id), { recursive: true, force: true });

        await this.prismaRepository.session.deleteMany({ where: { sessionId: instance.id } });
      }
    }

    // Only by its id: the name can be the id of another one.
    if (findInstance && !(await this.deleteFromRedis(findInstance.id))) {
      throw new Error('Redis did not delete it');
    }
  }

  /** The session, or only its keys when the credentials are in the database. Says whether nothing is left there. */
  private async deleteFromRedis(instanceId: string) {
    const { ENABLED, URI } = this.redis.REDIS ?? {};
    if (!ENABLED) return true;
    // How many it deleted, or nothing when it failed or did not answer. Without an address there is no Redis to fail.
    const deleted = await within(this.cache.delete(instanceId), REDIS_ANSWER_MS);
    return deleted !== undefined || !URI;
  }

  public async cleaningStoreData(instanceName: string) {
    if (this.configService.get<Chatwoot>('CHATWOOT').ENABLED) {
      const chatwootDir = join(STORE_DIR, 'chatwoot');
      // Older names can be a path, which could lead to the files of another instance.
      if (isFolderName(instanceName)) rmSync(join(chatwootDir, instanceName), { recursive: true, force: true });
      else
        this.logger.warn(`"${instanceName}" is not the name of a folder: if it left files, they are in ${chatwootDir}`);
    }

    const instance = await this.prismaRepository.instance.findFirst({
      where: { name: instanceName },
    });

    if (!instance) return;

    dropLane(instance.id);
    // The file server keeps each session under the id of its instance, not under its name.
    if (this.providerSession?.ENABLED) {
      const [, error] = await this.providerFiles.removeSession(instance.id);
      if (error) {
        const { PREFIX } = this.providerSession;
        this.logger.warn(
          `The session of the deleted instance "${instanceName}" is still in the file server, in ` +
            `${PREFIX}/${instance.id}. Delete that folder: ${shortErrorReason(error)}`,
        );
      }
    }
    await this.removeRecordings(instanceName, instance.id);
    rmSync(join(INSTANCE_DIR, instance.id), { recursive: true, force: true });

    await this.prismaRepository.session.deleteMany({ where: { sessionId: instance.id } });

    await this.prismaRepository.chat.deleteMany({ where: { instanceId: instance.id } });
    await this.prismaRepository.contact.deleteMany({ where: { instanceId: instance.id } });
    await this.prismaRepository.messageUpdate.deleteMany({ where: { instanceId: instance.id } });
    await this.prismaRepository.message.deleteMany({ where: { instanceId: instance.id } });

    await this.prismaRepository.webhook.deleteMany({ where: { instanceId: instance.id } });
    await this.prismaRepository.chatwoot.deleteMany({ where: { instanceId: instance.id } });
    await this.prismaRepository.proxy.deleteMany({ where: { instanceId: instance.id } });
    await this.prismaRepository.rabbitmq.deleteMany({ where: { instanceId: instance.id } });
    await this.prismaRepository.nats.deleteMany({ where: { instanceId: instance.id } });
    await this.prismaRepository.sqs.deleteMany({ where: { instanceId: instance.id } });
    await this.prismaRepository.integrationSession.deleteMany({ where: { instanceId: instance.id } });
    await this.prismaRepository.typebot.deleteMany({ where: { instanceId: instance.id } });
    await this.prismaRepository.websocket.deleteMany({ where: { instanceId: instance.id } });
    await this.prismaRepository.setting.deleteMany({ where: { instanceId: instance.id } });
    await this.prismaRepository.label.deleteMany({ where: { instanceId: instance.id } });

    // Without a logout before, these stay there: the keys of its session, which nobody else can use.
    if (!(await this.deleteFromRedis(instance.id)))
      this.logger.warn(
        `The session of the deleted instance "${instanceName}" can still be in Redis. ` +
          `Delete the key that ends in "${instance.id}"`,
      );

    // Also by its id: another server of this database can have given the name to a new one, with its own history.
    await this.prismaRepository.instance.delete({ where: { id: instance.id, name: instanceName } });
    // Not awaited: there can be many, and a storage that is down must not keep the instance.
    void this.removeStoredFiles(instanceName, instance.id);
  }

  private async removeStoredFiles(instanceName: string, instanceId: string) {
    try {
      const deleted = await deleteInstanceFiles(instanceId);
      if (deleted) this.logger.info(`Instance "${instanceName}": ${deleted} files deleted from S3`);
    } catch (error) {
      this.logger.error(
        `The files of the deleted instance "${instanceName}" are still in S3, in evolution-api/${instanceId}/. ` +
          `Delete that folder: ${error?.message ?? error}`,
      );
    }
  }

  /**
   * Calls in progress end first, or they would write their recording after the folder is gone. If the folder cannot be
   * deleted the instance stays in the database, to delete it again: without it nobody would clean up those recordings.
   */
  private async removeRecordings(instanceName: string, instanceId: string) {
    await this.waInstances[instanceName]?.voip?.close();
    try {
      await new RecordingStore(this.configService.get<Voip>('VOIP').RECORDINGS_DIR).removeInstance(instanceId);
    } catch (error) {
      throw new Error(`its call recordings could not be deleted, delete the instance again: ${error?.message}`);
    }
  }

  /** Hangs up the calls of every instance and waits, for a few seconds at most, until their recordings are saved. */
  public async endCalls() {
    await Promise.allSettled(Object.values(this.waInstances).map((instance) => instance?.voip?.close()));
  }

  /** Before the process ends: nothing else arrives, and no instance connects from here on. */
  public async stopReceiving() {
    this.isStopping = true;
    await Promise.allSettled(Object.values(this.waInstances).map((instance) => instance?.leave?.()));
  }

  /** Reports the call recordings on disk, and applies VOIP_RECORDING_RETENTION_DAYS and VOIP_HISTORY_RETENTION_DAYS. */
  public async keepRecordings() {
    // The instances of another client name that this server takes are its own only once they are loaded.
    while (this.isLoading && !this.isStopping) await delay(1000, undefined, { ref: false });
    const voip = this.configService.get<Voip>('VOIP');
    const { RECORDINGS_DIR: dir, RECORDING_RETENTION_DAYS: days } = voip;
    const clientName = this.configService.get<Database>('DATABASE').CONNECTION.CLIENT_NAME;
    const instanceIds = async () => {
      const instances = await this.prismaRepository.instance.findMany({ where: { clientName }, select: { id: true } });
      return instances.map(({ id }) => id);
    };
    const history = { db: this.prismaRepository, days: voip.HISTORY_RETENTION_DAYS, instanceIds, logger: this.logger };
    void startHistoryRetention(history);
    await startRecordingRetention({ dir, days, instanceIds, logger: this.logger });
  }

  public async loadInstance() {
    if (this.configService.get<DelInstance>('DEL_INSTANCE') === 1) {
      this.logger.warn(
        'DEL_INSTANCE=1 is one minute: a new instance that is not connected by then is deleted. Use false to keep it',
      );
    }
    const { REDIS, LOCAL } = this.redis ?? {};
    if (process.env.CACHE_REDIS_ENABLED === 'true' && !REDIS?.URI && LOCAL?.ENABLED && !this.providerSession?.ENABLED) {
      this.logger.warn(
        'CACHE_REDIS_ENABLED=true without CACHE_REDIS_URI: Redis is not used, and the keys of the sessions are kept ' +
          (REDIS.ENABLED
            ? 'only in memory: a restart loses them, and every number has to be linked again. '
            : 'in the folder of the instances. ') +
          'Write the address, or use false',
      );
    }

    // Not awaited: whoever starts the server goes on.
    if (!(await this.loadSavedInstances())) void this.keepLoading();
  }

  /** A database that starts later than the server must not leave every number disconnected, whatever its error is. */
  private async keepLoading() {
    for (let waitMs = 1000; ; waitMs = Math.min(waitMs * 2, LOADING_RETRY_MS)) {
      await new Promise((resolve) => setTimeout(resolve, waitMs));
      if (this.isStopping || (await this.loadSavedInstances())) return;
    }
  }

  private async loadSavedInstances(): Promise<boolean> {
    try {
      if (this.providerSession?.ENABLED) {
        await this.loadInstancesFromProvider();
      } else if (this.db.SAVE_DATA.INSTANCE || (this.redis.REDIS.ENABLED && this.redis.REDIS.SAVE_INSTANCES)) {
        // With the sessions only in Redis too: the instances are always in the database.
        await this.loadInstancesFromDatabasePostgres();
      }
      this.isLoading = false;
    } catch (error) {
      this.logger.error(`The saved instances were not loaded, and it is tried again: ${shortErrorReason(error)}`);
      return false;
    }
    await this.warnOfSharedTokens().catch((error) => this.logger.error(error));
    return true;
  }

  /** Created before the token had to be different. They keep working: only their owner can say which one changes. */
  private async warnOfSharedTokens() {
    const shared = await this.prismaRepository.instance.groupBy({
      by: ['token'],
      where: { token: { not: null } },
      having: { token: { _count: { gt: 1 } } },
    });
    for (const { token } of shared) {
      const instances = await this.prismaRepository.instance.findMany({
        where: { token },
        select: { name: true, integration: true },
      });
      const canChange = instances.some(({ integration }) => !isOfficialChannel(integration));
      this.logger.warn(
        `These instances have the same token, and whoever has it controls all of them: ` +
          `${instances.map(({ name }) => `"${name}"`).join(', ')}` +
          (canChange
            ? '. To give one its own token, delete it and create it again: ' +
              'that deletes its data, and a Baileys number has to be linked again'
            : ''),
      );
    }
  }

  public async saveInstance(data: any) {
    try {
      const clientName = await this.configService.get<Database>('DATABASE').CONNECTION.CLIENT_NAME;
      await this.prismaRepository.instance.create({
        data: {
          sendLimits: !data.integration || data.integration === Integration.WHATSAPP_BAILEYS ? defaults : undefined,
          id: data.instanceId,
          name: data.instanceName,
          ownerJid: data.ownerJid,
          profileName: data.profileName,
          profilePicUrl: data.profilePicUrl,
          connectionStatus:
            data.integration && data.integration === Integration.WHATSAPP_BAILEYS ? 'close' : (data.status ?? 'open'),
          number: data.number,
          integration: data.integration || Integration.WHATSAPP_BAILEYS,
          token: data.hash,
          clientName: clientName,
          businessId: data.businessId,
        },
      });
    } catch (error) {
      this.logger.error(error);
      throw error;
    }
  }

  public deleteInstance(instanceName: string) {
    try {
      this.eventEmitter.emit('remove.instance', instanceName, 'inner');
    } catch (error) {
      this.logger.error(error);
    }
  }

  private async setInstance(instanceData: InstanceDto, jitterMs: number, connects: boolean) {
    // Still loading the instances when the stop signal came.
    if (this.isStopping) return;
    // Created by the API meanwhile: its connection would be left without an owner.
    if (this.waInstances[instanceData.instanceName]) return;
    if (this.removing.has(instanceData.instanceName)) return;

    const instance = channelController.init(instanceData, {
      configService: this.configService,
      eventEmitter: this.eventEmitter,
      prismaRepository: this.prismaRepository,
      cache: this.cache,
      chatwootCache: this.chatwootCache,
      baileysCache: this.baileysCache,
      providerFiles: this.providerFiles,
    });

    if (!instance) return;

    instance.setInstance({
      instanceId: instanceData.instanceId,
      instanceName: instanceData.instanceName,
      integration: instanceData.integration,
      token: instanceData.token,
      number: instanceData.number,
      businessId: instanceData.businessId,
      ownerJid: instanceData.ownerJid,
    });

    this.waInstances[instanceData.instanceName] = instance;
    if (!connects) return;
    const wasConnected = instanceData.connectionStatus === 'open' || instanceData.connectionStatus === 'connecting';
    const turn = async () => {
      const delayMs = jitterMs > 0 ? bootConnectDelay(jitterMs, Math.random()) : 0;
      if (delayMs > 0) await delay(delayMs);

      this.logger.info(
        `Auto-connecting instance "${instanceData.instanceName}" (status: ${instanceData.connectionStatus})`,
      );
    };

    if ('connectAtBoot' in instance) {
      // Also when stored as closed: a connection that is waiting to reconnect is stored like that.
      await instance.connectAtBoot(wasConnected, turn);
    } else if (
      wasConnected ||
      instanceData.integration === Integration.EVOLUTION ||
      instanceData.integration === Integration.EVOHUB
    ) {
      await turn();
      await instance.connectToWhatsapp();
    } else {
      this.logger.info(
        `Skipping auto-connect for instance "${instanceData.instanceName}" (status: ${instanceData.connectionStatus || 'close'})`,
      );
    }
  }

  private async loadBootInstances<T>(
    items: readonly T[],
    read: (item: T) => InstanceDto | Promise<InstanceDto>,
    { connects = true, jitterMs = this.configService.get<Env['BOOT']>('BOOT').CONNECT_JITTER_MS } = {},
  ) {
    const { CONNECT_CONCURRENCY: concurrency } = this.configService.get<Env['BOOT']>('BOOT');
    const logError = (error: unknown) => this.logger.error(error);

    await limitConcurrency(
      items,
      concurrency,
      async (item) => {
        const instance = await read(item);
        if (!instance) return;

        const connection = this.setInstance(instance, jitterMs, connects);
        if (concurrency || jitterMs) {
          await connection;
        } else {
          // Preserve background connections with the default configuration.
          void connection.catch(logError);
        }
      },
      logError,
    );
  }

  /** Instances saved under another name are not loaded, and nothing else would say why they are missing. */
  private async warnOfOtherClientNames(clientName: string) {
    const others = await this.prismaRepository.instance.findMany({
      distinct: ['clientName'],
      select: { clientName: true },
    });
    if (others.length === 0) return;

    this.logger.warn(
      `No instance belongs to DATABASE_CONNECTION_CLIENT_NAME="${clientName}". ` +
        `The database has instances of: ${others.map((other) => other.clientName).join(', ')}`,
    );
  }

  private async loadInstancesFromDatabasePostgres() {
    const clientName = await this.configService.get<Database>('DATABASE').CONNECTION.CLIENT_NAME;

    const instances = await this.prismaRepository.instance.findMany({
      where: { clientName: clientName },
    });

    if (instances.length === 0) {
      await this.warnOfOtherClientNames(clientName);
      return;
    }

    await this.loadBootInstances(instances, (row) => this.currentInstance(row));
  }

  /** Its turn can come minutes later: by then it can have been deleted. */
  private async currentInstance(row: Instance): Promise<InstanceDto> {
    const current = await this.prismaRepository.instance.findUnique({ where: { id: row.id } }).catch(() => row);
    return current && this.storedInstance(current);
  }

  private storedInstance(instance: Instance): InstanceDto {
    return {
      instanceId: instance.id,
      instanceName: instance.name,
      integration: instance.integration,
      token: instance.token,
      number: instance.number,
      businessId: instance.businessId,
      ownerJid: instance.ownerJid,
      connectionStatus: instance.connectionStatus as any, // Pass connection status
    };
  }

  private async loadInstancesFromProvider() {
    const { CLIENT_NAME: clientName } = this.configService.get<Database>('DATABASE').CONNECTION;
    const { instance: table } = this.prismaRepository;

    // The other channels have no session there: they wait neither for the file server nor for the connections,
    // and connecting is what prepares them, such as Chatwoot in the Evolution channel.
    const own = await table.findMany({ where: { clientName } });
    const withoutSession = own.filter(({ integration }) => (integration ?? BAILEYS) !== BAILEYS);
    await this.loadBootInstances(withoutSession, (row) => this.currentInstance(row), { jitterMs: 0 });

    const [answer, error] = await this.providerFiles.allInstances();
    const isKnown = !error && Array.isArray(answer?.data);
    if (!isKnown)
      this.logger.error(
        `The file server did not say which sessions it has (${error?.message ?? 'unknown answer'}): ` +
          'the instances of the database are connected',
      );
    const listed = new Set<string>(isKnown ? answer.data.filter(Boolean) : []);

    const rows = await table.findMany({ where: { OR: [{ clientName }, { id: { in: [...listed] } }] } });
    const stored = new Set(rows.map(({ id }) => id));
    for (const id of listed)
      if (!stored.has(id))
        this.logger.warn(`The file server has the session of an instance that does not exist: ${id}`);

    await this.takeOver(rows.filter((row) => listed.has(row.id) && row.clientName !== clientName));

    // Without a session there, as after a logout: somebody has to be able to link it again, or to delete it.
    const unlinked = rows.filter(({ id }) => isKnown && !listed.has(id));
    await this.closeWithoutSession(unlinked);
    await this.loadBootInstances(unlinked, (row) => this.currentInstance(row), { connects: false });

    const linked = rows.filter(({ id }) => !isKnown || listed.has(id));
    await this.loadBootInstances(linked, (row) => this.currentInstance(row));
  }

  /** Of another client name, and its session is in the file server of this one: the API answers only for its own. */
  private async takeOver(rows: Instance[]) {
    if (!rows.length) return;
    const { CLIENT_NAME: clientName } = this.configService.get<Database>('DATABASE').CONNECTION;
    const names = rows.map((row) => `"${row.name}" (of "${row.clientName ?? ''}")`).join(', ');
    try {
      await this.prismaRepository.instance.updateMany({
        where: { id: { in: rows.map(({ id }) => id) } },
        data: { clientName },
      });
      this.logger.warn(`The file server has the session of ${names}: from now on they are of "${clientName}"`);
    } catch (error) {
      this.logger.error(`They are still stored as of another client name: ${names}. ${shortErrorReason(error)}`);
    }
  }

  /** Stored as connected, and its session is not in the file server: another folder, or a lost one. */
  private async closeWithoutSession(rows: Instance[]) {
    const connected: Instance['connectionStatus'][] = ['open', 'connecting'];
    // The ones already loaded were created by the API meanwhile.
    const lost = rows.filter((row) => connected.includes(row.connectionStatus) && !this.waInstances[row.name]);
    if (!lost.length) return;

    this.logger.warn(
      'The file server does not have the session of these instances, and they are not connected: ' +
        `${lost.map(({ name }) => `"${name}"`).join(', ')}. Check PROVIDER_PREFIX and its files, or link them again`,
    );
    for (const { id, sendStop, disconnectionObject } of lost) {
      // If its session is back at another start, it connects as it would have done now.
      const isHeld = sendStop || reconnectNote(disconnectionObject) === 'stopped';
      const note = isHeld ? { disconnectionObject: RECONNECT_NOTES.pending } : {};
      await this.prismaRepository.instance
        .updateMany({
          where: { id, connectionStatus: { in: connected } },
          data: { connectionStatus: 'close', ...note },
        })
        .catch((error) => this.logger.error(`Instance ${id} is still stored as connected: ${shortErrorReason(error)}`));
    }
  }

  private removeInstance() {
    this.eventEmitter.on('remove.instance', async (instanceName: string) => {
      // Asked again: a second one would end later, and take a new instance with the same name with it.
      if (this.removing.has(instanceName)) return;
      this.removing.add(instanceName);
      this.clearDelInstanceTime(instanceName);
      const instance = this.waInstances[instanceName];

      // Before anything else: from here on nobody can link it, nor a pending reconnection open a new session.
      const stopped = (async () => instance?.stop?.())().catch((error) =>
        this.logger.warn(`stop failed for "${instanceName}": ${error?.message ?? String(error)}`),
      );
      // Not awaited, it can take minutes. Where to send it is read now, before it is deleted.
      void (async () => instance?.sendDataWebhook(Events.REMOVE_INSTANCE, null))().catch((error) =>
        this.logger.warn(
          `sendDataWebhook REMOVE_INSTANCE failed for "${instanceName}": ${error?.message ?? String(error)}`,
        ),
      );
      await stopped;

      try {
        await this.cleaningUp(instanceName);
      } catch (error) {
        this.logger.warn(`cleaningUp failed for "${instanceName}": ${error?.message ?? String(error)}`);
      }

      try {
        await this.cleaningStoreData(instanceName);
      } catch (error) {
        this.logger.warn(`cleaningStoreData failed for "${instanceName}": ${error?.message ?? String(error)}`);
      }

      // Its row is gone, and the name can already be of a new one.
      if (this.waInstances[instanceName] === instance) delete this.waInstances[instanceName];
      this.removing.delete(instanceName);

      this.logger.warn(`Instance "${instanceName}" - REMOVED`);
    });
    this.eventEmitter.on('logout.instance', async (instanceName: string) => {
      // Before telling anybody, which can take minutes: by then the instance can be linked again.
      const cleaned = this.cleanAfterLogout(instanceName);
      try {
        await this.waInstances[instanceName]?.sendDataWebhook(Events.LOGOUT_INSTANCE, null);

        this.clearDelInstanceTime(instanceName);

        if (this.configService.get<Chatwoot>('CHATWOOT').ENABLED) {
          this.waInstances[instanceName]?.clearCacheChatwoot();
        }
      } catch (error) {
        this.logger.warn(`The logout of "${instanceName}" was not announced: ${shortErrorReason(error)}`);
      } finally {
        this.logger.warn(`Instance "${instanceName}" - LOGOUT`);
      }
      await cleaned;
    });
  }

  /** Deletes the session that WhatsApp no longer accepts, so that the next connection asks for a QR code. */
  private async cleanAfterLogout(instanceName: string) {
    const instance = this.waInstances[instanceName];
    const client = instance?.client;
    if (instance?.connectionStatus?.statusReason === TEMPORARY_BLOCK) return;

    for (let tries = 0; ; tries++) {
      try {
        return await this.cleaningUp(instanceName);
      } catch (error) {
        if (tries === CLEANING_RETRIES_MS.length) {
          this.logger.error(`The session of "${instanceName}" is still stored: ${shortErrorReason(error)}`);
          return;
        }
      }
      await new Promise((resolve) => setTimeout(resolve, CLEANING_RETRIES_MS[tries]));
      // Somebody linked it again, even if it is closed by now, or it was deleted: the session is no longer the one that
      // was rejected.
      const current = this.waInstances[instanceName];
      if (current !== instance || current?.client !== client || current?.connectionStatus?.state !== 'close') return;
    }
  }

  private noConnection() {
    this.eventEmitter.on('no.connection', async (instanceName) => {
      try {
        await this.waInstances[instanceName]?.client?.logout('Log out instance: ' + instanceName);

        this.waInstances[instanceName]?.client?.ws?.close();

        this.waInstances[instanceName].instance.qrcode = { count: 0 };
        this.waInstances[instanceName].stateConnection.state = 'close';
      } catch (error) {
        this.logger.error({
          localError: 'noConnection',
          warn: 'Error deleting instance from memory.',
          error,
        });
      } finally {
        this.logger.warn(`Instance "${instanceName}" - NOT CONNECTION`);
      }
    });
  }
}
