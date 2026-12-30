// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { getCollectionsDto } from '@api/dto/business.dto';
import { OfferCallDto } from '@api/dto/call.dto';
import {
  ArchiveChatDto,
  BlockUserDto,
  DeleteMessage,
  FetchHistoryOnDemandDto,
  getBase64FromMediaMessageDto,
  LastMessage,
  MarkChatUnreadDto,
  MarkMessageAsPlayedDto,
  NumberBusiness,
  OnWhatsAppDto,
  PrivacySettingDto,
  ReadMessageDto,
  SendPresenceDto,
  UpdateContactDto,
  UpdateMessageDto,
  WhatsAppNumberDto,
} from '@api/dto/chat.dto';
import {
  AcceptGroupInvite,
  CreateGroupDto,
  GetParticipant,
  GroupDescriptionDto,
  GroupInvite,
  GroupJid,
  GroupPictureDto,
  GroupSendInvite,
  GroupSubjectDto,
  GroupToggleEphemeralDto,
  GroupUpdateMemberAddModeDto,
  GroupUpdateParticipantDto,
  GroupUpdateSettingDto,
} from '@api/dto/group.dto';
import { InstanceDto, SetPresenceDto } from '@api/dto/instance.dto';
import { HandleLabelDto, LabelDto } from '@api/dto/label.dto';
import { ProxyDto } from '@api/dto/proxy.dto';
import {
  Button,
  CarouselCard,
  ContactMessage,
  KeyType,
  MediaMessage,
  Options,
  SendAudioDto,
  SendButtonsDto,
  SendCarouselDto,
  SendContactDto,
  SendEventResponseDto,
  SendListDto,
  SendLocationDto,
  SendMediaDto,
  SendPollDto,
  SendPollVoteDto,
  SendProductDto,
  SendPtvDto,
  SendReactionDto,
  SendStatusDto,
  SendStickerDto,
  SendTextDto,
  StatusMessage,
  TypeButton,
} from '@api/dto/sendMessage.dto';
import { chatwootImport } from '@api/integrations/chatbot/chatwoot/utils/chatwoot-import-helper';
import * as s3Service from '@api/integrations/storage/s3/libs/minio.server';
import { ProviderFiles } from '@api/provider/sessions';
import { PrismaRepository, Query } from '@api/repository/repository.service';
import { chatbotController, waMonitor } from '@api/server.module';
import { CacheService } from '@api/services/cache.service';
import { ChannelStartupService } from '@api/services/channel.service';
import { guardedSend, isAlbumItem, isPaced, rethrowRefusal, warning } from '@api/services/send-limits';
import { cancellableWait, noteIncoming, SendRefusedError } from '@api/services/send-pace';
import { typingNotice } from '@api/services/typing-notice';
import { Events, MessageSubtype, TypeMediaMessage, wa } from '@api/types/wa.types';
import { CacheEngine } from '@cache/cacheengine';
import {
  AudioConverter,
  Baileys,
  CacheConf,
  Chatwoot,
  ConfigService,
  configService,
  Database,
  Log,
  Openai,
  ProviderSession,
  QrCode,
  S3,
  Voip,
} from '@config/env.config';
import { INSTANCE_DIR } from '@config/path.config';
import { BadRequestException, InternalServerErrorException, NotFoundException } from '@exceptions';
import { Boom } from '@hapi/boom';
import { createId as cuid } from '@paralleldrive/cuid2';
import { Instance, InstanceConnectionStatus, Message, Prisma } from '@prisma/client';
import { answeredInTime } from '@utils/answeredInTime';
import {
  AudioLimits,
  audioLimits,
  convertAudio,
  FFMPEG_PATH,
  InvalidAudioError,
  openAudio,
  postToConverter,
} from '@utils/convertAudio';
import { createJid, isPersonJid, mayBeTwoPeople, otherWriting } from '@utils/createJid';
import { detectAudioType } from '@utils/detectAudioType';
import { fetchLatestWaWebVersion } from '@utils/fetchLatestWaWebVersion';
import { jsonPath } from '@utils/jsonPath';
import { fetchLinkPreview, fetchUrlInfo } from '@utils/linkPreview';
import { makeProxyAgent, proxyAddress } from '@utils/makeProxyAgent';
import { describeDocument, nameOfType, typeOfMedia, withoutDataUrl, withUpload } from '@utils/mediaFile';
import { mediaObjectName } from '@utils/mediaObjectName';
import { messageOfId } from '@utils/messageOfId';
import { mysqlKeyIs, mysqlKeyStart } from '@utils/mysqlMessageKey';
import { resolveMentionsEveryOne } from '@utils/normalizeSendMessageOptions';
import { getOnWhatsappCache, saveOnWhatsappCache, senderOf } from '@utils/onWhatsappCache';
import { assertPublicMediaUrl, publicHttpAgents } from '@utils/outboundAddress';
import { type Agents, discardBody, mediaRequest, textRequest } from '@utils/outboundHttp';
import { mentionInPoll } from '@utils/pollMentions';
import { postgresTable } from '@utils/postgresSchema';
import { pickProxyUrl } from '@utils/proxyList';
import { status } from '@utils/renderStatus';
import { sendTelemetry } from '@utils/sendTelemetry';
import { titledText } from '@utils/titledText';
import useMultiFileAuthStatePrisma from '@utils/use-multi-file-auth-state-prisma';
import { AuthStateProvider } from '@utils/use-multi-file-auth-state-provider-files';
import { useMultiFileAuthStateRedisDb } from '@utils/use-multi-file-auth-state-redis-db';
import { catalogFailure, throwWhatsAppError, WhatsAppFailure, whatsappFailure } from '@utils/whatsappError';
import { REDIS_ANSWER_MS, within } from '@utils/within';
import axios from 'axios';
import makeWASocket, {
  AnyMessageContent,
  BinaryNode,
  BufferedEventData,
  BufferJSON,
  CacheStore,
  CatalogCollection,
  Chat,
  ConnectionState,
  Contact,
  decryptPollVote,
  delay,
  DisconnectReason,
  generateMessageIDV2,
  generateWAMessageFromContent,
  getAggregateVotesInPollMessage,
  getBinaryNodeChild,
  GetCatalogOptions,
  getContentType,
  getDevice,
  GroupMetadata,
  GroupParticipant,
  isHostedLidUser,
  isHostedPnUser,
  isJidBroadcast,
  isJidGroup,
  isJidNewsletter,
  isLidUser,
  isPnUser,
  jidNormalizedUser,
  makeCacheableSignalKeyStore,
  MessageUpsertType,
  MessageUserReceiptUpdate,
  MiscMessageGenerationOptions,
  normalizeMessageContent,
  ParticipantAction,
  prepareWAMessageMedia,
  Product,
  proto,
  UserFacingSocketConfig,
  WACallEvent,
  WAMediaUpload,
  WAMessage,
  WAMessageKey,
  WAPresence,
  WASocket,
} from 'baileys';
import { Label } from 'baileys/lib/Types/Label';
import { LabelAssociation } from 'baileys/lib/Types/LabelAssociation';
import { isArray, isBase64, isURL } from 'class-validator';
import { createCipheriv, createHash, createHmac, randomBytes } from 'crypto';
import EventEmitter2 from 'eventemitter2';
import FormData from 'form-data';
import { rm } from 'fs/promises';
import Long from 'long';
import mimeTypes from 'mime-types';
import NodeCache from 'node-cache';
import cron, { type ScheduledTask } from 'node-cron';
import { join } from 'path';
import P from 'pino';
import qrcode, { QRCodeToDataURLOptions } from 'qrcode';
import sharp from 'sharp';
import { Readable } from 'stream';
import { v4 } from 'uuid';

import {
  isLinked,
  isLogoutStreamError,
  RECONNECT_NOTES,
  ReconnectCircuit,
  reconnectDelayMs,
  reconnectNote,
} from './baileys-reconnect';
import { BaileysMessageProcessor } from './baileysMessage.processor';
import { AccountLimitsService } from './features/account-limits.service';
import { CommunityService } from './features/community.service';
import { ExtrasService } from './features/extras.service';
import { isAboutJoinRequests, JoinRequestService, personOf, turnedAway } from './features/join-request.service';
import { JoinRuleService } from './features/join-rule.service';
import { NewsletterService } from './features/newsletter.service';
import type { FeatureDependencies } from './features/whatsapp.feature';
import { shouldPersistConnectionStatus } from './helpers/connectionStatus.helper';
import {
  HISTORY_FAILURES_LOGGED,
  HISTORY_MAX_FAILURES_IN_A_ROW,
  isDatabaseDown,
  isDatabaseUnavailable,
  shortErrorReason,
} from './helpers/dbError.helper';
import {
  downloadMediaContent,
  downloadMessageMedia,
  downloadStoredMedia,
  MediaRefusedError,
  storedMediaUrl,
} from './helpers/incomingMedia.helper';
import { buildInteractiveBizNode, buildListBizNode, toNativeFlowButton } from './helpers/interactiveMessage.helper';
import { shouldHandleSocketClose, SocketRestartError } from './helpers/socketRestart.helper';
import { useVoiceCallsBaileys } from './voiceCalls/useVoiceCallsBaileys';
import { loadVoipBackend } from './voip/voip.backend';
import { VoipCallService } from './voip/voip.service';

export interface ExtendedIMessageKey extends proto.IMessageKey {
  remoteJidAlt?: string;
  participantAlt?: string;
  server_id?: string;
  isViewOnce?: boolean;
}

export type ChatRaw = {
  remoteJid: string;
  instanceId: string;
  name?: string;
  unreadMessages?: number;
};

function validChatId(id: unknown): id is string {
  return typeof id === 'string' && id.length > 0;
}

/** Receipts can arrive out of order: a late delivery does not undo a read. */
function isLaterStatus(next: string, current?: string | null): boolean {
  const order = Object.values(status) as string[];
  return order.indexOf(next) > order.indexOf(current);
}

/** Postgres takes no NUL character, and a contact can send one: the row would be refused and the message lost. */
function storable<T>(row: T): T {
  const text = JSON.stringify(row);
  if (!text?.includes('\\u0000')) return row;
  return JSON.parse(text, (_name, value) => (typeof value === 'string' ? value.split('\0').join('') : value));
}

/**
 * The rows of a history batch. An old message comes without a status and is announced as delivered, but in the
 * database that means unread: only as many as WhatsApp says are, the newest ones, keep it.
 */
function historyRows(messagesRaw: any[], chats: Chat[]): any[] {
  const left = new Map((chats ?? []).map((chat) => [chat?.id, unreadCount(chat?.unreadCount)]));
  const read = new Set<any>();
  for (const row of [...messagesRaw].sort((a, b) => b.messageTimestamp - a.messageTimestamp)) {
    if (row.key.fromMe !== false || row.status !== status[3]) continue;
    const unread = left.get(row.key.remoteJid) ?? 0;
    if (unread) left.set(row.key.remoteJid, unread - 1);
    else read.add(row);
  }
  return messagesRaw.map((row) => storable(read.has(row) ? { ...row, status: null } : row));
}

function unreadCount(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 2147483647 ? value : 0;
}

const groupMetadataCache = new CacheService(new CacheEngine(configService, 'groups').getEngine());

// On-demand history: the phone answers at most 50 older messages per request, and we ask at most once every 5 s.
const HISTORY_ON_DEMAND_MAX = 50;
const HISTORY_ON_DEMAND_GAP_MS = 5000;
// Ids looked up at once: each one is a parameter of the query. MySQL has no index of the id, so each query reads every
// message of the instance: a whole batch goes in one, below its limit of parameters.
const HISTORY_IDS_PER_QUERY = 500;
const HISTORY_IDS_PER_QUERY_MYSQL = 50_000;

// An import of lost messages of Chatwoot that takes longer than this is given up for lost.
const LOST_MESSAGES_LIMIT_MS = 45 * 60_000;

// How long the answer of a sent message waits for the database.
const AFTER_SEND_WAIT_MS = 3000;
/** How long a new connection waits for the credentials of the previous one to be stored. */
const CREDENTIALS_STORED_MS = 5000;
// The same for its transcription, its upload and its base64, all together.
const EXTRAS_WAIT_MS = 20_000;
// A received message waits this long for its transcription before going on without it.
const TRANSCRIPTION_WAIT_MS = 60_000;

const EDIT_WINDOW_SECONDS = 15 * 60;

/** `secretEncType` of the editions: of an event, of a message and of a poll. The last one is not in the proto yet. */
const ENCRYPTED_EDITIONS = new Set([1, 2, 4]);
const ENCRYPTED_EDITIONS_WAITING = 100;

/** The one of the system. The Docker image brings it. */
const GROUP_METADATA_TTL_MS = 60 * 60 * 1000;

/** WhatsApp answered that the group does not exist or that this account is not in it. */
const isNotInGroup = (error: unknown) => [401, 403, 404].includes(whatsappFailure(error).code);

// Adicione a função getVideoDuration no início do arquivo
async function getVideoDuration(input: Buffer): Promise<number> {
  const MediaInfoFactory = (await import('mediainfo.js')).default;
  const mediainfo = await MediaInfoFactory({ format: 'JSON' });

  const result = await mediainfo.analyzeData(
    () => input.length,
    async (size: number, offset: number) => input.subarray(offset, offset + size),
  );
  const generalTrack = JSON.parse(result).media.track.find((t: any) => t['@type'] === 'General');

  return Math.round(parseFloat(generalTrack.Duration));
}

function normalizeListType(listMessage?: proto.Message.IListMessage | null): void {
  if (listMessage?.listType === proto.Message.ListMessage.ListType.PRODUCT_LIST) {
    listMessage.listType = proto.Message.ListMessage.ListType.SINGLE_SELECT;
  }
}

// Disappearing messages arrive wrapped in an `ephemeralMessage` envelope; the content is the inner message.
function unwrapEphemeral(message?: proto.IMessage | null): proto.IMessage | null | undefined {
  return message?.ephemeralMessage?.message ?? message;
}

const DISCONNECT_STOPS = ['401', '403', '440'];
const STATUS_CONTINUATION = Symbol('status-continuation');

// A quoted photo or an ad carries its preview as bytes, ten times bigger once in JSON: Pusher and SQS would
// drop the whole text for its size.
function withoutPreviewImages(value: any): any {
  if (Array.isArray(value)) return value.map(withoutPreviewImages);
  if (!value || typeof value !== 'object' || ArrayBuffer.isView(value)) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => key !== 'jpegThumbnail' && key !== 'thumbnail')
      .map(([key, inner]) => [key, withoutPreviewImages(inner)]),
  );
}

/** For the whole catalog. The own one waits first for a token, which takes Baileys up to 30 seconds. */
const CATALOG_TIMEOUT_MS = 45_000;

function catalogHasMore(cursor?: string): boolean {
  try {
    return JSON.parse(atob(JSON.parse(atob(cursor)).pagination_cursor)).fetcher_has_more === true;
  } catch {
    return false; // No cursor, or one of another shape: this was the last page.
  }
}

/** The server and the port of a listed proxy. Written in another way, any part of it can be the password. */
const LISTED_PROXY = /^http:\/\/(?:[^\s:@/?#]*(?::[^\s:@/?#]*)?@)?((?:[\w.-]+|\[[\da-f:.]+\]):\d{1,5})\s*$/i;

/** Its reason goes to the log, and it can have a part of the list. */
class ProxyListError extends Error {
  constructor() {
    super(
      'The list of proxies could not be used, and the account is not connected without a proxy. ' +
        'Check that its address answers with one host:port per line',
    );
  }
}

/**
 * Baileys connects through `agent`, and gives `fetchAgent` straight to http.request for what it uploads and downloads.
 * The one of `options` is for what it downloads to send, such as the photo whose text is edited.
 */
function socketAgents(agent?: ReturnType<typeof makeProxyAgent>): Partial<UserFacingSocketConfig> | undefined {
  if (!agent) return undefined;
  const httpsAgent = agent as any;
  return { agent: httpsAgent, fetchAgent: httpsAgent, options: { agent: httpsAgent } };
}

export class BaileysStartupService extends ChannelStartupService {
  private messageProcessor = new BaileysMessageProcessor();

  constructor(
    public readonly configService: ConfigService,
    public readonly eventEmitter: EventEmitter2,
    public readonly prismaRepository: PrismaRepository,
    public readonly cache: CacheService,
    public readonly chatwootCache: CacheService,
    public readonly baileysCache: CacheService,
    private readonly providerFiles: ProviderFiles,
  ) {
    super(configService, eventEmitter, prismaRepository, chatwootCache);
    this.instance.qrcode = { count: 0 };
    this.messageProcessor.mount({
      onMessageReceive: this.messageHandle['messages.upsert'].bind(this), // Bind the method to the current context
    });

    this.authStateProvider = new AuthStateProvider(this.providerFiles);
  }

  private authStateProvider: AuthStateProvider;
  private readonly msgRetryCounterCache: CacheStore = new NodeCache();
  private readonly userDevicesCache: CacheStore = new NodeCache({ stdTTL: 300000, useClones: false });
  /** The one in use, when the settings give the address of a list of proxies. */
  private listedProxy?: string;
  private endSession = false;
  private isDeleting = false; // Flag to prevent reconnection during deletion
  private logBaileys = this.configService.get<Log>('LOG').BAILEYS;
  private eventProcessingQueue: Promise<void> = Promise.resolve();
  private credentialsSaved: Promise<void> = Promise.resolve();
  /** The ones whose last change is not stored: what is stored is older. */
  private unsavedAuthState?: wa.Instance['authState'];
  private credentialsChanges = 0;
  /** The ones of a session that was logged out: what was still to be stored of them must not bring it back. */
  private discardedAuthState?: wa.Instance['authState'];
  private restartPromise?: Promise<WASocket>;
  private labelAssociationSnapshotCollector?: {
    observedLabelState: boolean;
    labelsByChatId: Map<string, Set<string>>;
  };
  private _lastStream515At = 0;
  private reconnectAttempts = 0;
  private reconnectCircuit = new ReconnectCircuit(this.configService.get<Baileys>('BAILEYS').RECONNECT);
  private reconnectTimer: NodeJS.Timeout | undefined;
  private reconnectWith: () => Promise<unknown>;
  /** Connections that are being prepared. */
  private opening = 0;
  /** Changes when the instance is stopped: a connection that was being prepared then must not open. */
  private stops = 0;
  /** Unlike a logout, for good: its data is being deleted. */
  private removed = false;
  /** The process ends. */
  private isLeaving = false;
  private wavoip?: ReturnType<typeof useVoiceCallsBaileys>;
  private lostMessagesTask?: ScheduledTask;
  /** When the import that is running began. One that never answers must not hold the next ones for ever. */
  private lostMessagesSince?: number;

  /** WhatsApp has sent all that it kept while this instance was disconnected. */
  private hasReceivedPending = false;

  private readonly featureDependencies: FeatureDependencies = {
    client: () => this.client,
    whatsappNumber: (data) => this.whatsappNumber(data),
    groupMetadata: (groupJid) => this.getGroupMetadataCache(groupJid),
    recordSent: (message, options) => this.recordSentMessage(message, options),
    groupAtHand: (groupJid) => this.groupAtHand(groupJid, GROUP_METADATA_TTL_MS),
    knownLidOf: (phone) => this.knownLidOf(phone),
    phoneOfLid: (lid) => this.phoneOfLid(lid),
    rememberAddresses: (pairs) => this.attempt('Addresses of people', () => this.rememberAddresses(pairs)),
    turnedAway: (groupJid, people) => this.attempt('Rules to join', () => this.joinRules.keepOut(groupJid, people)),
  };
  public readonly communities = new CommunityService(this.featureDependencies);
  public readonly newsletters = new NewsletterService(this.featureDependencies);
  public readonly extras = new ExtrasService(this.featureDependencies);
  public readonly joinRequests = new JoinRequestService(this.featureDependencies);
  public readonly joinRules = new JoinRuleService({
    prisma: this.prismaRepository,
    instanceId: () => this.instanceId,
    isOpen: () => this.connectionStatus.state === 'open',
    hasCaughtUp: () => this.hasReadAll(),
    ignoresGroups: async () => !!(await this.findSettings())?.groupsIgnore,
    requests: this.joinRequests,
    announce: (notice) => this.sendDataWebhook(Events.GROUP_JOIN_REQUEST, notice),
    attempt: (step, run) => this.attempt(step, run),
  });
  public readonly accountLimits = new AccountLimitsService({
    client: () => this.client,
    isOpen: () => this.connectionStatus.state === 'open',
    announce: (notice) => this.sendDataWebhook(Events.ACCOUNT_LIMITS_UPDATE, notice),
    pause: (reason) => this.pauseSending(reason),
  });

  /** Real voice calls (baileys-voip). Inert unless VOIP_ENABLED=true. */
  public readonly voip = new VoipCallService({
    enabled: this.configService.get<Voip>('VOIP').ENABLED,
    recordingsDir: this.configService.get<Voip>('VOIP').RECORDINGS_DIR,
    maxCallSeconds: this.configService.get<Voip>('VOIP').MAX_CALL_SECONDS,
    bridgeUrl: this.configService.get<Voip>('VOIP').BRIDGE_URL,
    bridgeToken: this.configService.get<Voip>('VOIP').BRIDGE_TOKEN,
    bridgeCushionMs: this.configService.get<Voip>('VOIP').BRIDGE_CUSHION_MS,
    bridgeConnectTimeoutMs: this.configService.get<Voip>('VOIP').BRIDGE_CONNECT_TIMEOUT_MS,
    connectorAllowedHosts: this.configService.get<Voip>('VOIP').CONNECTOR_ALLOWED_HOSTS,
    maxTotalCalls: this.configService.get<Voip>('VOIP').MAX_CONCURRENT_CALLS,
    ffmpegPath: FFMPEG_PATH,
    instanceId: () => this.instanceId,
    instanceName: () => this.instance.name,
    whatsappOpen: () => this.connectionStatus.state === 'open',
    loadBackend: loadVoipBackend,
    history: this.prismaRepository,
    settingsStore: {
      read: async (instanceId) => {
        const row = await this.prismaRepository.voipSetting.findUnique({ where: { instanceId } });
        return row;
      },
      saveAttempts: async (instanceId, attempts) => {
        await this.prismaRepository.voipSetting.update({ where: { instanceId }, data: { attempts } });
      },
      saveCalls: async (instanceId, lastDay) => {
        const calls = lastDay.map((call) => ({ ...call }));
        await this.prismaRepository.voipSetting.upsert({
          where: { instanceId },
          create: { instanceId, config: {}, calls },
          update: { calls },
        });
      },
      write: async (instanceId, config, access) => {
        const data = {
          config: { ...config },
          connector: { ...access.connector },
          limits: { ...access.limits },
          limitsPermission: { ...access.limitsPermission },
        };
        await this.prismaRepository.voipSetting.upsert({
          where: { instanceId },
          create: { instanceId, ...data },
          update: data,
        });
      },
    },
    confirmedNumber: async (from) => {
      const pn = await this.confirmedCaller(from);
      return pn?.endsWith('@s.whatsapp.net') ? pn.split('@')[0] : undefined;
    },
    confirmedLid: (from) => this.client.signalRepository.lidMapping.getLIDForPN(jidNormalizedUser(from)),
    // Calls can be told of before the connection is open, which is when `wuid` is known.
    ownNumber: () => (this.instance.wuid ?? this.client?.authState?.creds?.me?.id)?.split(/[:@]/)[0],
    allowAutoAnswer: async (from) => {
      const expected = process.env.VOIP_AUTO_ANSWER_NUMBER;
      if (!expected || !/^\d{5,15}$/.test(expected)) return false;
      if (process.env.VOIP_AUTO_ANSWER_INSTANCE !== this.instance.name) return false;
      return (await this.confirmedCaller(from)) === `${expected}@s.whatsapp.net`;
    },
    emit: (event, data) =>
      this.sendDataWebhook(Events.CALL, { event, ...data }).catch((error) => this.logger.warn(error)),
    logger: this.logger,
  });

  // Never reuse a previous tenant’s IDs when an instance name is recycled.
  private historyIds?: Set<string>;
  private historySyncMessageCount = 0;
  private historySyncChatCount = 0;
  private historySyncContactCount = 0;
  private historyQueue = Promise.resolve();
  public readonly historyStatus = {
    pending: 0,
    received: 0,
    saved: 0,
    discarded: 0,
    failed: 0,
    errors: 0,
    progress: null as number | null,
    updatedAt: null as string | null,
  };
  private lastHistoryRequestAt = 0;

  // Cache TTL constants (in seconds)
  private readonly UPDATE_CACHE_TTL_SECONDS = 30 * 60; // 30 minutes - avoid duplicate status updates

  // Reconnect behaviour for the Baileys "stream:error 515" sequence.
  // After WhatsApp emits 515 it usually closes with `loggedOut`; that close is *not* a real logout
  // and we should reconnect. We treat any close arriving within this grace window as 515-driven,
  // unless a later stream error is itself a logout (516 or a <conflict>).
  private static readonly STREAM_515_RECONNECT_GRACE_MS = 30_000;
  // The numeric WhatsApp stream-error code that triggers the grace-period reconnect above.
  private static readonly STREAM_ERROR_CODE_RECONNECT = '515';

  public stateConnection: wa.StateConnection = { state: 'close' };

  /** Closed, but on its way to connect again: nobody has to ask for it. */
  public get isReconnecting() {
    return !!this.reconnectTimer || this.opening > 0;
  }

  private isBooting = false;
  private hasOpened = false;

  /** On its way to the first connection since it was loaded. One that waits for its phone to be linked is not. */
  public get isStarting() {
    if (this.hasOpened || this.endSession) return false;
    // Before there is a socket, only an account that was connected once has its number in the row.
    if (this.client ? !isLinked(this.client.authState?.creds) : !this.instance.ownerJid) return false;
    return this.isBooting || this.isReconnecting || this.stateConnection.state === 'connecting';
  }

  private connectionEventOrder = 0;
  private connectionStatusWrites: Promise<unknown> = Promise.resolve();

  public phoneNumber: string;

  private pairingCodeSocket: WASocket | undefined;
  /** The newest QR code that was announced, and the pairing it is of. */
  private announcedQr?: { pairing: wa.QrCode; count: number };

  public get connectionStatus() {
    return this.stateConnection;
  }

  /** Ends the connection and everything that works on its own for this instance, whatever its state. */
  public async stop() {
    this.removed = true;
    await this.stopReconnecting();
    this.client?.ws?.close();
    this.client?.end(new Error('Instance stopped'));
    // What it was storing, such as a file, would be left behind when the instance is deleted.
    await within(this.eventProcessingQueue, 10_000);
  }

  /**
   * The process ends: WhatsApp keeps from here on what arrives, and delivers it when the server is back. It is not a
   * logout, and the instance stays stored as it is, so that it connects again at boot. What had arrived is processed.
   */
  public async leave() {
    this.isLeaving = true;
    this.stops++;
    this.connectionEventOrder++;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
    this.stopHelpers();
    this.joinRules.halt();
    try {
      // WhatsApp already knows that these arrived, and Baileys discards the ones it still groups when it ends.
      this.client?.ev.flush();
      await this.client?.end(new SocketRestartError('The server stops'));
    } finally {
      await this.credentialsSaved;
      // The last try for the ones that could not be stored, before waiting for the messages, which can take it all.
      const { authState } = this.instance;
      if (authState && authState === this.unsavedAuthState) await this.saveCredentials();
      await this.eventProcessingQueue;
      await this.joinRules.end();
    }
  }

  private async stopReconnecting() {
    this.isDeleting = true;
    this.endSession = true;
    this.stops++;
    this.connectionEventOrder++;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
    this.stopHelpers();
    this.joinRules.halt();

    this.messageProcessor.onDestroy();
    await this.voip.detach();
  }

  private stopHelpers() {
    this.wavoip?.removeAllListeners();
    this.wavoip?.disconnect();
    this.wavoip = undefined;
    void this.lostMessagesTask?.destroy();
    this.lostMessagesTask = undefined;
  }

  public async logoutInstance() {
    if (!(await this.closeSession()))
      throw new Error('The file server or Redis did not delete the session, which is still stored: repeat the logout');
  }

  /** Says whether the stored credentials were deleted. */
  private async closeSession(): Promise<boolean> {
    const stopping = this.stopReconnecting();
    const eventOrder = this.connectionEventOrder;
    await stopping;

    if (this.client) {
      try {
        await this.client.logout('Log out instance: ' + this.instanceName);
      } catch (error) {
        // Downgraded to warn: logout failures here are recoverable — the
        // credential cleanup below still runs and the DB row is forced to 'close'.
        this.logger.warn(
          `logoutInstance: client.logout() failed (${(error as Error)?.message}), proceeding with credential cleanup`,
        );
      }

      // Improved socket cleanup.
      try {
        this.client.ws?.close();
        this.client.end(new Error('Instance logout'));
      } catch {
        // ignore — ws may already be closed
      }
    }

    // Force the in-memory connection state to 'close' so any concurrent reader
    // observes the post-logout state immediately, even if the DB update below
    // is delayed.
    this.stateConnection = { state: 'close', statusReason: 401 };

    const isDeleted = await this.clearStoredCredentials(eventOrder).catch((error) => {
      // Not awaited: it is stored when the database is back, and whoever asked has to know now that it failed.
      void this.persistConnectionStatus('close', eventOrder, this.stoppedNote()).catch(() => undefined);
      throw error;
    });
    if (!isDeleted) await this.persistConnectionStatus('close', eventOrder, this.stoppedNote());
    return isDeleted;
  }

  /** Its session is still stored, and it was closed on purpose: it only connects when somebody asks for it. */
  private stoppedNote() {
    this.mayHaveReconnectNote = true;
    return { disconnectionObject: RECONNECT_NOTES.stopped };
  }

  /** A logout that somebody asked for outside the API: whoever watches the instance is told, as in any other closing. */
  public async disconnectInstance() {
    // Repeated, it would announce it again and lose why it was closed.
    const connected = this.stateConnection.state !== 'close' || this.isReconnecting;
    // If the credentials stay, the log says it, and whoever watches the instance is told all the same that it closed.
    const isDeleted = await this.closeSession().catch((error) => {
      this.logger.error(`The stored session was not deleted: ${shortErrorReason(error)}`);
      return false;
    });
    const note = isDeleted ? undefined : this.stoppedNote();
    if (!connected) {
      if (note) await this.persistConnectionStatus('close', this.connectionEventOrder, note);
      return;
    }
    const disconnection = {
      disconnectionAt: new Date(),
      disconnectionReasonCode: DisconnectReason.loggedOut,
      disconnectionObject: JSON.stringify({ error: 'Logged out', date: new Date() }),
    };
    this.sendDataWebhook(Events.STATUS_INSTANCE, { instance: this.instance.name, status: 'closed', ...disconnection });
    await this.persistConnectionStatus('close', this.connectionEventOrder, { ...disconnection, ...note });
    if (this.configService.get<Chatwoot>('CHATWOOT').ENABLED && this.localChatwoot?.enabled) {
      this.chatwootService.eventWhatsapp(
        Events.STATUS_INSTANCE,
        { instanceName: this.instance.name, instanceId: this.instanceId },
        { instance: this.instance.name, status: 'closed' },
      );
    }
    this.eventEmitter.emit('logout.instance', this.instance.name, 'inner');
    this.tellConnection({ instance: this.instance.name, ...this.stateConnection });
  }

  /**
   * Wipe the stored auth credentials and mark the instance as closed.
   *
   * Extracted from logoutInstance() so the loggedOut path in connectionUpdate()
   * can reuse it. Leaving half-valid credentials behind is what makes an
   * instance impossible to pair again: Baileys sees the stored identity and
   * tries to re-authenticate instead of requesting a pairing QR code.
   */
  private async clearStoredCredentials(eventOrder = this.connectionEventOrder): Promise<boolean> {
    const db = this.configService.get<Database>('DATABASE');
    const cache = this.configService.get<CacheConf>('CACHE');
    const provider = this.configService.get<ProviderSession>('PROVIDER');
    this.discardedAuthState = this.instance.authState;

    let isDeleted = !provider?.ENABLED || (await this.removeFileSession());

    // With the credentials in the database, only the keys are there.
    if (cache?.REDIS.ENABLED) {
      // How many it deleted, or nothing when it failed or did not answer.
      const deleted = await within(this.cache.delete(this.instance.id), REDIS_ANSWER_MS);
      if (deleted === undefined && cache.REDIS.URI) isDeleted = false;
    }

    if (db.SAVE_DATA.INSTANCE) {
      // With Redis it would only ask Redis again, and wait without end if it is not there.
      if (!cache?.REDIS.ENABLED) {
        const authState = await useMultiFileAuthStatePrisma(this.instance.id, this.cache);

        await authState.removeCreds();
      }
      await rm(join(INSTANCE_DIR, this.instance.id), { recursive: true, force: true });
    }

    const sessionExists = await this.prismaRepository.session.findFirst({ where: { sessionId: this.instanceId } });
    if (sessionExists) {
      await this.prismaRepository.session.delete({ where: { sessionId: this.instanceId } });
    }

    await this.persistConnectionStatus('close', eventOrder);

    this.instance.qrcode = { count: 0 };
    return isDeleted;
  }

  private async removeFileSession(): Promise<boolean> {
    const [response, error] = await this.providerFiles.removeSession(this.instanceId);
    if (!error || response?.status === 404) return true;
    this.logger.error(`The file server did not delete the session: ${shortErrorReason(error)}`);
    return false;
  }

  public async getProfileName() {
    let profileName = this.client.user?.name ?? this.client.user?.verifiedName;
    if (!profileName) {
      const data = await this.prismaRepository.session.findUnique({ where: { sessionId: this.instanceId } });

      if (data) {
        const creds = JSON.parse(JSON.stringify(data.creds), BufferJSON.reviver);
        profileName = creds.me?.name || creds.me?.verifiedName;
      }
    }

    return profileName;
  }

  public async getProfileStatus() {
    const status = await this.client.fetchStatus(this.instance.wuid);

    return status[0]?.status;
  }

  public get profilePictureUrl() {
    return this.instance.profilePictureUrl;
  }

  public get qrCode(): wa.QrCode {
    return {
      pairingCode: this.instance.qrcode?.pairingCode,
      pairingCodeError: this.instance.qrcode?.pairingCodeError,
      code: this.instance.qrcode?.code,
      base64: this.instance.qrcode?.base64,
      count: this.instance.qrcode?.count,
    };
  }

  private persistConnectionStatus(
    next: InstanceConnectionStatus,
    eventOrder: number,
    data?: Omit<Prisma.InstanceUpdateInput, 'connectionStatus'>,
  ): Promise<boolean> {
    let hasChanged = false;
    // Serialize in-flight writes so an older update cannot finish after a newer one.
    const save = async () => {
      if (eventOrder !== this.connectionEventOrder) return false;

      const where = { id: this.instanceId };
      // Read every time: logout and instance cleanup also write the status straight to the database.
      const persisted = (await this.prismaRepository.instance.findUnique({ where, select: { connectionStatus: true } }))
        ?.connectionStatus;

      const statusChanged = shouldPersistConnectionStatus(persisted, next, eventOrder, this.connectionEventOrder);
      // Written before, in an attempt whose answer was lost.
      hasChanged ||= statusChanged;
      if (!statusChanged && (!data || eventOrder !== this.connectionEventOrder)) return hasChanged;

      await this.prismaRepository.instance.update({
        where,
        data: { ...data, ...(statusChanged ? { connectionStatus: next } : {}) },
      });
      return hasChanged;
    };
    const write = this.connectionStatusWrites.then(() => this.retryStorage(save));

    this.connectionStatusWrites = write.catch(() => undefined);
    return write;
  }

  /** The socket for our own typing notices. See `guardSocket`. */
  private typist: WASocket;

  /** The preview of a link that Baileys would add is made here: see `fetchUrlInfo`. */
  private withUrlInfo(args: any[]) {
    const [jid, content, options, ...rest] = args;
    if (typeof content?.text !== 'string' || !/https?:\/\//.test(content.text)) return args;
    const getUrlInfo = (url: string) => fetchUrlInfo(url, this.client.waUploadToServer, this.proxyAgents());
    return [jid, content, { getUrlInfo, ...options }, ...rest];
  }

  private guardSocket(socket: WASocket) {
    // Protect callers outside the channel too, including direct sends from integrations.
    const stop = async (reason: string) => {
      if (this.client === socket) await this.pauseSending(reason);
    };
    const { sendPresenceUpdate } = socket;
    // Last online status asked for through the API. It wins over `alwaysOnline`.
    let requested: WAPresence | undefined;
    const staysOnline = () => (requested ? requested === 'available' : !!this.localSettings.alwaysOnline);
    // The pace types with the original function; typing asked for by anyone else is ignored while it is on.
    const typist: WASocket = Object.create(socket, {
      sendPresenceUpdate: {
        value: async (type: WAPresence, jid?: string) => {
          if (type !== 'unavailable' || !staysOnline()) await sendPresenceUpdate(type, jid);
        },
      },
    });
    this.typist = typist;
    if (sendPresenceUpdate) {
      socket.sendPresenceUpdate = new Proxy(sendPresenceUpdate, {
        apply: async (target, context, args) => {
          if (args[1] && (await this.isPaced())) return;
          if (!args[1] && ['available', 'unavailable'].includes(args[0])) requested = args[0];
          return Reflect.apply(target, context, args);
        },
      });
    }
    for (const method of ['sendMessage', 'relayMessage'] as const) {
      if (!socket[method]) continue;
      Object.assign(socket, {
        [method]: new Proxy(socket[method] as (...args: any[]) => Promise<unknown>, {
          apply: (target, context, args) =>
            guardedSend(
              this.prismaRepository,
              this.instanceId,
              typist,
              args[0],
              () => Reflect.apply(target, context, method === 'sendMessage' ? this.withUrlInfo(args) : args),
              stop,
              isAlbumItem(args[1]) || (args[0] === 'status@broadcast' && args[2]?.[STATUS_CONTINUATION] === true),
              args[1],
              (mayAsk) => this.accountLimits.newChatsStop(mayAsk),
            ),
        }),
      });
    }
    if (socket.readMessages) {
      // Every read of ours goes through here: the API, the read on arrival and the pace. WhatsApp tells the other
      // devices, not the one that read.
      socket.readMessages = new Proxy(socket.readMessages, {
        apply: async (target, context, [keys]) => {
          await Reflect.apply(target, context, [keys]);
          this.afterEvents('Read messages', () => this.noteRead(keys));
        },
      });
    }
    if (socket.onWhatsApp) {
      socket.onWhatsApp = new Proxy(socket.onWhatsApp, {
        apply: async (target, context, numbers) => {
          await this.assertActive(DISCONNECT_STOPS);
          try {
            return await Reflect.apply(target, context, numbers);
          } catch (error) {
            const reason = warning(error, 'whatsapp');
            if (reason) await stop(reason);
            throw error;
          }
        },
      });
    }
  }

  /** Shows "typing…" in the chat until `run` ends, also when it fails. The human pace does it on its own. */
  public async whileTyping<T>(jid: string, run: () => Promise<T>): Promise<T> {
    if (await this.isPaced()) return run();
    const notice = typingNotice(this.typist, jid);
    try {
      await notice.show('composing');
      return await run();
    } finally {
      await notice.end();
    }
  }

  /** True when `sendLimits.pace` decides the waits of this instance. */
  public async isPaced(): Promise<boolean> {
    return isPaced(this.prismaRepository, this.instanceId).catch(() => false);
  }

  // Called only by operator-initiated connect actions, never by boot or timers.
  public async releaseDisconnectStop() {
    await this.connectionStatusWrites;
    await this.prismaRepository.instance.updateMany({
      where: { id: this.instanceId, sendStop: { in: DISCONNECT_STOPS } },
      data: { sendStop: null },
    });
  }

  private async assertActive(reasons?: string[]) {
    const state = await this.prismaRepository.instance.findUnique({
      where: { id: this.instanceId },
      select: { sendStop: true },
    });
    if (state?.sendStop && (!reasons || reasons.includes(state.sendStop)))
      throw new BadRequestException(
        'Conexão suspensa: ' + state.sendStop + '. Revise o aviso antes de usar /settings/resumeSending.',
      );
  }

  /** A rate warning pauses the sends and announces it. The session and the voice calls stay up. */
  private async pauseSending(reason: string) {
    const paused = await this.prismaRepository.instance.updateMany({
      where: { id: this.instanceId, sendStop: null },
      data: { sendStop: reason },
    });
    // Already suspended: keep the first reason and do not announce it again.
    if (paused?.count === 0) return;
    this.tellConnection({
      instance: this.instance.name,
      state: this.stateConnection.state,
      reason,
      stopped: true,
    });
  }

  private async stopSending(reason: string, close = false) {
    this.stateConnection = { state: 'close' };
    this.connectionEventOrder++;
    // WhatsApp refused the account: a connection that is being prepared must not open either.
    if (DISCONNECT_STOPS.includes(reason)) this.stops++;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
    const write = this.connectionStatusWrites.then(async () => {
      // It no longer waits to reconnect: in the same write, so that a restart in between does not connect it.
      const note = this.mayHaveReconnectNote ? { disconnectionObject: Prisma.DbNull } : {};
      await this.retryStorage(() =>
        this.prismaRepository.instance.update({
          where: { id: this.instanceId },
          data: { sendStop: reason, connectionStatus: 'close', ...note },
        }),
      );
      this.mayHaveReconnectNote = false;
    });
    this.connectionStatusWrites = write.catch(() => undefined);
    if (close) this.client?.end(new SocketRestartError('suspended'));
    await write;
    this.tellConnection({
      instance: this.instance.name,
      state: 'close',
      reason,
      stopped: true,
    });
  }

  private async connectionUpdate({ qr, connection, lastDisconnect }: Partial<ConnectionState>) {
    // The queued close from the retired socket can arrive after the replacement opens.
    if (connection === 'close' && !shouldHandleSocketClose(lastDisconnect?.error)) {
      return;
    }

    const restartClose = Date.now() - this._lastStream515At < BaileysStartupService.STREAM_515_RECONNECT_GRACE_MS;
    const refusal = warning(lastDisconnect?.error, 'close');
    const reason = restartClose && refusal === '401' ? undefined : refusal;
    if (connection === 'close' && reason && !this.isDeleting && !this.endSession) {
      await this.stopSending(reason);
      // A temporary refusal must not dispatch logout and erase the session.
      if (reason === '429' || reason === 'rate-overlimit') return;
    }
    // Enhanced logging for connection updates
    const statusCode = (lastDisconnect?.error as Boom)?.output?.statusCode;
    this.logger.info({
      message: 'Connection update received',
      connection,
      hasQr: !!qr,
      statusCode,
      instanceName: this.instance.name,
      isDeleting: this.isDeleting,
      endSession: this.endSession,
    });

    if (!qr && !connection) return;
    let eventOrder = ++this.connectionEventOrder;

    if (qr) {
      if (this.instance.qrcode.count === this.configService.get<QrCode>('QRCODE').LIMIT) {
        const payload = {
          message: 'QR code limit reached, please login again',
          statusCode: DisconnectReason.badSession,
          count: this.instance.qrcode.count,
        };
        this.sendDataWebhook(Events.QRCODE_UPDATED, payload);

        if (this.configService.get<Chatwoot>('CHATWOOT').ENABLED && this.localChatwoot?.enabled) {
          this.chatwootService.eventWhatsapp(
            Events.QRCODE_UPDATED,
            { instanceName: this.instance.name, instanceId: this.instanceId },
            payload,
          );
        }

        const profileName = await this.getProfileName();
        if (eventOrder !== this.connectionEventOrder) return;

        this.tellConnection({
          instance: this.instance.name,
          state: 'refused',
          statusReason: DisconnectReason.connectionClosed,
          wuid: this.instance.wuid,
          profileName,
          profilePictureUrl: this.instance.profilePictureUrl,
        });

        this.endSession = true;
        await this.persistConnectionStatus('close', eventOrder);

        return this.eventEmitter.emit('no.connection', this.instance.name);
      }

      // Another phone is going to be linked: its first connection is still to come.
      this.hasOpened = false;
      let pairingStopped = false;
      const count = ++this.instance.qrcode.count;

      const color = this.configService.get<QrCode>('QRCODE').COLOR;

      const optsQrcode: QRCodeToDataURLOptions = {
        margin: 3,
        scale: 4,
        errorCorrectionLevel: 'H',
        color: { light: '#ffffff', dark: color },
      };

      if (!this.phoneNumber) {
        this.instance.qrcode.pairingCode = null;
        this.instance.qrcode.pairingCodeError = undefined;
      } else if (this.pairingCodeSocket !== this.client) {
        await delay(1000);
        if (eventOrder !== this.connectionEventOrder) return;
        const socket = this.client;
        this.pairingCodeSocket = socket;
        let pairingCodeError: string | undefined;
        // Preserve the QR event contract even if the refused socket has been retired.
        const pairingCode = await socket.requestPairingCode(this.phoneNumber).catch(async (error) => {
          const refusal = warning(error, 'whatsapp');
          if (refusal && this.client === socket) {
            eventOrder = this.connectionEventOrder + 1;
            await this.stopSending(refusal, true);
          }
          this.logger.error('Pairing code request refused');
          pairingCodeError = error?.message ?? 'refused';
          pairingStopped = !!refusal;
          return null;
        });
        if (this.client === socket) {
          this.instance.qrcode.pairingCode = pairingCode;
          this.instance.qrcode.pairingCodeError = pairingCodeError;
        }
        if (eventOrder !== this.connectionEventOrder) return;
      }

      const pairing = this.instance.qrcode;
      const client = this.client;
      const drawnFor = this.stateConnection;
      qrcode.toDataURL(qr, optsQrcode, (error, base64) => {
        // The image is drawn in the background: a logout or a new connection may have come first.
        if (this.instance.qrcode !== pairing || this.client !== client || this.endSession) return;
        // Nor is it of any use once its connection has closed, except to say why there is no pairing code.
        const closed = this.stateConnection !== drawnFor && this.stateConnection.state === 'close';
        if (closed && !pairingStopped) return;
        // A newer one was drawn first: this one no longer links the phone.
        if (this.announcedQr?.pairing === pairing && this.announcedQr.count > count) return;

        if (error) {
          this.logger.error('Qrcode generate failed:' + error.toString());
          return;
        }

        this.announcedQr = { pairing, count };
        this.instance.qrcode.base64 = base64;
        this.instance.qrcode.code = qr;

        const payload = {
          qrcode: {
            instance: this.instance.name,
            pairingCode: this.instance.qrcode.pairingCode,
            pairingCodeError: this.instance.qrcode.pairingCodeError,
            code: qr,
            base64,
            count,
          },
        };
        this.sendDataWebhook(Events.QRCODE_UPDATED, payload);

        if (this.configService.get<Chatwoot>('CHATWOOT').ENABLED && this.localChatwoot?.enabled) {
          this.chatwootService.eventWhatsapp(
            Events.QRCODE_UPDATED,
            { instanceName: this.instance.name, instanceId: this.instanceId },
            payload,
          );
        }
      });

      if (pairingStopped || warning(this.instance.qrcode.pairingCodeError)) return;
      if (!connection) await this.persistConnectionStatus('connecting', eventOrder);
    }

    if (connection) {
      this.hasOpened ||= connection === 'open';
      this.stateConnection = {
        state: connection,
        statusReason: (lastDisconnect?.error as Boom)?.output?.statusCode ?? 200,
      };
    }

    if (connection === 'close') {
      // Check if instance is being deleted or session is ending
      if (this.isDeleting || this.endSession) {
        this.logger.info('Instance is being deleted/ended, skipping reconnection attempt');
        return;
      }

      const statusCode = (lastDisconnect?.error as Boom)?.output?.statusCode;

      const recentStream515 = Date.now() - this._lastStream515At < BaileysStartupService.STREAM_515_RECONNECT_GRACE_MS;

      // Without a linked phone the instance waits for somebody to ask for a QR code: reconnecting here would loop and
      // block it. With one, a first connection that fails is tried again as any other, unless WhatsApp rejected it.
      const neverOpened = !this.instance.wuid && (this.instance.qrcode?.count ?? 0) === 0;
      const rejected = statusCode === DisconnectReason.loggedOut && !recentStream515;
      const isInitialConnection = neverOpened && (rejected || !isLinked(this.instance.authState?.state?.creds));

      if (isInitialConnection) {
        // Stored credentials rejected before any QR code: kept, they make Baileys retry them forever instead of
        // asking for a new QR code. A logout right after a 515 restart is not a rejection (see the grace window).
        if (rejected) {
          this.logger.warn(
            'Stored credentials were rejected (401) before a QR code was issued; clearing them so the next attempt can pair',
          );
          await this.clearStoredCredentials();
        }

        this.logger.info('Initial connection closed, waiting for QR code generation...');
        return;
      }

      const isLoggedIn = !!this.instance.authState?.state?.creds?.me?.id;
      const delayMs = reason
        ? false
        : reconnectDelayMs(statusCode, this.reconnectAttempts + 1, recentStream515, isLoggedIn);

      this.logger.info({
        message: 'Connection closed, evaluating reconnection',
        statusCode,
        shouldReconnect: delayMs !== false,
        delayMs,
        instanceName: this.instance.name,
      });

      const stopped = delayMs === false ? undefined : this.reconnectCircuit.allow(this.reconnectAttempts + 1);
      if (stopped && stopped !== 'retry') {
        this.logger.warn({
          message: 'Not reconnecting: automatic reconnect limit reached',
          reason: stopped,
          statusCode,
          attempts: this.reconnectAttempts,
          instanceName: this.instance.name,
        });
        this.mayHaveReconnectNote = true;
        await this.persistConnectionStatus('close', eventOrder, { disconnectionObject: RECONNECT_NOTES.stopped });
        if (eventOrder !== this.connectionEventOrder) return;
        this.tellConnection({
          instance: this.instance.name,
          ...this.stateConnection,
          reconnectStopped: stopped,
        });
      } else if (delayMs !== false) {
        this.reconnectAttempts++;
        this.scheduleReconnect(delayMs, eventOrder);
        const note = await this.attempt('Reconnection note', () => this.pendingReconnectNote());
        await this.persistConnectionStatus('close', eventOrder, note);
      } else {
        this.logger.info(`Skipping reconnection for status code ${statusCode}`);
        this.sendDataWebhook(Events.STATUS_INSTANCE, {
          instance: this.instance.name,
          status: 'closed',
          disconnectionAt: new Date(),
          disconnectionReasonCode: statusCode,
          disconnectionObject: JSON.stringify(lastDisconnect),
        });

        await this.persistConnectionStatus('close', eventOrder, {
          disconnectionAt: new Date(),
          disconnectionReasonCode: statusCode,
          disconnectionObject: JSON.stringify(lastDisconnect),
        });
        if (eventOrder !== this.connectionEventOrder) return;

        if (this.configService.get<Chatwoot>('CHATWOOT').ENABLED && this.localChatwoot?.enabled) {
          this.chatwootService.eventWhatsapp(
            Events.STATUS_INSTANCE,
            { instanceName: this.instance.name, instanceId: this.instanceId },
            { instance: this.instance.name, status: 'closed' },
          );
        }

        this.stopHelpers();
        if (reason === '440' || reason === '403') return;
        // Only a lost session: any other closing can still be the same linked phone.
        const isLost = statusCode === DisconnectReason.loggedOut || statusCode === 406;
        if (isLost) this.discardedAuthState = this.instance.authState;
        if (isLost && this.configService.get<ProviderSession>('PROVIDER')?.ENABLED) {
          await this.removeFileSession();
          if (eventOrder !== this.connectionEventOrder) return;
        }
        this.eventEmitter.emit('logout.instance', this.instance.name, 'inner');
        this.client?.ws?.close();
        this.client.end(new Error('Close connection'));

        this.tellConnection({ instance: this.instance.name, ...this.stateConnection });
      }
    }

    if (connection === 'open') {
      this.reconnectAttempts = 0;
      this.reconnectCircuit.opened();
      this.eventEmitter.emit('open.instance', this.instance.name);
      if (!this.client?.user?.id) {
        this.logger.warn('connectionUpdate: connection open but client.user is undefined, skipping');
        return;
      }
      this.instance.wuid = this.client.user.id.replace(/:\d+/, '');
      try {
        const profilePic = await this.profilePicture(this.instance.wuid);
        this.instance.profilePictureUrl = profilePic.profilePictureUrl;
      } catch {
        this.instance.profilePictureUrl = null;
      }
      const lastDigits = this.instance.wuid.split('@')[0].slice(-4);
      const formattedName = this.instance.name;
      this.logger.info(
        `
        ┌──────────────────────────────┐
        │    CONNECTED TO WHATSAPP     │
        └──────────────────────────────┘`.replace(/^ +/gm, '  '),
      );
      this.logger.info(
        `
        wuid: …${lastDigits}
        name: ${formattedName}
      `,
      );

      await this.persistConnectionStatus('open', eventOrder, {
        ownerJid: this.instance.wuid,
        profileName: (await this.getProfileName()) as string,
        profilePicUrl: this.instance.profilePictureUrl,
      });
      if (eventOrder !== this.connectionEventOrder) return;

      if (this.configService.get<Chatwoot>('CHATWOOT').ENABLED && this.localChatwoot?.enabled) {
        this.chatwootService.eventWhatsapp(
          Events.CONNECTION_UPDATE,
          { instanceName: this.instance.name, instanceId: this.instanceId },
          { instance: this.instance.name, status: 'open' },
        );
        this.syncChatwootLostMessages();
      }

      this.tellConnection({
        instance: this.instance.name,
        wuid: this.instance.wuid,
        profileName: await this.getProfileName(),
        profilePictureUrl: this.instance.profilePictureUrl,
        ...this.stateConnection,
      });
    }

    if (connection === 'connecting') {
      this.tellConnection({ instance: this.instance.name, ...this.stateConnection });
      await this.persistConnectionStatus('connecting', eventOrder);
    }
  }

  private scheduleReconnect(
    delayMs: number,
    eventOrder: number,
    failures = 0,
    connect: () => Promise<unknown> = () => this.connectToWhatsapp(this.phoneNumber),
  ) {
    clearTimeout(this.reconnectTimer);
    this.reconnectWith = connect;
    this.reconnectTimer = setTimeout(async () => {
      this.reconnectTimer = undefined;
      if (this.isDeleting || this.endSession || eventOrder !== this.connectionEventOrder) return;
      try {
        await connect();
      } catch (error) {
        // 400: suspended, it waits for the operator. Anything else failed before asking WhatsApp: without another
        // try, a database that was down at that moment would leave the instance closed.
        if (error?.status === 400) return;
        this.logger.error('Reconnection failed, trying again');
        this.scheduleReconnect(Math.min(3000 * 2 ** failures, 60_000), eventOrder, failures + 1, connect);
      }
    }, delayMs);
  }

  private mayHaveReconnectNote = false;

  /** Only written when the row alone would make a restart leave the connection closed. */
  private async pendingReconnectNote() {
    const row = await this.prismaRepository.instance.findUnique({
      where: { id: this.instanceId },
      select: { sendStop: true, disconnectionObject: true },
    });
    if (!row?.sendStop && reconnectNote(row?.disconnectionObject) !== 'stopped') return undefined;
    this.mayHaveReconnectNote = true;
    return { disconnectionObject: RECONNECT_NOTES.pending };
  }

  /**
   * The connection when the server starts. An instance stored as closed only connects when it has a linked phone: it
   * was waiting to reconnect. A logout, or a refusal by WhatsApp, leaves no credentials or a stop that needs somebody.
   */
  public async connectAtBoot(wasConnected: boolean, turn: () => Promise<void>) {
    this.mayHaveReconnectNote = true;
    const eventOrder = this.connectionEventOrder;
    const connect = async () => {
      this.isBooting = true;
      try {
        if (!wasConnected && !(await this.canResume())) {
          this.logger.info('Closed without a linked phone, or stopped: it is not connected at boot');
          return;
        }
        await turn();
        if (eventOrder === this.connectionEventOrder) await this.connectToWhatsapp();
      } finally {
        this.isBooting = false;
      }
    };
    try {
      await connect();
    } catch (error) {
      if (error?.status === 400) throw error;
      this.logger.error('Connection at boot failed, trying again');
      if (eventOrder === this.connectionEventOrder) this.scheduleReconnect(3000, eventOrder, 1, connect);
    }
  }

  private async canResume(): Promise<boolean> {
    const row = await this.prismaRepository.instance.findUnique({
      where: { id: this.instanceId },
      select: { sendStop: true, disconnectionObject: true },
    });
    if (!row || DISCONNECT_STOPS.includes(row.sendStop)) return false;
    // With a rate warning, only when it was waiting to reconnect: the warning can also have closed the connection.
    const note = reconnectNote(row.disconnectionObject);
    if (note === 'stopped' || (row.sendStop && note !== 'pending')) return false;

    const { REDIS } = this.configService.get<CacheConf>('CACHE') ?? {};
    const inDatabase =
      !this.configService.get<ProviderSession>('PROVIDER')?.ENABLED && !(REDIS?.ENABLED && REDIS?.SAVE_INSTANCES);
    // Reading an empty session would create it.
    if (
      inDatabase &&
      !(await this.prismaRepository.session.findUnique({
        where: { sessionId: this.instanceId },
        select: { id: true },
      }))
    ) {
      return false;
    }
    return isLinked((await this.defineAuthState())?.state?.creds);
  }

  /**
   * Message lookup for Baileys: retry resends (`fromMe` keys) and, since 7.2, the `messageSecret`
   * fallback for addons (poll votes, reactions, edits) to messages from either side. A miss must be
   * `undefined`, otherwise Baileys resends whatever comes back.
   */
  private async getMessageForBaileys(key: proto.IMessageKey): Promise<proto.IMessage | undefined> {
    if (key.fromMe && key.remoteJid === 'status@broadcast' && !(await this.mayReadStatus(key))) return undefined;

    const stored = (await this.getMessage(key, true, true)) as proto.IWebMessageInfo | undefined;
    if (!stored?.message || !!stored.key?.fromMe !== !!key.fromMe) {
      return undefined;
    }
    // Baileys asks here for what it forgot when it was deleted: it is not sent again.
    if ((stored.key as any).deleted || (stored as any).status === 'DELETED') return undefined;

    // In a chat with disappearing messages it came outside the content.
    const messageSecret = (stored.message.messageContextInfo?.messageSecret ??
      (stored as any).contextInfo?.messageSecret) as unknown;
    if (typeof messageSecret !== 'string') {
      return stored.message;
    }

    return {
      ...stored.message,
      messageContextInfo: { ...stored.message.messageContextInfo, messageSecret: Buffer.from(messageSecret, 'base64') },
    };
  }

  private statusAudienceKey(id: string) {
    return `status_audience_${this.instanceId}_${id}`;
  }

  /**
   * A retry of a status names who asks for it. After a restart Baileys no longer knows who the status was for, and would
   * send it to whoever asks. Without `participant` it is not a retry, but the secret of a vote or a reaction.
   */
  private async mayReadStatus(key: proto.IMessageKey) {
    if (!key.participant) return true;
    const own = [this.client.user?.id, this.client.user?.lid];
    const audience: string[] = (await this.baileysCache.get(this.statusAudienceKey(key.id))) ?? [];
    return (await this.compareAddresses([...own, ...audience], [key.participant])) === true;
  }

  /**
   * Throws when the database fails, unlike `getMessage`. Whoever sends a message chooses its id, so two people can use
   * the same one: `key` tells which of them is meant. With `strict`, for what comes from WhatsApp, the message of
   * another chat or person is never the answer. Whoever uses the API may give only the id.
   */
  private async findStoredMessage(id: string, key?: proto.IMessageKey, strict = false): Promise<any> {
    const provider = this.configService.get<Database>('DATABASE').PROVIDER;
    const rows = (
      provider === 'mysql'
        ? await this.prismaRepository.$queryRaw`
            SELECT * FROM Message
            WHERE instanceId = ${this.instanceId}
            AND ${mysqlKeyIs('id', id)}
            LIMIT 50
          `
        : await this.prismaRepository.$queryRaw`
            SELECT * FROM ${postgresTable('Message')}
            WHERE "instanceId" = ${this.instanceId}
            AND "key"->>'id' = ${id}
            LIMIT 50
          `
    ) as any[];
    if (!key || (!strict && rows.length < 2)) return rows[0];
    const sameSide = (row: any) => !!row.key?.fromMe === !!key.fromMe;
    return (await this.pickMessage(rows, key)) ?? (strict ? undefined : (rows.find(sameSide) ?? rows[0]));
  }

  /**
   * The message of `key` among those with its id. When none is surely it, the only one that could be: a LID whose phone
   * is not known yet cannot be compared with a phone.
   */
  private async pickMessage<T extends { key?: any; participant?: any }>(rows: T[], key: WAMessageKey) {
    const possible: T[] = [];
    for (const row of rows) {
      const same = await this.isSameMessage(row, key);
      if (same) return row;
      if (same === undefined) possible.push(row);
    }
    return possible.length === 1 ? possible[0] : undefined;
  }

  /**
   * The same id is not enough: also the same side, the same chat and, where several people write, the same author.
   * `undefined` when it cannot be known.
   */
  private async isSameMessage(stored: { key?: any; participant?: any }, key: WAMessageKey) {
    const written = stored.key;
    if (!!written.fromMe !== !!key.fromMe) return false;
    const sameChat = await this.compareAddresses(
      [written.remoteJid, written.remoteJidAlt],
      [key.remoteJid, key.remoteJidAlt],
    );
    if (!sameChat || key.fromMe || !(isJidGroup(key.remoteJid) || isJidBroadcast(key.remoteJid))) return sameChat;
    return this.compareAddresses(
      [written.participant, written.participantAlt, stored.participant],
      [key.participant, key.participantAlt],
    );
  }

  private ofId(id: string) {
    return messageOfId(this.prismaRepository, this.instanceId, id);
  }

  /**
   * In a group, a deletion by an admin or a reading of ours names who does it, not who wrote the message: the only one
   * with that id in the group.
   */
  private async findInChat(id: string, key: WAMessageKey): Promise<any> {
    const own = await this.findStoredMessage(id, key, true);
    if (own || !isJidGroup(key.remoteJid)) return own;

    const where = { instanceId: this.instanceId, ...(await this.ofId(id)) };
    const rows = await this.prismaRepository.message.findMany({ where });
    const inGroup = rows.filter((row) => (row.key as WAMessageKey).remoteJid === key.remoteJid);
    return inGroup.length === 1 ? inGroup[0] : undefined;
  }

  /**
   * The row of a message that WhatsApp delivers again, or that we edit or delete. With `loose`, whoever asks may have
   * written the chat in another way: the only one that could be it is enough.
   */
  private async storedCopy(key: WAMessageKey, loose = false): Promise<Message | undefined> {
    const where = { instanceId: this.instanceId, ...(await this.ofId(key.id)) };
    const first = await this.prismaRepository.message.findFirst({ where });
    if (!first || !first.key || (await this.isSameMessage(first, key))) return first;

    const rows = await this.prismaRepository.message.findMany({ where });
    if (loose) return this.pickMessage(rows, key);
    for (const row of rows) if (await this.isSameMessage(row, key)) return row;
  }

  private async getMessage(key: proto.IMessageKey, full = false, strict = false) {
    try {
      const webMessageInfo: proto.IWebMessageInfo[] = [await this.findStoredMessage(key.id, key, strict)];

      if (full) {
        return webMessageInfo[0];
      }
      if (webMessageInfo[0].message?.pollCreationMessage) {
        const messageSecretBase64 = webMessageInfo[0].message?.messageContextInfo?.messageSecret;

        if (typeof messageSecretBase64 === 'string') {
          const messageSecret = Buffer.from(messageSecretBase64, 'base64');

          const msg = {
            messageContextInfo: { messageSecret },
            pollCreationMessage: webMessageInfo[0].message?.pollCreationMessage,
          };

          return msg;
        }
      }

      return webMessageInfo?.[0]?.message || { conversation: '' };
    } catch {
      return { conversation: '' };
    }
  }

  private async defineAuthState() {
    const db = this.configService.get<Database>('DATABASE');
    const cache = this.configService.get<CacheConf>('CACHE');

    const provider = this.configService.get<ProviderSession>('PROVIDER');

    if (provider?.ENABLED) {
      return await this.authStateProvider.authStateProvider(this.instance.id);
    }

    if (cache?.REDIS.ENABLED && cache?.REDIS.SAVE_INSTANCES) {
      this.logger.info('Redis enabled');
      return await useMultiFileAuthStateRedisDb(this.instance.id, this.cache);
    }

    if (db.SAVE_DATA.INSTANCE) {
      return await useMultiFileAuthStatePrisma(this.instance.id, this.cache);
    }
  }

  /** Read again, once the ones that changed are stored. While they are not, the ones in use are the newest. */
  private async latestAuthState() {
    await within(this.credentialsSaved, CREDENTIALS_STORED_MS);
    const { authState } = this.instance;
    if (!authState || authState !== this.unsavedAuthState || authState === this.discardedAuthState)
      return await this.defineAuthState();

    // The keys are there. Without them the messages would not be read, and WhatsApp would not send them again.
    if (this.configService.get<ProviderSession>('PROVIDER')?.ENABLED) await this.defineAuthState();
    // The one that was saving them can have given up.
    this.credentialsSaved = this.credentialsSaved.then(async () => {
      if (authState === this.unsavedAuthState) await this.saveCredentials();
    });
    return authState;
  }

  private assertNotStopped(stops: number) {
    if (this.removed || this.isLeaving || stops !== this.stops)
      throw new BadRequestException('The instance was disconnected while it was connecting');
  }

  private async createClient(number?: string, stops = this.stops): Promise<WASocket> {
    // A rate pause only affects sends: the session and its voice calls can reconnect.
    await this.assertActive(DISCONNECT_STOPS);
    this.instance.qrcode.pairingCode = null;
    this.instance.qrcode.pairingCodeError = undefined;
    // The one of the previous connection no longer links the phone.
    this.instance.qrcode.code = undefined;
    this.instance.qrcode.base64 = undefined;
    let { credentialsChanges: changes, discardedAuthState: discarded } = this;
    let authState = await this.latestAuthState();
    // Until it is closed, what the previous connection says is of its own credentials: a phone can link with it.
    if (!this.client || this.instance.authState === this.discardedAuthState) this.instance.authState = authState;

    if (number) {
      this.phoneNumber = number;
      this.logger.info(`Phone number: …${String(number).replace(/\D/g, '').slice(-4)}`);
    }

    if (this.localProxy?.enabled) {
      this.logger.verbose('Proxy enabled');
      if (this.usesProxyList()) await this.pickListedProxy();
    }
    const proxy = this.proxyInUse();
    let agent = proxy && makeProxyAgent(proxy);

    // Fetch latest WhatsApp Web version automatically
    const baileysVersion = await fetchLatestWaWebVersion({}, this.cache, proxy);
    const version = baileysVersion.version;

    const error = baileysVersion?.error ?? null;
    if (error) {
      this.logger.error(`Fetch latest WaWeb version error: ${JSON.stringify({ error })}`);
    }

    this.logger.info(`Group Ignore: ${this.localSettings.groupsIgnore}`);

    const socketConfig: Omit<UserFacingSocketConfig, 'auth'> = {
      version,
      logger: P({ level: this.logBaileys }),
      printQRInTerminal: false,
      msgRetryCounterCache: this.msgRetryCounterCache,
      generateHighQualityLinkPreview: true,
      getMessage: (key) => this.getMessageForBaileys(key),
      // Removido browserOptions para usar Multi-Device nativo (não WebClient)
      markOnlineOnConnect: this.localSettings.alwaysOnline,
      retryRequestDelayMs: 350,
      maxMsgRetryCount: 4,
      fireInitQueries: true,
      connectTimeoutMs: 30_000,
      keepAliveIntervalMs: 30_000,
      qrTimeout: 45_000,
      emitOwnEvents: false,
      shouldIgnoreJid: (jid) => {
        if (this.localSettings.syncFullHistory && isJidGroup(jid)) {
          return false;
        }

        const isGroupJid = this.localSettings.groupsIgnore && isJidGroup(jid);
        const isBroadcast = !this.localSettings.readStatus && isJidBroadcast(jid);
        const isNewsletter = isJidNewsletter(jid);

        return isGroupJid || isBroadcast || isNewsletter;
      },
      syncFullHistory: this.localSettings.syncFullHistory,
      shouldSyncHistoryMessage: (msg: proto.Message.IHistorySyncNotification) => {
        return this.historySyncNotification(msg);
      },
      cachedGroupMetadata: this.getGroupMetadataCache,
      userDevicesCache: this.userDevicesCache,
      transactionOpts: { maxCommitRetries: 10, delayBetweenTriesMs: 3000 },
      patchMessageBeforeSending(message) {
        normalizeListType(message.deviceSentMessage?.message?.listMessage);
        normalizeListType(message.listMessage);
        mentionInPoll(message.deviceSentMessage?.message ?? message);

        return message;
      },
    };

    this.assertNotStopped(stops);
    this.endSession = false;
    this.isDeleting = false;

    const previous = this.client;
    await this.voip.detach();
    try {
      // Changed meanwhile. From here to the new connection nothing is awaited.
      while (changes !== this.credentialsChanges || discarded !== this.discardedAuthState) {
        ({ credentialsChanges: changes, discardedAuthState: discarded } = this);
        authState = await this.latestAuthState();
      }
      // The proxy too.
      const current = this.proxyInUse();
      if (current !== proxy) agent = current && makeProxyAgent(current);
    } catch (error) {
      // The previous connection goes on, and with its calls.
      if (previous && previous === this.client && stops === this.stops) this.voip.attach(previous);
      throw error;
    }
    this.assertNotStopped(stops);

    if (this.client) {
      try {
        this.client.ws?.close();
        this.client.end(new Error('Recreating socket connection'));
      } catch (error) {
        this.logger.warn(`Error closing previous socket before recreating client: ${error}`);
      }
    }

    this.instance.authState = authState;
    const { creds, keys } = authState.state;
    const auth = { creds, keys: makeCacheableSignalKeyStore(keys, P({ level: 'error' }) as any) };
    const client = makeWASocket({ ...socketConfig, ...socketAgents(agent), auth });
    this.client = client;
    this.guardSocket(client);
    this.connectionEventOrder++;
    this.phoneNumber = number;
    // One per instance: each connection would leave its own, trying to reconnect for ever.
    this.stopHelpers();
    // Before anything is awaited: Baileys is already connecting, and what it says without a listener is lost.
    this.eventHandler();
    this.accountLimits.listen(client);

    this.client.ws.on('CB:call', (packet) => {
      const payload = { event: 'CB:call', packet: packet };
      this.sendDataWebhook(Events.CALL, payload, true, ['websocket']);
    });

    this.client.ws.on('CB:ack,class:call', (packet) => {
      const payload = { event: 'CB:ack,class:call', packet: packet };
      this.sendDataWebhook(Events.CALL, payload, true, ['websocket']);
    });

    this.client.ws.on('CB:notification,type:w:gp2', (notification: BinaryNode) => {
      if (isAboutJoinRequests(notification)) this.announceJoinRequests(notification);
      this.keepOutTurnedAway(notification);
    });

    this.client.ws.on('CB:stream:error', (node: { attrs?: { code?: string | number }; content?: unknown }) => {
      if (String(node?.attrs?.code) === BaileysStartupService.STREAM_ERROR_CODE_RECONNECT) {
        this._lastStream515At = Date.now();
      } else if (isLogoutStreamError(node)) {
        this._lastStream515At = 0;
      }
    });

    await this.voip.restoreSettings().catch(() => this.logger.warn('VoIP settings unavailable, auto-answer disabled'));
    this.assertNotStopped(stops);
    // Another connection has replaced this one, and does the rest with its own socket.
    if (this.client !== client) return this.client;
    this.voip.attach(this.client);

    if (this.localSettings.wavoipToken && this.localSettings.wavoipToken.length > 0) {
      this.wavoip = useVoiceCallsBaileys(
        this.localSettings.wavoipToken,
        this.client,
        this.connectionStatus.state as any,
        true,
      );
    }

    return this.client;
  }

  public async connectToWhatsapp(number?: string, stops = this.stops): Promise<WASocket> {
    const waiting = this.reconnectTimer ? this.reconnectWith : undefined;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
    const eventOrder = this.connectionEventOrder;
    this.opening++;
    try {
      // All of them before connecting: the client uses the proxy, and a failed read must be tried again.
      await Promise.all([this.loadChatwoot(), this.loadSettings(), this.loadWebhook(), this.loadProxy()]);

      // Remontar o messageProcessor para garantir que está funcionando após reconexão
      this.messageProcessor.mount({
        onMessageReceive: this.messageHandle['messages.upsert'].bind(this),
      });

      return await this.createClient(number, stops);
    } catch (error) {
      if (error?.status === 400) throw error;
      this.logger.error(error);
      // It failed before asking WhatsApp, and there is no close to reconnect after, nor the attempt that was waiting.
      // With a newer event, another connection has taken over.
      const current = stops === this.stops && eventOrder === this.connectionEventOrder;
      if (current && (waiting || isLinked(this.instance.authState?.state?.creds))) {
        this.scheduleReconnect(3000, eventOrder, 1, waiting);
      }
      // A connection that is still open goes on, unless this was its restart.
      const isAlive = this.client && !this.restartPromise && this.stateConnection.state !== 'close';
      if (current && !isAlive) void this.attempt('Closed status', () => this.closedBeforeConnecting(eventOrder));
      if (error instanceof ProxyListError) throw { status: 424, error: 'Failed Dependency', message: [error.message] };
      throw new InternalServerErrorException(error?.toString());
    } finally {
      this.opening--;
    }
  }

  /** Whether the last thing that was told of the connection is that it is open or opening. Unknown after a start. */
  private toldConnected?: boolean;

  private tellConnection(data: { instance: string; state?: string; [detail: string]: unknown }) {
    this.toldConnected = data.state === 'open' || data.state === 'connecting';
    this.sendDataWebhook(Events.CONNECTION_UPDATE, data);
  }

  /** Stored as open, it would look connected for as long as its proxy, or the database, does not answer. */
  private async closedBeforeConnecting(eventOrder: number) {
    const note = await this.retryStorage(() => this.pendingReconnectNote());
    const isNew = await this.persistConnectionStatus('close', eventOrder, note);
    if (eventOrder !== this.connectionEventOrder) return;
    // Once: a connection that closed and is tried again says nothing, until an attempt cannot even start.
    if (!(this.toldConnected ?? isNew)) return;
    this.tellConnection({ instance: this.instance.name, ...this.stateConnection, state: 'close' });
  }

  public async reloadConnection(): Promise<WASocket> {
    // From before the proxy is read: a logout meanwhile must win.
    const stops = this.stops;
    try {
      await this.loadProxy();
      return await this.createClient(this.phoneNumber, stops);
    } catch (error) {
      this.logger.error(error);
      throw new InternalServerErrorException(error?.toString());
    }
  }

  public async restartConnection(): Promise<WASocket> {
    if (this.restartPromise) {
      return this.restartPromise;
    }

    this.stateConnection = { state: 'connecting', statusReason: 200 };
    // From before closing, which can take long: a logout meanwhile must win.
    const stops = this.stops;
    try {
      this.restartPromise = Promise.resolve(this.client?.end(new SocketRestartError('restart'))).then(() =>
        this.connectToWhatsapp(undefined, stops),
      );
      return await this.restartPromise;
    } catch (error) {
      this.stateConnection = { state: 'close' };
      throw error;
    } finally {
      this.restartPromise = undefined;
    }
  }

  private messageWrites = Promise.resolve();
  private historyExpiry?: NodeJS.Timeout;

  private async serializeMessages<T>(write: () => Promise<T>): Promise<T> {
    const result = this.messageWrites.then(write);
    this.messageWrites = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private async retryStorage<T>(operation: (retry: boolean) => Promise<T>, batch = false): Promise<T> {
    const deadline = Date.now() + 300_000;
    let delay = 250;
    let retry = false;
    for (;;) {
      try {
        return await operation(retry);
      } catch (error) {
        if (!(batch ? isDatabaseDown(error) : isDatabaseUnavailable(error)) || Date.now() >= deadline) throw error;
        await new Promise((resolve) => setTimeout(resolve, delay));
        retry = true;
        delay = Math.min(delay * 2, 5000);
      }
    }
  }

  /** Which of these messages are already stored. Only these: an instance can have millions. */
  private async storedIds(ids: string[]): Promise<Set<string>> {
    const stored = new Set<string>();
    const mysql = this.configService.get<Database>('DATABASE').PROVIDER === 'mysql';
    const size = mysql ? HISTORY_IDS_PER_QUERY_MYSQL : HISTORY_IDS_PER_QUERY;
    for (let start = 0; start < ids.length; start += size) {
      const some = ids.slice(start, start + size);
      if (mysql) {
        // One condition for each id would read the JSON of every message once per id where the index is missing.
        const rows = await this.prismaRepository.$queryRaw<{ id: string }[]>`
          SELECT JSON_UNQUOTE(JSON_EXTRACT(\`key\`, '$.id')) AS id FROM Message
          WHERE instanceId = ${this.instanceId}
          AND LEFT(JSON_UNQUOTE(JSON_EXTRACT(\`key\`, '$.id')), 191) IN (${Prisma.join(some.map(mysqlKeyStart))})
        `;
        for (const { id } of rows) stored.add(id);
        continue;
      }
      const rows = await this.prismaRepository.message.findMany({
        select: { key: true },
        where: {
          instanceId: this.instanceId,
          OR: some.map((id) => ({ key: { path: jsonPath('id'), equals: id } })),
        },
      });
      for (const { key } of rows) stored.add((key as { id: string })?.id);
    }
    return stored;
  }

  private async insertHistory(rows: any[], batch: boolean) {
    await this.retryStorage(async (retry) => {
      // A dropped connection can hide a successful commit.
      const existing = retry ? await this.storedIds(rows.map((row) => row.key.id)) : undefined;
      const data = existing ? rows.filter((row) => !existing.has(row.key.id)) : rows;
      if (data.length) await this.prismaRepository.message.createMany({ data, skipDuplicates: true });
    }, batch);
  }

  private async saveChatRows(rows: ChatRaw[]) {
    if (!rows.length) return;
    try {
      await this.retryStorage(() => this.prismaRepository.chat.createMany({ data: rows, skipDuplicates: true }));
      return;
    } catch (error) {
      if (isDatabaseDown(error)) {
        this.logger.error(['Chat storage unavailable', rows.length]);
        return;
      }
    }

    let failed = 0;
    for (const [index, row] of rows.entries()) {
      try {
        await this.retryStorage(() => this.prismaRepository.chat.createMany({ data: [row], skipDuplicates: true }));
      } catch (error) {
        failed++;
        if (isDatabaseUnavailable(error)) {
          failed += rows.length - index - 1;
          break;
        }
      }
    }
    if (failed) this.logger.error(['Chat rows not saved', failed]);
  }

  private async saveHistoryChats(chats: Chat[], contacts: Map<string, { jid: string }>) {
    const existing = await this.retryStorage(() =>
      this.prismaRepository.chat.findMany({
        where: { instanceId: this.instanceId },
        select: { remoteJid: true },
      }),
    );
    const known = new Set(existing.map((chat) => chat.remoteJid));
    const rows: ChatRaw[] = [];
    const events: (ChatRaw & { remoteLid: string })[] = [];
    for (const chat of chats) {
      if (!validChatId(chat?.id)) continue;
      const isLid = chat.id.endsWith('@lid');
      const mapped = isLid && contacts.get(chat.id)?.jid;
      const remoteJid = validChatId(mapped) ? mapped : chat.id;
      if (known.has(remoteJid)) continue;
      known.add(remoteJid);
      const row = {
        remoteJid,
        instanceId: this.instanceId,
        name: typeof chat.name === 'string' ? chat.name : null,
        unreadMessages: unreadCount(chat.unreadCount),
      };
      rows.push(row);
      const accountLid = chat.accountLid?.endsWith('@lid') ? chat.accountLid : null;
      const remoteLid = isLid ? chat.id : accountLid;
      events.push({ ...row, remoteLid });
    }

    if (this.configService.get<Database>('DATABASE').SAVE_DATA.HISTORIC) await this.saveChatRows(rows);
    this.historySyncChatCount += rows.length;
    this.sendDataWebhook(Events.CHATS_SET, events);
  }

  /** A positive count in `chats.update` is how many messages came now, not how many are unread. */
  private async reportedUnread({ id, unreadCount: reported }: { id?: string; unreadCount?: number }) {
    const added = unreadCount(reported);
    if (!added) return 0;
    if (!this.configService.get<Database>('DATABASE').SAVE_DATA.NEW_MESSAGE) return { increment: added };
    return Math.max(added, await this.countUnreadMessages(id));
  }

  private readonly chatHandle = {
    'chats.upsert': async (chats: Chat[]) => {
      const existingChatIds = await this.prismaRepository.chat.findMany({
        where: { instanceId: this.instanceId },
        select: { remoteJid: true },
      });

      const existingChatIdSet = new Set(existingChatIds.map((chat) => chat.remoteJid));

      const chatsToInsert: ChatRaw[] = chats
        .filter((chat) => validChatId(chat?.id) && !existingChatIdSet.has(chat.id))
        .map((chat) => ({
          remoteJid: chat.id,
          instanceId: this.instanceId,
          name: typeof chat.name === 'string' ? chat.name : null,
          unreadMessages: unreadCount(chat.unreadCount),
        }));

      this.sendDataWebhook(Events.CHATS_UPSERT, chatsToInsert);

      if (chatsToInsert.length > 0) {
        if (this.configService.get<Database>('DATABASE').SAVE_DATA.CHATS) await this.saveChatRows(chatsToInsert);
      }
    },

    'chats.update': async (
      chats: Partial<
        proto.IConversation & { lastMessageRecvTimestamp?: number } & {
          conditional: (bufferedData: BufferedEventData) => boolean;
        }
      >[],
    ) => {
      // Forward the state that changed (archived, pinned, unread count) along with the id, so webhook
      // consumers learn when a chat is archived, pinned or read from the phone.
      chats = chats.filter((chat) => validChatId(chat?.id));
      const chatsRaw = chats.map((chat) => {
        return {
          remoteJid: chat.id,
          instanceId: this.instanceId,
          ...(typeof chat.archived === 'boolean' ? { archived: chat.archived } : {}),
          // Baileys sends the pin timestamp, or null when the chat is unpinned.
          ...('pinned' in chat ? { pinned: Number(chat.pinned ?? 0) } : {}),
          ...(typeof chat.unreadCount === 'number' ? { unreadCount: chat.unreadCount } : {}),
        };
      });

      this.sendDataWebhook(Events.CHATS_UPDATE, chatsRaw);

      for (const chat of chats) {
        // An omitted or null change must not reset a previously saved value.
        const data = {
          ...(typeof chat.name === 'string' ? { name: chat.name } : {}),
          ...(typeof chat.unreadCount === 'number' ? { unreadMessages: await this.reportedUnread(chat) } : {}),
        };
        if (!Object.keys(data).length) continue;
        await this.prismaRepository.chat.updateMany({
          where: { instanceId: this.instanceId, remoteJid: chat.id },
          data,
        });
      }
    },

    'chats.delete': async (chats: string[]) => {
      chats.forEach(
        async (chat) =>
          await this.prismaRepository.chat.deleteMany({ where: { instanceId: this.instanceId, remoteJid: chat } }),
      );

      this.sendDataWebhook(Events.CHATS_DELETE, [...chats]);
    },
  };

  private async saveContactRows(rows: { remoteJid: string; instanceId: string; pushName: string }[]) {
    try {
      await this.retryStorage(() => this.prismaRepository.contact.createMany({ data: rows, skipDuplicates: true }));
      return;
    } catch (error) {
      // A single bad contact must not discard every other contact in the sync.
      if (rows.length === 1 || isDatabaseDown(error)) {
        this.logger.error(['Contact rows not saved', rows.length]);
        return;
      }
    }

    let failed = 0;
    for (const [index, row] of rows.entries()) {
      try {
        await this.retryStorage(() => this.prismaRepository.contact.createMany({ data: [row], skipDuplicates: true }));
      } catch (error) {
        failed++;
        if (isDatabaseUnavailable(error)) {
          failed += rows.length - index - 1;
          break;
        }
      }
    }
    if (failed) this.logger.error(['Contact rows not saved', failed]);
  }

  private readonly contactHandle = {
    'contacts.upsert': async (contacts: Contact[]) => {
      try {
        contacts = contacts.filter((contact) => validChatId(contact?.id));
        const contactsRaw: any = contacts.map((contact) => ({
          remoteJid: contact.id,
          pushName: contact?.name || contact?.verifiedName || contact.id.split('@')[0],
          profilePicUrl: null,
          instanceId: this.instanceId,
        }));

        if (contactsRaw.length > 0) {
          this.sendDataWebhook(Events.CONTACTS_UPSERT, contactsRaw);

          if (this.configService.get<Database>('DATABASE').SAVE_DATA.CONTACTS) {
            await this.saveContactRows(contactsRaw);
          }

          // The address book also has people without WhatsApp. A LID, a push name or a verified name needs an account.
          const withAccount = contacts.filter((contact) => contact.lid || contact.notify || contact.verifiedName);
          await saveOnWhatsappCache(
            this.instanceId,
            withAccount.map(({ id }) => ({ remoteJid: id })),
            { onlyNew: true },
          );
        }

        if (
          this.configService.get<Chatwoot>('CHATWOOT').ENABLED &&
          this.localChatwoot?.enabled &&
          this.localChatwoot.importContacts &&
          contactsRaw.length
        ) {
          this.chatwootService.addHistoryContacts(
            { instanceName: this.instance.name, instanceId: this.instance.id },
            contactsRaw,
          );
          chatwootImport.importHistoryContacts(
            { instanceName: this.instance.name, instanceId: this.instance.id },
            this.localChatwoot,
          );
        }

        const updatedContacts = await Promise.all(
          contacts.map(async (contact) => ({
            remoteJid: contact.id,
            pushName: contact?.name || contact?.verifiedName || contact.id.split('@')[0],
            profilePicUrl: (await this.profilePicture(contact.id)).profilePictureUrl,
            instanceId: this.instanceId,
          })),
        );

        if (updatedContacts.length > 0) {
          this.sendDataWebhook(Events.CONTACTS_UPDATE, updatedContacts);
          await Promise.all(
            updatedContacts.map(async (contact) => {
              if (this.configService.get<Database>('DATABASE').SAVE_DATA.CONTACTS) {
                await this.prismaRepository.contact.updateMany({
                  where: { remoteJid: contact.remoteJid, instanceId: this.instanceId },
                  data: { profilePicUrl: contact.profilePicUrl },
                });
              }

              if (this.configService.get<Chatwoot>('CHATWOOT').ENABLED && this.localChatwoot?.enabled) {
                const instance = { instanceName: this.instance.name, instanceId: this.instance.id };

                const findParticipant = await this.chatwootService
                  .forOneCall()
                  .findContact(instance, contact.remoteJid.split('@')[0]);

                if (!findParticipant) {
                  return;
                }

                this.chatwootService.forOneCall().updateContact(instance, findParticipant.id, {
                  name: contact.pushName,
                  avatar_url: contact.profilePicUrl,
                });
              }
            }),
          );
        }
      } catch {
        this.logger.error('Contact upsert failed');
      }
    },

    'contacts.update': async (contacts: Partial<Contact>[]) => {
      const contactsRaw: { remoteJid: string; pushName?: string; profilePicUrl?: string; instanceId: string }[] = [];
      for await (const contact of contacts) {
        if (!validChatId(contact?.id)) continue;
        contactsRaw.push({
          remoteJid: contact.id,
          pushName: contact?.name ?? contact?.verifiedName,
          profilePicUrl: (await this.profilePicture(contact.id)).profilePictureUrl,
          instanceId: this.instanceId,
        });
      }

      this.sendDataWebhook(Events.CONTACTS_UPDATE, contactsRaw);

      if (this.configService.get<Database>('DATABASE').SAVE_DATA.CONTACTS) {
        const updateTransactions = contactsRaw.map((contact) =>
          this.prismaRepository.contact.upsert({
            where: { remoteJid_instanceId: { remoteJid: contact.remoteJid, instanceId: contact.instanceId } },
            create: contact,
            update: contact,
          }),
        );
        await this.prismaRepository.$transaction(updateTransactions);
      }

      //const usersContacts = contactsRaw.filter((c) => c.remoteJid.includes('@s.whatsapp'));
    },
  };

  /** Again while the database does not answer. After a logout they must not come back. */
  private async saveCredentials() {
    const { authState } = this.instance;
    await this.attempt('Saving the session credentials', () =>
      this.retryStorage(async () => {
        if (this.endSession || authState === this.discardedAuthState) return;
        if (authState !== this.instance.authState) return;
        const changes = this.credentialsChanges;
        await authState.saveCreds();
        if (changes === this.credentialsChanges) this.unsavedAuthState = undefined;
      }),
    );
  }

  /** Runs a step the message does not depend on: when it fails it is logged, and the message goes on. */
  private async attempt<T>(step: string, run: () => T | Promise<T>): Promise<T | undefined> {
    try {
      return await run();
    } catch (error) {
      this.logger.error([`${step} failed`, shortErrorReason(error)]);
    }
  }

  private async countUnread(key: WAMessageKey, msg: Message) {
    // Writing in a chat, or having the message already read on another device, reads what came before.
    if (key.fromMe || msg.status === status[4]) {
      await this.updateMessagesReadedByTimestamp(key.remoteJid, msg.messageTimestamp);
    } else if (msg.status === status[3]) {
      await this.updateChatUnreadMessages(key.remoteJid);
    }
  }

  private async transcribe(messageRaw: any, audio: any) {
    const settings = await this.prismaRepository.openaiSetting.findFirst({ where: { instanceId: this.instanceId } });
    if (!settings?.openaiCredsId || !settings.speechToText) return;
    messageRaw.message.speechToText = `[audio] ${await this.openaiService.speechToText(audio, this)}`;
  }

  private async resolvePollVote(received: WAMessage, messageRaw: any) {
    const pollCreationKey = (messageRaw.message as any).pollUpdateMessage.pollCreationMessageKey;
    const pollMessage = (await this.getMessage(pollCreationKey, true)) as proto.IWebMessageInfo;
    const pollMessageSecret = (await this.getMessage(pollCreationKey)) as any;

    if (pollMessage) {
      const pollOptions =
        (pollMessage.message as any).pollCreationMessage?.options ||
        (pollMessage.message as any).pollCreationMessageV3?.options ||
        [];
      const pollVote = (messageRaw.message as any).pollUpdateMessage.vote;

      const voterJid = received.key.fromMe ? this.instance.wuid : received.key.participant || received.key.remoteJid;

      let pollEncKey = pollMessageSecret?.messageContextInfo?.messageSecret;

      let successfulVoterJid = voterJid;

      if (typeof pollEncKey === 'string') {
        pollEncKey = Buffer.from(pollEncKey, 'base64');
      } else if (pollEncKey?.type === 'Buffer' && Array.isArray(pollEncKey.data)) {
        pollEncKey = Buffer.from(pollEncKey.data);
      }

      if (Buffer.isBuffer(pollEncKey) && pollEncKey.length === 44) {
        pollEncKey = Buffer.from(pollEncKey.toString('utf8'), 'base64');
      }

      if (pollVote.encPayload && pollEncKey) {
        const creatorCandidates = [
          this.instance.wuid,
          this.client.user?.lid,
          pollMessage.key.participant,
          (pollMessage.key as any).participantAlt,
          pollMessage.key.remoteJid,
        ];

        const key = received.key as any;
        const voterCandidates = [
          this.instance.wuid,
          this.client.user?.lid,
          key.participant,
          key.participantAlt,
          key.remoteJidAlt,
          key.remoteJid,
        ];

        const uniqueCreators = [...new Set(creatorCandidates.filter(Boolean).map((id) => jidNormalizedUser(id)))];
        const uniqueVoters = [...new Set(voterCandidates.filter(Boolean).map((id) => jidNormalizedUser(id)))];

        let decryptedVote;

        for (const creator of uniqueCreators) {
          for (const voter of uniqueVoters) {
            try {
              decryptedVote = decryptPollVote(pollVote, {
                pollCreatorJid: creator,
                pollMsgId: pollMessage.key.id,
                pollEncKey,
                voterJid: voter,
              } as any);
              if (decryptedVote) {
                successfulVoterJid = voter;
                break;
              }
            } catch {
              // Continue trying
            }
          }
          if (decryptedVote) break;
        }

        if (decryptedVote) {
          Object.assign(pollVote, decryptedVote);
        }
      }

      const selectedOptions = pollVote?.selectedOptions || [];

      const selectedOptionNames = pollOptions
        .filter((option) => {
          const hash = createHash('sha256').update(option.optionName).digest();
          return selectedOptions.some((selected) => Buffer.compare(selected, hash) === 0);
        })
        .map((option) => option.optionName);

      (messageRaw.message as any).pollUpdateMessage.vote.selectedOptions = selectedOptionNames;

      const pollUpdates = pollOptions.map((option) => ({
        name: option.optionName,
        voters: selectedOptionNames.includes(option.optionName) ? [successfulVoterJid] : [],
      }));

      (messageRaw as any).pollUpdates = pollUpdates;
    }
  }

  /** Uploads the file of a stored message to S3 and adds its `mediaUrl` to `messageRaw`. */
  private async storeMedia(
    message: any,
    messageId: string,
    messageRaw: any,
    objectPath: (mediaType: string, fileName: string) => string[],
  ) {
    if (message.message?.videoMessage && !this.configService.get<S3>('S3').SAVE_VIDEO) {
      this.logger.warn('Video upload is disabled. Skipping video upload.');
      return;
    }

    // Verificação adicional para garantir que há conteúdo de mídia real
    const hasRealMedia = this.hasValidMediaContent(message);

    if (!hasRealMedia) {
      this.logger.warn('Message detected as media but contains no valid media content');
      return;
    }

    const media = await this.getBase64FromMediaMessage({ message }, true);

    if (!media) {
      this.logger.verbose('No valid media to upload (messageContextInfo only), skipping MinIO');
      return;
    }

    const { buffer, mediaType, fileName, size } = media;
    const mimetype = mimeTypes.lookup(fileName).toString();
    const fullName = mediaObjectName(`${this.instance.id}`, ...objectPath(mediaType, fileName));
    await s3Service.uploadFile(fullName, buffer, size.fileLength?.low, { 'Content-Type': mimetype });

    await this.prismaRepository.media.create({
      data: {
        messageId,
        instanceId: this.instanceId,
        type: mediaType,
        fileName: fullName,
        mimetype,
      },
    });

    const mediaUrl = await s3Service.getObjectUrl(fullName);

    (messageRaw.message as any).mediaUrl = mediaUrl;

    // Only the content: the row can have been read or deleted during the upload.
    await this.prismaRepository.message.update({ where: { id: messageId }, data: { message: messageRaw.message } });
  }

  private readonly messageHandle = {
    'messaging-history.set': async ({
      messages,
      chats,
      contacts,
      isLatest,
      progress,
      syncType,
    }: {
      chats: Chat[];
      contacts: Contact[];
      messages: WAMessage[];
      isLatest?: boolean;
      progress?: number;
      syncType?: proto.HistorySync.HistorySyncType;
    }) => {
      const status = this.historyStatus;
      status.pending++;
      const previous = this.historyQueue;
      let release: () => void;
      this.historyQueue = new Promise<void>((resolve) => {
        release = resolve;
      });
      await previous;
      const before = status.saved + status.failed + status.discarded;
      const count = messages?.length ?? 0;
      status.received += count;
      try {
        chats = chats ?? [];
        contacts = (contacts ?? []).filter((contact) => validChatId(contact?.id));
        messages = messages ?? [];
        const normalizedProgress = progress ?? -1;
        if (syncType !== proto.HistorySync.HistorySyncType.ON_DEMAND) status.progress = progress ?? null;

        if (syncType === proto.HistorySync.HistorySyncType.ON_DEMAND) {
          console.log('received on-demand history sync, message count=', messages.length);
        }
        console.log(
          `recv ${chats.length} chats, ${contacts.length} contacts, ${messages.length} msgs (is latest: ${isLatest}, progress: ${progress}%), type: ${syncType}`,
        );

        const instance: InstanceDto = { instanceName: this.instance.name };

        const contactsMap = new Map();
        const contactsMapLidJid = new Map();

        for (const contact of contacts) {
          let jid = null;

          if (typeof contact?.id !== 'string') continue;
          if (contact.id.includes('@lid')) {
            if (contact.phoneNumber) {
              jid = contact.phoneNumber;
            }
          }

          if (!jid) {
            jid = contact?.id;
          }

          if (contact.id && (contact.notify || contact.name)) {
            contactsMap.set(contact.id, { name: contact.name ?? contact.notify, jid });
          }

          contactsMapLidJid.set(contact.id, { jid });
        }

        try {
          await this.saveHistoryChats(chats, contactsMapLidJid);
        } catch (error) {
          // A failed chat lookup or conversion cannot drop the messages from this batch.
          status.errors++;
          this.logger.error(['History sync failed', shortErrorReason(error)]);
        }

        const messagesRaw: any[] = [];

        await this.serializeMessages(async () => {
          clearTimeout(this.historyExpiry);
          const messagesRepository = this.historyIds ?? new Set<string>();
          const unknown = new Set(messages.map((m) => m?.key?.id).filter((id) => id && !messagesRepository.has(id)));
          for (const id of await this.retryStorage(() => this.storedIds([...unknown]))) messagesRepository.add(id);
          this.historyIds = messagesRepository;
          try {
            const batchIds = new Set<string>();

            const skipped = {
              revoked: 0,
              ciphertext: 0,
              unsupported: 0,
              stub: 0,
              empty: 0,
              missingKey: 0,
              missingTimestamp: 0,
            };
            for (const m of messages) {
              if (!m?.message) {
                const type = m?.messageStubType;
                if (type === proto.WebMessageInfo.StubType.REVOKE) skipped.revoked++;
                else if (type === proto.WebMessageInfo.StubType.CIPHERTEXT) skipped.ciphertext++;
                else if (type === proto.WebMessageInfo.StubType.FUTUREPROOF) skipped.unsupported++;
                else if (type != null) skipped.stub++;
                else skipped.empty++;
                continue;
              }
              if (!m.key?.id || !m.key.remoteJid) {
                skipped.missingKey++;
                continue;
              }
              if (!m.messageTimestamp) {
                skipped.missingTimestamp++;
                continue;
              }

              if (messagesRepository.has(m.key.id) || batchIds.has(m.key.id)) continue;
              try {
                const timestamp = Number(m.messageTimestamp);
                if (!Number.isFinite(timestamp)) {
                  skipped.missingTimestamp++;
                  continue;
                }
                m.messageTimestamp = timestamp;
                if (!m.pushName && !m.key.fromMe) {
                  const jid = m.participant || m.key.participant || m.key.remoteJid;
                  if (typeof jid === 'string') m.pushName = contactsMap.get(jid)?.name ?? jid.split('@')[0];
                }
                messagesRaw.push(this.prepareMessage(m));
                batchIds.add(m.key.id);
              } catch (error) {
                status.failed++;
                this.logger.error(['History sync: message skipped', shortErrorReason(error)]);
              }
            }

            if (Object.values(skipped).some(Boolean)) this.logger.warn(['History sync skipped records', skipped]);

            if (this.configService.get<Database>('DATABASE').SAVE_DATA.HISTORIC) {
              const failed = await this.saveHistoryMessages(historyRows(messagesRaw, chats), messagesRepository);
              status.saved += messagesRaw.length - failed;
              status.failed += failed;
              this.historySyncMessageCount += messagesRaw.length - failed;
            } else {
              this.historySyncMessageCount += messagesRaw.length;
            }
          } finally {
            this.historyExpiry = setTimeout(() => {
              this.historyIds = undefined;
            }, 30000);
            this.historyExpiry.unref();
          }
        });
        this.sendDataWebhook(Events.MESSAGES_SET, [...messagesRaw], true, undefined, {
          isLatest,
          progress,
        });

        if (
          this.configService.get<Chatwoot>('CHATWOOT').ENABLED &&
          this.localChatwoot?.enabled &&
          this.localChatwoot.importMessages &&
          messagesRaw.length > 0
        ) {
          // Chatwoot's import window must never discard local history, including contact-only batches.
          const days = this.localChatwoot.daysLimitImportMessages;
          const cutoff = new Date();
          cutoff.setDate(cutoff.getDate() - days);
          const exported = messagesRaw.filter(
            (msg) =>
              (syncType === proto.HistorySync.HistorySyncType.ON_DEMAND ||
                msg.messageTimestamp > cutoff.getTime() / 1000) &&
              !chatwootImport.isIgnorePhoneNumber(msg.key?.remoteJid),
          );
          if (exported.length) this.chatwootService.addHistoryMessages(instance, exported);
        }

        const filteredContacts = contacts.filter((c) => typeof c?.id === 'string' && (c.notify || c.name));
        this.historySyncContactCount += filteredContacts.length;

        if (normalizedProgress === 100) {
          this.sendDataWebhook(Events.MESSAGING_HISTORY_SET, {
            messageCount: this.historySyncMessageCount,
            chatCount: this.historySyncChatCount,
            contactCount: this.historySyncContactCount,
            progress: normalizedProgress,
          });

          this.historySyncMessageCount = 0;
          this.historySyncChatCount = 0;
          this.historySyncContactCount = 0;
        }

        await this.contactHandle['contacts.upsert'](
          filteredContacts.map((c) => ({ id: c.id, name: c.name ?? c.notify, notify: c.notify, lid: c.lid })),
        );

        contacts = undefined;
        messages = undefined;
        chats = undefined;
      } catch (error) {
        status.errors++;
        this.logger.error(['History sync failed', shortErrorReason(error)]);
        status.failed += count + before - status.saved - status.failed - status.discarded;
      } finally {
        status.discarded += count + before - status.saved - status.failed - status.discarded;
        status.pending--;
        status.updatedAt = new Date().toISOString();
        release();
      }
    },

    'messages.upsert': async (
      { messages, type }: { messages: WAMessage[]; type: MessageUpsertType },
      settings: any,
    ) => {
      try {
        // Messages that come already merged with an edition, by who wrote them.
        const mergedEditions = new Map<string, Pick<proto.Message.IProtocolMessage, 'editedMessage' | 'timestampMs'>>();
        for (const received of messages) {
          // One message that fails (no type, a database error) must not drop the rest of its batch.
          try {
            if (
              received?.messageStubParameters?.some?.((param) =>
                [
                  'No matching sessions found for message',
                  'Bad MAC',
                  'failed to decrypt message',
                  'SessionError',
                  'Invalid PreKey ID',
                  'No session record',
                  'No session found to decrypt message',
                  'Message absent from node',
                ].some((err) => param?.includes?.(err)),
              )
            ) {
              this.logger.warn('Message ignored with messageStubParameters');
              continue;
            }
            // Edits, deletions, sync keys and other notices of the protocol. A deletion is handled in `messages.update`.
            const notice = normalizeMessageContent(received?.message)?.protocolMessage;
            if (notice?.key?.id && received.key?.id) {
              await this.baileysCache.set(this.noticeKey(received.key), notice.key.id, 60 * 60 * 24);
            }
            if (notice?.type === proto.Message.ProtocolMessage.Type.MESSAGE_EDIT) {
              await this.applyEdition(received, notice);
            }
            // An edition can also come encrypted. It is not a message of the chat: Baileys gives its content afterwards,
            // in `messages.update`.
            const encrypted = normalizeMessageContent(received?.message)?.secretEncryptedMessage;
            if (encrypted?.targetMessageKey?.id && ENCRYPTED_EDITIONS.has(Number(encrypted.secretEncType))) {
              const editionKey = this.editionKey({ ...received.key, id: encrypted.targetMessageKey.id });
              const together = mergedEditions.get(editionKey);
              if (together) {
                mergedEditions.delete(editionKey);
                await this.applyEdition(received, {
                  key: encrypted.targetMessageKey,
                  type: proto.Message.ProtocolMessage.Type.MESSAGE_EDIT,
                  ...together,
                });
                continue;
              }
              this.encryptedEditions.set(editionKey, received);
              if (this.encryptedEditions.size > ENCRYPTED_EDITIONS_WAITING) {
                this.encryptedEditions.delete(this.encryptedEditions.keys().next().value);
              }
              continue;
            }
            // Baileys merges a message and its deletion when both come in one batch, as after being offline: the
            // message has no content and the key of the notice, and there is no `messages.update`.
            if (
              notice?.type === proto.Message.ProtocolMessage.Type.REVOKE &&
              messages.some((other) => other !== received && !other?.message && other?.key?.id === received.key.id)
            ) {
              const key = { ...received.key, id: notice.key.id };
              await this.applyMessageUpdate(key, { message: null }, settings, new Map());
            }

            if ((type !== 'notify' && type !== 'append') || notice || !received?.message) {
              continue;
            }

            // Baileys also merges a message with its edition: what comes is the edited text, inside a wrapper.
            // The secret of the message is lost there, and the next editions and the votes of a poll need it.
            const editedMessage = received.message.editedMessage?.message;
            if (editedMessage) {
              const timestampMs = Number(received.messageTimestamp) * 1000;
              mergedEditions.set(this.editionKey(received.key), { editedMessage, timestampMs });
              const kept = await this.attempt('Secret of a message', () =>
                this.client.messageSecretStore?.get(received.key),
              );
              const messageSecret = (editedMessage.messageContextInfo?.messageSecret ??
                kept?.messageSecret) as Uint8Array;
              received.message = messageSecret
                ? { ...editedMessage, messageContextInfo: { ...editedMessage.messageContextInfo, messageSecret } }
                : editedMessage;
            }

            if (Long.isLong(received.messageTimestamp)) {
              received.messageTimestamp = received.messageTimestamp?.toNumber();
            }

            if (settings?.groupsIgnore && received.key.remoteJid.includes('@g.us')) {
              continue;
            }

            const existingChat = await this.retryStorage(() =>
              this.prismaRepository.chat.findFirst({
                where: { instanceId: this.instanceId, remoteJid: received.key.remoteJid },
                select: { id: true, name: true },
              }),
            );

            if (
              existingChat &&
              received.pushName &&
              existingChat.name !== received.pushName &&
              received.pushName.trim().length > 0 &&
              !received.key.fromMe &&
              !received.key.remoteJid.includes('@g.us')
            ) {
              this.sendDataWebhook(Events.CHATS_UPSERT, [{ ...existingChat, name: received.pushName }]);
              if (this.configService.get<Database>('DATABASE').SAVE_DATA.CHATS) {
                try {
                  await this.prismaRepository.chat.update({
                    where: { id: existingChat.id },
                    data: { name: received.pushName },
                  });
                } catch {
                  this.logger.verbose('Chat insert record ignored');
                }
              }
            }

            await this.fixOwnAlternate(received.key);
            const messageRaw = this.prepareMessage(received) as any;
            // Before the integrations: Chatwoot can change the addresses of the message it gets.
            const sender = senderOf(received.key);

            // WhatsApp delivers again what it has no receipt of, such as after a reconnection. The type is part of
            // the key because a placeholder and its content share the id.
            const announcedKey = this.announcedKey(received.key, messageRaw.messageType);
            if (await this.baileysCache.get(announcedKey)) {
              this.logger.verbose('Message already announced');
              continue;
            }

            if (messageRaw.messageType === 'pollUpdateMessage') {
              await this.attempt('Poll vote', () => this.resolvePollVote(received, messageRaw));
            }

            const content = unwrapEphemeral(received?.message);
            const isMedia =
              content?.imageMessage ||
              content?.videoMessage ||
              content?.stickerMessage ||
              content?.documentMessage ||
              content?.documentWithCaptionMessage ||
              content?.ptvMessage ||
              content?.audioMessage;

            // With the human pace on, the chat is read when it is answered.
            const readOnArrival = this.localSettings.readMessages && !(await this.isPaced());
            if (readOnArrival && received.key.id !== 'status@broadcast') {
              // Not awaited: without an answer from WhatsApp it takes a minute to give up.
              void this.attempt('Read receipt', () => this.client.readMessages([received.key]));
            }

            if (this.localSettings.readStatus && received.key.id === 'status@broadcast') {
              void this.attempt('Read receipt', () => this.client.readMessages([received.key]));
            }

            if (
              this.configService.get<Chatwoot>('CHATWOOT').ENABLED &&
              this.localChatwoot?.enabled &&
              !received.key.id.includes('@broadcast')
            ) {
              const chatwootSentMessage = await this.attempt('Chatwoot', () =>
                this.chatwootService.eventWhatsapp(
                  Events.MESSAGES_UPSERT,
                  { instanceName: this.instance.name, instanceId: this.instanceId },
                  messageRaw,
                ),
              );

              if (chatwootSentMessage?.id) {
                messageRaw.chatwootMessageId = chatwootSentMessage.id;
                messageRaw.chatwootInboxId = chatwootSentMessage.inbox_id;
                messageRaw.chatwootConversationId = chatwootSentMessage.conversation_id;
              }
            }

            if (this.configService.get<Openai>('OPENAI').ENABLED && content?.audioMessage) {
              await this.beforeAnswer(
                this.attempt('Transcription', () => this.transcribe(messageRaw, { ...received, message: content })),
                TRANSCRIPTION_WAIT_MS,
              );
            }

            if (this.configService.get<Database>('DATABASE').SAVE_DATA.NEW_MESSAGE) {
              // eslint-disable-next-line @typescript-eslint/no-unused-vars
              const { pollUpdates, ...messageData } = messageRaw as any;
              const msg = await this.serializeMessages(async () => {
                const id = messageData.key.id;
                const row = await this.retryStorage(async () => {
                  const existing = await this.storedCopy(received.key);
                  if (existing) return existing;
                  return this.prismaRepository.message.create({ data: storable(messageData) });
                });
                this.historyIds?.add(id);
                return row;
              });

              await this.attempt('Unread count', () => this.countUnread(received.key, msg));

              if (isMedia && this.configService.get<S3>('S3').ENABLE) {
                await this.attempt('Media storage', () =>
                  this.storeMedia({ ...received, message: content }, msg.id, messageRaw, (mediaType, fileName) => [
                    received.key.remoteJid,
                    mediaType,
                    `${Date.now()}_${fileName}`,
                  ]),
                );
              }
            }

            if (this.localWebhook.enabled) {
              if (isMedia && this.localWebhook.webhookBase64) {
                try {
                  const file = { key: received.key, message: content };
                  const buffer = await this.downloadFile(file);
                  (messageRaw.message as any).base64 = buffer.toString('base64');
                } catch (error) {
                  this.logger.error(['Error converting media to base64', error?.message]);
                }
              }
            }

            const { messageType, key } = messageRaw;
            this.logger.verbose({ event: Events.MESSAGES_UPSERT, messageType, fromMe: key.fromMe === true });

            sendTelemetry(`received.message.${messageRaw.messageType ?? 'unknown'}`);

            if (messageRaw.key.remoteJid?.includes('@lid') && messageRaw.key.remoteJidAlt) {
              const lid = messageRaw.key.remoteJid;

              messageRaw.key.remoteJid = messageRaw.key.remoteJidAlt;
              messageRaw.key.remoteJidAlt = lid;

              messageRaw.key.addressingMode = 'pn';
            }

            this.sendDataWebhook(Events.MESSAGES_UPSERT, messageRaw);
            await this.baileysCache.set(announcedKey, true, 60 * 60 * 24);

            await chatbotController.emit({
              instance: { instanceName: this.instance.name, instanceId: this.instanceId },
              remoteJid: (messageRaw.key as any).remoteJid,
              msg: await this.withBothAddresses(messageRaw),
              pushName: messageRaw.pushName,
            });

            const contact = await this.prismaRepository.contact.findFirst({
              where: { remoteJid: received.key.remoteJid, instanceId: this.instanceId },
            });

            const contactRaw: {
              remoteJid: string;
              pushName: string;
              profilePicUrl?: string;
              instanceId: string;
            } = {
              remoteJid: received.key.remoteJid,
              pushName: await this.contactName(received, contact?.pushName),
              profilePicUrl: (await this.profilePicture(received.key.remoteJid)).profilePictureUrl,
              instanceId: this.instanceId,
            };

            if (contactRaw.remoteJid === 'status@broadcast') {
              continue;
            }

            if (contactRaw.remoteJid.includes('@s.whatsapp') || contactRaw.remoteJid.includes('@lid')) {
              await saveOnWhatsappCache(this.instanceId, sender);
            }

            if (contact) {
              this.sendDataWebhook(Events.CONTACTS_UPDATE, contactRaw);

              if (this.configService.get<Chatwoot>('CHATWOOT').ENABLED && this.localChatwoot?.enabled) {
                await this.chatwootService.eventWhatsapp(
                  Events.CONTACTS_UPDATE,
                  { instanceName: this.instance.name, instanceId: this.instanceId },
                  contactRaw,
                );
              }

              if (this.configService.get<Database>('DATABASE').SAVE_DATA.CONTACTS)
                await this.prismaRepository.contact.upsert({
                  where: {
                    remoteJid_instanceId: { remoteJid: contactRaw.remoteJid, instanceId: contactRaw.instanceId },
                  },
                  create: contactRaw,
                  update: contactRaw,
                });

              continue;
            }

            this.sendDataWebhook(Events.CONTACTS_UPSERT, contactRaw);

            if (this.configService.get<Database>('DATABASE').SAVE_DATA.CONTACTS)
              await this.prismaRepository.contact.upsert({
                where: { remoteJid_instanceId: { remoteJid: contactRaw.remoteJid, instanceId: contactRaw.instanceId } },
                update: contactRaw,
                create: contactRaw,
              });
          } catch (error) {
            this.logger.error(['Message upsert: message skipped', received?.key?.id, shortErrorReason(error)]);
          }
        }
      } catch (error) {
        this.logger.error(['Message upsert failed', shortErrorReason(error)]);
      }
    },

    'messages.update': async (args: { update: Partial<WAMessage>; key: WAMessageKey }[], settings: any) => {
      this.logger.verbose({ event: Events.MESSAGES_UPDATE, messageCount: args.length });

      // Chats where we read or lost a message, with the time of the newest one we read.
      const readChats = new Map<string, number>();
      for (const { key, update } of args) {
        await this.attempt('Message update', () => this.applyMessageUpdate(key, update, settings, readChats));
      }

      for (const [remoteJid, readUntil] of readChats) {
        await this.attempt('Unread count', () => this.announceUnread(remoteJid, readUntil));
      }
    },
  };

  /**
   * In a message of ours to a LID, the other address of the chat can be the phone of our own account: the notices would
   * name it as whoever receives the message.
   */
  private async fixOwnAlternate(key: WAMessageKey) {
    if (!key.fromMe || !key.remoteJidAlt || !isLidUser(key.remoteJid)) return;
    const ours = this.ownJids();
    if (!ours.includes(jidNormalizedUser(key.remoteJidAlt)) || ours.includes(jidNormalizedUser(key.remoteJid))) return;
    key.remoteJidAlt = (await this.phoneOfLid(key.remoteJid)) ?? undefined;
  }

  /** The name of the chat of a message. `pushName` is the one of whoever wrote it: us, or anybody in a group. */
  private async contactName({ key, pushName }: WAMessage, stored?: string): Promise<string> {
    if (isJidGroup(key.remoteJid)) {
      // Only if it is at hand: a name is not worth a query to WhatsApp.
      return (await this.groupAtHand(key.remoteJid))?.subject || stored || '';
    }
    const theirs = key.fromMe === false && (isPnUser(key.remoteJid) || isLidUser(key.remoteJid));
    return (theirs && pushName?.trim() ? pushName : stored) || '';
  }

  /** With whoever wrote it: two people can use the same id in a group, and a contact the one of a message of ours. */
  private announcedKey({ remoteJid, fromMe, participant, id }: WAMessageKey, type: string) {
    return `announced_${this.instanceId}_${remoteJid}_${fromMe === true}_${participant ?? ''}_${id}_${type}`;
  }

  /** The notice (edition, deletion) that a later receipt can refer to. Its id is chosen by whoever sent it. */
  private noticeKey({ id, fromMe }: WAMessageKey) {
    return `protocol_${this.instanceId}_${fromMe === true}_${id}`;
  }

  /**
   * WhatsApp does not check who wrote the message that a notice changes: a modified client can name one of ours.
   * Only its author can, or an admin when a group deletes it.
   */
  private async canChange(stored: any, by: WAMessageKey, deletion: boolean): Promise<boolean> {
    // Our own account, or a channel, where only its admins can write.
    if (by.fromMe || isJidNewsletter(by.remoteJid)) return true;

    const written = stored.key;
    const inGroup = isJidGroup(by.remoteJid);
    const author = [by.participant, by.participantAlt];
    const sameChat = await this.sameAddress([written.remoteJid, written.remoteJidAlt], [by.remoteJid, by.remoteJidAlt]);
    if (sameChat && !written.fromMe) {
      const writer = [written.participant, written.participantAlt, stored.participant];
      if (!inGroup || (await this.sameAddress(writer, author))) return true;
    }
    if (sameChat && inGroup && deletion) {
      const group = await this.attempt('Group admins', () => this.readGroup(by.remoteJid));
      for (const { id, lid, phoneNumber, admin, isAdmin, isSuperAdmin } of group?.participants ?? []) {
        if ((admin || isAdmin || isSuperAdmin) && (await this.sameAddress([id, lid, phoneNumber], author))) return true;
      }
    }
    this.logger.warn(['Change of a message by somebody who did not write it, ignored', written.id]);
    return false;
  }

  /** Without a message of theirs, a change that names the one of somebody else is not announced either. */
  private async mayChange(stored: any, id: string, by: WAMessageKey, deletion: boolean): Promise<boolean> {
    const named = stored ?? (id && (await this.retryStorage(() => this.findStoredMessage(id, by))));
    return !named || (await this.canChange(named, by, deletion));
  }

  /** True when both lists name the same person or chat, by phone or by LID. */
  private async sameAddress(some: string[], others: string[]): Promise<boolean> {
    return (await this.compareAddresses(some, others)) === true;
  }

  /** The same, or `undefined` when one has only a LID and the other only a phone, and nothing links them. */
  private async compareAddresses(some: string[], others: string[]): Promise<boolean | undefined> {
    const clean = (jids: string[]) => jids.filter(Boolean).map((jid) => jidNormalizedUser(jid));
    const [left, right] = [clean(some), clean(others)];
    if (left.some((jid) => right.includes(jid))) return true;

    const phones = async (jids: string[]) =>
      (await Promise.all(jids.map(async (jid) => (isLidUser(jid) ? await this.phoneOfLid(jid) : jid)))).filter(Boolean);
    const [leftPhones, rightPhones] = [await phones(left), await phones(right)];
    if (leftPhones.some((jid) => rightPhones.includes(jid))) return true;
    if (leftPhones.length && rightPhones.length) return false;
    return left.some((jid) => isLidUser(jid)) && right.some((jid) => isLidUser(jid)) ? false : undefined;
  }

  /** The message for the bots: their lists of ignored contacts have the number or the LID, and it may bring only one. */
  private async withBothAddresses<T extends { key: any }>(message: T): Promise<T> {
    const { key } = message;
    if (key.remoteJidAlt) return message;
    let other: string | null = null;
    if (isLidUser(key.remoteJid)) other = await this.phoneOfLid(key.remoteJid);
    else if (isPnUser(key.remoteJid)) other = await this.knownLidOf(key.remoteJid);
    return other ? { ...message, key: { ...key, remoteJidAlt: other } } : message;
  }

  /** Only what is stored here: WhatsApp is not asked for every message. */
  private async knownLidOf(phone: string): Promise<string | null> {
    const lid = await this.attempt('LID of a phone', () =>
      this.client.signalRepository.lidMapping.getLIDForPN(phone, { useUSync: false }),
    );
    return lid ? jidNormalizedUser(lid) : null;
  }

  private async phoneOfLid(lid: string): Promise<string | null> {
    const phone = await this.attempt('Phone of a LID', () => this.client.signalRepository.lidMapping.getPNForLID(lid));
    return phone ? jidNormalizedUser(phone) : null;
  }

  /** The session of the phone goes with it to the LID, or the next message of that person could not be read. */
  private async rememberAddresses(pairs: { lid: string; pn: string }[]) {
    const known = await Promise.all(pairs.map(({ pn }) => this.knownLidOf(pn)));
    const learned = pairs.filter(({ lid }, index) => known[index] !== lid);
    if (!learned.length) return;

    const { signalRepository } = this.client;
    await signalRepository.lidMapping.storeLIDPNMappings(learned);
    for (const { lid, pn } of learned) await signalRepository.migrateSession(pn, lid);
  }

  /** The encrypted editions whose content has not come yet, by who edits and what. Only the last ones: some never do. */
  private readonly encryptedEditions = new Map<string, WAMessage>();

  private editionKey({ id, remoteJid, participant, fromMe }: WAMessageKey) {
    const clean = (jid?: string) => (jid ? jidNormalizedUser(jid) : '');
    return `${fromMe === true}_${clean(remoteJid)}_${clean(participant)}_${id}`;
  }

  private async applyDecryptedEdition(key: WAMessageKey, update: Partial<WAMessage>) {
    const editedMessage = update.message?.editedMessage?.message;
    if (!editedMessage) return;
    const editionKey = this.editionKey(key);
    const received = this.encryptedEditions.get(editionKey);
    if (!received) return;
    this.encryptedEditions.delete(editionKey);

    const { targetMessageKey } = normalizeMessageContent(received.message).secretEncryptedMessage;
    await this.applyEdition(received, {
      key: targetMessageKey,
      type: proto.Message.ProtocolMessage.Type.MESSAGE_EDIT,
      editedMessage,
      timestampMs: Number(update.messageTimestamp ?? received.messageTimestamp) * 1000,
    });
  }

  /**
   * The new content as the message itself is stored: a text is always a `conversation`, and the secret stays, because
   * the next encrypted edition and the votes of a poll need it.
   */
  private editedContent(stored: any, edited: proto.IMessage): any {
    const text = stored.messageType === 'conversation' ? edited?.extendedTextMessage?.text : undefined;
    const content = text ? { conversation: text } : edited;
    const messageSecret = stored.message?.messageContextInfo?.messageSecret;
    if (!messageSecret) return content;
    return { ...content, messageContextInfo: { ...edited?.messageContextInfo, messageSecret } };
  }

  private async applyEdition(received: WAMessage, edition: proto.Message.IProtocolMessage) {
    const announcedKey = this.announcedKey(received.key, 'edit');
    const repeated = await this.baileysCache.get(announcedKey);

    const stored: any = await this.attempt('Edited message', () =>
      this.retryStorage(() => this.findStoredMessage(edition.key?.id, received.key, true)),
    );
    if (!(await this.mayChange(stored, edition.key?.id, received.key, false))) return;
    // It comes late, or again: the message no longer exists.
    if (stored?.status === 'DELETED') return;

    if (!repeated) {
      if (this.configService.get<Chatwoot>('CHATWOOT').ENABLED && this.localChatwoot?.enabled) {
        this.chatwootService.eventWhatsapp(
          'messages.edit',
          { instanceName: this.instance.name, instanceId: this.instance.id },
          { ...edition, messageId: stored?.id ?? null },
        );
      }

      // Not awaited: a slow webhook would hold every message behind it.
      this.sendDataWebhook(Events.MESSAGES_EDITED, edition);
      await this.baileysCache.set(announcedKey, true, 60 * 60 * 24);
    }

    if (!stored?.id) return;

    // Also when repeated, because the first time it may not have been stored, but never over a later one.
    const editedAt = Number(received.messageTimestamp);
    const storedKey = `edition_${this.instanceId}_${stored.id}`;
    const last = Number((await this.baileysCache.get(storedKey)) ?? 0);
    if (last > editedAt || (repeated && last === editedAt)) return;

    // The time stays the one of the message: reading it must not read what came after, and the 15 minutes to edit it
    // count from there.
    await this.retryStorage(() =>
      this.prismaRepository.message.update({
        where: { id: stored.id },
        data: { message: storable(this.editedContent(stored, edition.editedMessage)), status: 'EDITED' },
      }),
    );
    await this.baileysCache.set(storedKey, editedAt, 60 * 60 * 24);
    // The key inside the notice is written from the side of whoever edited; this one is ours.
    await this.recordChange(stored.id, edition.key.id, received.key, 'EDITED');
  }

  private async applyMessageUpdate(
    key: WAMessageKey,
    update: Partial<WAMessage>,
    settings: any,
    readChats: Map<string, number>,
  ) {
    if (key.fromMe && update.status === 0) {
      const reason = warning(
        {
          statusCode: update.messageStubParameters?.[0],
          message: update.messageStubParameters?.[0],
        },
        'whatsapp',
      );
      if (reason) await this.pauseSending(reason);
    }
    await this.applyDecryptedEdition(key, update);

    const keyAny = key as any;
    if (keyAny.remoteJid) {
      keyAny.remoteJid = keyAny.remoteJid.split(':', 1)[0];
    }
    if (keyAny.participant) {
      keyAny.participant = keyAny.participant.split(':', 1)[0];
    }

    const normalizedRemoteJid = keyAny.remoteJid;
    const normalizedParticipant = keyAny.participant;

    if (settings?.groupsIgnore && normalizedRemoteJid?.includes('@g.us')) {
      return;
    }

    const deleted = update.message === null;
    // With who deletes it: a false one must not hide the real one.
    const change = deleted ? `deleted_${key.fromMe}_${key.participant}` : update.message ? 'edited' : update.status;
    const updateKey = `${this.instance.id}_${key.id}_${change}`;

    const cached = await this.baileysCache.get(updateKey);

    const secondsSinceEpoch = Math.floor(Date.now() / 1000);

    if (
      (update.messageTimestamp && update.messageTimestamp === cached) ||
      (!update.messageTimestamp && secondsSinceEpoch === cached)
    ) {
      this.logger.info(`Update Message duplicated ignored [avoid deadlock]: ${updateKey}`);
      return;
    }

    if (update.messageTimestamp) {
      await this.baileysCache.set(updateKey, update.messageTimestamp, 30 * 60);
    } else {
      await this.baileysCache.set(updateKey, secondsSinceEpoch, 30 * 60);
    }

    if (status[update.status] === 'READ' && key.fromMe) {
      if (this.configService.get<Chatwoot>('CHATWOOT').ENABLED && this.localChatwoot?.enabled) {
        this.chatwootService.eventWhatsapp(
          'messages.read',
          { instanceName: this.instance.name, instanceId: this.instanceId },
          { key: key },
        );
      }
    }

    if (key.remoteJid !== 'status@broadcast' && key.id !== undefined) {
      let pollUpdates: any;

      if (update.pollUpdates) {
        const pollCreation = await this.getMessage(key);

        if (pollCreation) {
          pollUpdates = getAggregateVotesInPollMessage({
            message: pollCreation as proto.IMessage,
            pollUpdates: update.pollUpdates,
          });
        }
      }

      const message: any = {
        keyId: key.id,
        remoteJid: normalizedRemoteJid,
        fromMe: key.fromMe,
        participant: normalizedParticipant,
        status: status[update.status] ?? 'SERVER_ACK',
        pollUpdates,
        instanceId: this.instanceId,
      };

      if (update.message) {
        message.message = update.message;
      }

      let findMessage: any;
      const configDatabaseData = this.configService.get<Database>('DATABASE').SAVE_DATA;
      if (configDatabaseData.HISTORIC || configDatabaseData.NEW_MESSAGE) {
        const find = (id: string) =>
          this.retryStorage(() => (deleted ? this.findInChat(id, key) : this.findStoredMessage(id, key, true)));
        let searchId = key.id;
        findMessage = await find(searchId);

        // It can be about a notice instead, whose id is chosen by its sender: a stored message goes first.
        const originalMessageId = findMessage ? undefined : await this.baileysCache.get(this.noticeKey(key));
        if (originalMessageId) {
          searchId = originalMessageId as string;
          message.keyId = searchId;
          findMessage = await find(searchId);
        }

        // Without a row, a receipt or a deletion is announced just the same, only without `messageId`: the ack of a
        // channel post can come before its row, and an old message may have none.
        if (!findMessage && update.status === undefined && !deleted) return;
        if (!findMessage && key.fromMe && update.status === proto.WebMessageInfo.Status.ERROR) {
          await this.baileysCache.set(this.failedKey(key.id), true, 10 * 60);
          // The row can have been stored meanwhile, without seeing this.
          findMessage = await find(searchId);
        }
        if ((deleted || update.message) && !(await this.mayChange(findMessage, searchId, key, deleted))) return;

        // Baileys can use the LID in the event while the row has the phone, or the other way round. From here on,
        // the one of the row.
        if (findMessage?.key?.remoteJid) key.remoteJid = findMessage.key.remoteJid;
        message.messageId = findMessage?.id;
      }

      if (deleted) {
        this.sendDataWebhook(Events.MESSAGES_DELETE, { ...key, status: 'DELETED' });

        if (findMessage) {
          await this.retryStorage(() =>
            this.prismaRepository.message.update({
              where: { id: findMessage.id },
              data: { key: { ...findMessage.key, deleted: true }, status: 'DELETED' },
            }),
          );
          await this.recordChange(findMessage.id, message.keyId, message, 'DELETED');
          readChats.set(key.remoteJid, readChats.get(key.remoteJid) ?? 0);
        }

        if (this.configService.get<Chatwoot>('CHATWOOT').ENABLED && this.localChatwoot?.enabled) {
          this.chatwootService.eventWhatsapp(
            Events.MESSAGES_DELETE,
            { instanceName: this.instance.name, instanceId: this.instanceId },
            { key: key, messageId: findMessage?.id ?? null },
          );
        }

        return;
      }

      // A receipt of a message that is already deleted.
      if (findMessage?.status === 'DELETED') return;

      const updateStatus = status[update.status] ?? 'SERVER_ACK';

      if (!key.fromMe && key.remoteJid && update.status >= proto.WebMessageInfo.Status.READ) {
        const readUntil = Number(findMessage?.messageTimestamp ?? 0);
        readChats.set(key.remoteJid, Math.max(readUntil, readChats.get(key.remoteJid) ?? 0));
      }

      if (findMessage && update.status !== undefined) {
        if (key.fromMe && updateStatus === 'ERROR') {
          await this.prismaRepository.message.update({
            where: { id: findMessage.id },
            data: { status: updateStatus },
          });

          if (this.configService.get<Chatwoot>('CHATWOOT').ENABLED && this.localChatwoot?.enabled) {
            await this.chatwootService.markMessageAsFailed(findMessage, {
              status: updateStatus,
              code: update.messageStubParameters?.[0],
              keyId: key.id ?? undefined,
              remoteJid: key.remoteJid ?? undefined,
            });
          }
        } else if (!key.fromMe && isLaterStatus(updateStatus, findMessage.status)) {
          await this.retryStorage(() =>
            this.prismaRepository.message.update({ where: { id: findMessage.id }, data: { status: updateStatus } }),
          );
        }
      }

      this.sendDataWebhook(Events.MESSAGES_UPDATE, message);

      if (this.configService.get<Database>('DATABASE').SAVE_DATA.MESSAGE_UPDATE && findMessage) {
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const { message: _msg, ...messageData } = message;
        await this.retryStorage(() => this.prismaRepository.messageUpdate.create({ data: messageData }));
      }
    }
  }

  /** `members` no longer has whoever left, and is missing when the group could not be read: then the event is enough. */
  private async describeParticipant(participant: string | GroupParticipant, members: any[] = []) {
    const own = typeof participant === 'string' ? { id: participant } : participant;
    const member = members.find(({ id }) => id === own.id);

    let phoneNumber: string | null = member?.phoneNumber ?? (own as GroupParticipant).phoneNumber ?? null;
    // The digits of a LID look like a phone, but they are not: better none than somebody else's.
    if (!phoneNumber && isLidUser(own.id)) phoneNumber = await this.phoneOfLid(own.id);

    return {
      jid: own.id,
      phoneNumber: phoneNumber ?? (isLidUser(own.id) ? null : own.id.split('@')[0]),
      name: member?.name,
      imgUrl: member?.imgUrl,
    };
  }

  private readonly groupHandler = {
    'groups.upsert': (groupMetadata: GroupMetadata[]) => {
      this.sendDataWebhook(Events.GROUPS_UPSERT, groupMetadata);
    },

    'groups.update': (groupMetadataUpdate: Partial<GroupMetadata>[]) => {
      this.sendDataWebhook(Events.GROUPS_UPDATE, groupMetadataUpdate);

      groupMetadataUpdate.forEach((group) => {
        if (isJidGroup(group.id)) {
          // groupFetchAllParticipating emits the full metadata of every group here (on connect and on dirty
          // notifications). Cache it as is instead of fetching each group again, which hits rate-overlimit
          // on accounts with many groups. Partial updates (subject, settings) still refetch.
          const isFullMetadata = Array.isArray(group.participants) && group.subject !== undefined;
          this.updateGroupMetadataCache(group.id, isFullMetadata ? (group as GroupMetadata) : undefined);
        }
      });
    },

    'group-participants.update': async (participantsUpdate: {
      id: string;
      participants: (string | GroupParticipant)[];
      action: ParticipantAction;
    }) => {
      // `participants` goes out as Baileys gives it. `participantsData` adds the phone, name and picture of each one.
      const group = await this.attempt('Group participants data', () =>
        this.findParticipants({ groupJid: participantsUpdate.id }),
      );
      const participantsData = await Promise.all(
        participantsUpdate.participants.map((participant) =>
          this.describeParticipant(participant, group?.participants),
        ),
      );
      this.sendDataWebhook(Events.GROUP_PARTICIPANTS_UPDATE, { ...participantsUpdate, participantsData });

      this.syncGroupMetadataCache(participantsUpdate);
    },
  };

  /**
   * From the notification itself, which names each person with their phone, and whose id tells one that WhatsApp repeats
   * from somebody who asks again. In the queue of the events: nobody is announced as gone before asking.
   */
  private announceJoinRequests(notification: BinaryNode) {
    const { from, id } = notification.attrs;
    const announcedKey = `join_request_${this.instanceId}_${from}_${id}`;

    const announce = async () => {
      if (this.endSession) return;
      const settings = (await this.attempt('Settings', () => this.findSettings())) ?? this.localSettings;
      if (settings?.groupsIgnore || (id && (await this.baileysCache.get(announcedKey)))) return;

      const notices = await this.joinRequests.notices(notification);
      if (!notices.length) this.logger.warn('A request to join a group names nobody: it was not announced');
      for (const notice of notices) {
        this.sendDataWebhook(Events.GROUP_JOIN_REQUEST, notice);
        this.joinRules.consider(notice);
      }
      if (id) await this.baileysCache.set(announcedKey, true, 60 * 60 * 24);
    };
    this.eventProcessingQueue = this.eventProcessingQueue.then(() => this.attempt('Join requests', announce));
  }

  /**
   * In the same queue as the requests, and from the same notifications: Baileys holds its own event while it goes through
   * what came during a disconnection, and whoever was taken out would be admitted again before it. Also with the groups
   * ignored, which can be only for a while.
   */
  private keepOutTurnedAway(notification: BinaryNode) {
    const people = turnedAway(notification);
    if (!people.length) return;
    this.eventProcessingQueue = this.eventProcessingQueue.then(() =>
      this.featureDependencies.turnedAway(notification.attrs.from, people),
    );
  }

  private async hasReadAll() {
    // Asked before waiting, because what comes from here on is not in this queue yet, and after, in case that it dropped.
    const { hasReceivedPending } = this;
    await this.eventProcessingQueue;
    return hasReceivedPending && this.hasReceivedPending;
  }

  private readonly labelHandle = {
    [Events.LABELS_EDIT]: async (label: Label) => {
      if (this.labelAssociationSnapshotCollector) {
        this.labelAssociationSnapshotCollector.observedLabelState = true;
      }
      this.sendDataWebhook(Events.LABELS_EDIT, { ...label, instance: this.instance.name });

      const labelsRepository = await this.prismaRepository.label.findMany({ where: { instanceId: this.instanceId } });

      const savedLabel = labelsRepository.find((l) => l.labelId === label.id);
      if (label.deleted && savedLabel) {
        await this.prismaRepository.label.delete({
          where: { labelId_instanceId: { instanceId: this.instanceId, labelId: label.id } },
        });
        this.sendDataWebhook(Events.LABELS_EDIT, { ...label, instance: this.instance.name });
        return;
      }

      const labelName = label.name.replace(/[^\x20-\x7E]/g, '');
      if (!savedLabel || savedLabel.color !== `${label.color}` || savedLabel.name !== labelName) {
        if (this.configService.get<Database>('DATABASE').SAVE_DATA.LABELS) {
          const labelData = {
            color: `${label.color}`,
            name: labelName,
            labelId: label.id,
            predefinedId: label.predefinedId,
            instanceId: this.instanceId,
          };
          await this.prismaRepository.label.upsert({
            where: { labelId_instanceId: { instanceId: labelData.instanceId, labelId: labelData.labelId } },
            update: labelData,
            create: labelData,
          });
        }
      }
    },

    [Events.LABELS_ASSOCIATION]: async (
      data: { association: LabelAssociation; type: 'remove' | 'add' },
      database: Database,
    ) => {
      this.logger.info(
        `labels association - ${data?.association?.chatId} (${data.type}-${data?.association?.type}): ${data?.association?.labelId}`,
      );
      if (database.SAVE_DATA.CHATS) {
        const instanceId = this.instanceId;
        const chatId = data.association.chatId;
        const labelId = data.association.labelId;

        this.collectLabelAssociationSnapshot(data);

        if (data.type === 'add') {
          await this.addLabel(labelId, instanceId, chatId);
        } else if (data.type === 'remove') {
          await this.removeLabel(labelId, instanceId, chatId);
        }
      }

      this.sendDataWebhook(Events.LABELS_ASSOCIATION, {
        instance: this.instance.name,
        type: data.type,
        chatId: data.association.chatId,
        labelId: data.association.labelId,
      });
    },
  };

  // Only the transport sender and this instance's established mapping can identify a caller.
  private async confirmedCaller(from: string): Promise<string | undefined> {
    const sender = jidNormalizedUser(from);
    const mapping = this.client.signalRepository.lidMapping;
    const lid = sender.endsWith('@lid') ? sender : await mapping.getLIDForPN(sender);
    if (!lid) return;
    const pn = await mapping.getPNForLID(lid);
    if (!pn || (!sender.endsWith('@lid') && jidNormalizedUser(pn) !== sender)) return;
    return jidNormalizedUser(pn);
  }

  private async callReplyJid(call: WACallEvent): Promise<string> {
    if (!call.from.endsWith('@lid')) return call.from;
    return (await this.confirmedCaller(call.from).catch(() => undefined)) || call.from;
  }

  private async sendCallReply(call: WACallEvent, text: string) {
    try {
      const msg = await this.client.sendMessage(await this.callReplyJid(call), { text });

      this.client.ev.emit('messages.upsert', { messages: [msg], type: 'notify' });
    } catch (error) {
      this.logger.warn(`msgCall not sent for call ${call.id}: ${error?.message ?? error}`);
    }
  }

  private async rejectIncoming({ id, from }: WACallEvent) {
    try {
      await this.client.rejectCall(id, from);
      this.voip.onRejected(id);
    } catch (error) {
      this.logger.warn(`Call ${id} was not rejected: ${shortErrorReason(error)}`);
    }
  }

  private eventHandler() {
    const client = this.client;
    client.ev.process(async (events) => {
      if (events['messages.upsert']) noteIncoming(this.instanceId, events['messages.upsert'].messages);
      // Outside the queue: a close must reconnect even while an earlier message waits for the database.
      if (events['connection.update'] && client === this.client && !this.endSession) {
        this.hasReceivedPending = events['connection.update'].receivedPendingNotifications ?? this.hasReceivedPending;
        this.connectionUpdate(events['connection.update']).catch((error) => this.logger.error(error));
      }
      // Outside it too: when the server stops, many messages before them would leave the credentials unsaved.
      if (events['creds.update']) {
        this.credentialsChanges++;
        this.unsavedAuthState = this.instance.authState;
        // One after another: an older copy must not land on a newer one.
        this.credentialsSaved = this.credentialsSaved.then(() => this.saveCredentials());
      }
      this.eventProcessingQueue = this.eventProcessingQueue.then(async () => {
        try {
          if (!this.endSession) {
            const database = this.configService.get<Database>('DATABASE');
            // Without the database, the settings loaded on connect or saved since then.
            const settings: wa.LocalSettings =
              (await this.attempt('Settings', () => this.findSettings())) ?? this.localSettings;

            if (events.call) {
              const call = events.call[0];

              // While VoIP auto-answer is on it owns incoming calls: a reject here would hang up the call it answers.
              const callHandledByVoip = this.voip.autoAnswering;

              if (settings?.rejectCall && call.status == 'offer' && !callHandledByVoip) {
                void this.rejectIncoming(call);
              }

              if (settings?.msgCall?.trim().length > 0 && call.status == 'offer' && !callHandledByVoip) {
                // A failed reply must not drop the CALL webhook below or the rest of this batch.
                // Not awaited: it can wait minutes for its turn, and this queue also handles incoming messages.
                void this.sendCallReply(call, settings.msgCall);
              }

              this.sendDataWebhook(Events.CALL, call);
            }

            if (events['messaging-history.set']) {
              const payload = events['messaging-history.set'];
              await this.attempt('History', () => this.messageHandle['messaging-history.set'](payload));
            }

            if (events['messages.upsert']) {
              const payload = events['messages.upsert'];
              if (payload.type === 'notify' || payload.type === 'append') {
                const peers = payload.messages
                  .filter((m) => m.key.fromMe === false && m.message && !m.message.protocolMessage)
                  .flatMap((m) => [m.key.remoteJid, m.key.remoteJidAlt])
                  .filter((jid) => jid && /@(s\.whatsapp\.net|lid|g\.us)$/.test(jid));
                if (peers.length)
                  await this.prismaRepository.inboundPeer
                    .createMany({
                      data: peers.map((jid) => ({ instanceId: this.instanceId, jid })),
                      skipDuplicates: true,
                    })
                    .catch(() => this.logger.warn('Inbound peer registration failed'));
              }

              // this.messageProcessor.processMessage(payload, settings);
              await this.messageHandle['messages.upsert'](payload, settings);
            }

            if (events['messages.update']) {
              const payload = events['messages.update'];
              await this.attempt('Message updates', () => this.messageHandle['messages.update'](payload, settings));
            }

            if (events['message-receipt.update']) {
              const payload = events['message-receipt.update'] as MessageUserReceiptUpdate[];
              const readByUs: WAMessageKey[] = [];

              for (const event of payload) {
                // Group receipts only arrive here, with delivery in `receiptTimestamp` and read in
                // `readTimestamp`. One-to-one receipts also come through `messages.update`, already emitted.
                if (isJidGroup(event.key.remoteJid)) {
                  const delivered = typeof event.receipt.receiptTimestamp === 'number';
                  const read = typeof event.receipt.readTimestamp === 'number';
                  const reached = [...(delivered ? ['DELIVERY_ACK'] : []), ...(read || !delivered ? ['READ'] : [])];

                  for (const status of reached) {
                    this.sendDataWebhook(Events.MESSAGES_UPDATE, {
                      keyId: event.key.id,
                      remoteJid: event.key.remoteJid,
                      fromMe: event.key.fromMe,
                      participant: event.receipt.userJid,
                      status,
                      instanceId: this.instanceId,
                    });
                  }
                }

                // Only our own reading clears the chat: anybody else read a message of ours, or of the group. In a
                // one-to-one chat it also comes through `messages.update`.
                if (
                  isJidGroup(event.key.remoteJid) &&
                  typeof event.receipt.readTimestamp === 'number' &&
                  this.ownJids().includes(jidNormalizedUser(event.receipt.userJid))
                ) {
                  readByUs.push(event.key);
                }
              }

              if (readByUs.length) {
                await this.attempt('Read messages', () => this.retryStorage(() => this.noteRead(readByUs)));
              }
            }

            if (events['presence.update']) {
              const payload = events['presence.update'];

              if (!settings?.groupsIgnore || !payload.id.includes('@g.us')) {
                this.sendDataWebhook(Events.PRESENCE_UPDATE, payload);
              }
            }

            if (!settings?.groupsIgnore) {
              if (events['groups.upsert']) {
                const payload = events['groups.upsert'];
                this.groupHandler['groups.upsert'](payload);
              }

              if (events['groups.update']) {
                const payload = events['groups.update'];
                this.groupHandler['groups.update'](payload);
              }

              if (events['group-participants.update']) {
                const payload = events['group-participants.update'] as any;
                void this.attempt('Group participants', () => this.groupHandler['group-participants.update'](payload));
              }
            }

            if (events['chats.upsert']) {
              const payload = events['chats.upsert'];
              void this.attempt('New chats', () => this.chatHandle['chats.upsert'](payload));
            }

            if (events['chats.update']) {
              const payload = events['chats.update'];
              await this.attempt('Chat updates', () => this.chatHandle['chats.update'](payload));
            }

            if (events['chats.delete']) {
              const payload = events['chats.delete'];
              void this.attempt('Deleted chats', () => this.chatHandle['chats.delete'](payload));
            }

            if (events['contacts.upsert']) {
              const payload = events['contacts.upsert'];
              void this.attempt('New contacts', () => this.contactHandle['contacts.upsert'](payload));
            }

            if (events['contacts.update']) {
              const payload = events['contacts.update'];
              void this.attempt('Contact updates', () => this.contactHandle['contacts.update'](payload));
            }

            if (events[Events.LABELS_ASSOCIATION]) {
              const payload = events[Events.LABELS_ASSOCIATION];
              await this.attempt('Label association', () =>
                this.labelHandle[Events.LABELS_ASSOCIATION](payload, database),
              );
            }

            if (events[Events.LABELS_EDIT]) {
              const payload = events[Events.LABELS_EDIT];
              await this.attempt('Label', () => this.labelHandle[Events.LABELS_EDIT](payload));
            }
          }
        } catch (error) {
          this.logger.error(error);
        }
      });
    });
  }

  private historySyncNotification(msg: proto.Message.IHistorySyncNotification) {
    const instance: InstanceDto = { instanceName: this.instance.name };

    if (
      this.configService.get<Chatwoot>('CHATWOOT').ENABLED &&
      this.localChatwoot?.enabled &&
      this.localChatwoot.importMessages &&
      this.isSyncNotificationFromUsedSyncType(msg)
    ) {
      if (msg.chunkOrder === 1) {
        this.chatwootService.startImportHistoryMessages(instance);
      }

      if (msg.progress === 100) {
        setTimeout(() => {
          this.chatwootService.importHistoryMessages(instance);
        }, 10000);
      }
    }

    return true;
  }

  private isSyncNotificationFromUsedSyncType(msg: proto.Message.IHistorySyncNotification) {
    return (
      (this.localSettings.syncFullHistory && msg?.syncType === 2) ||
      (!this.localSettings.syncFullHistory && msg?.syncType === 3)
    );
  }

  public async profilePicture(number: string) {
    const jid = createJid(number);

    try {
      const profilePictureUrl = await this.client.profilePictureUrl(jid, 'image');

      return { wuid: jid, profilePictureUrl };
    } catch {
      return { wuid: jid, profilePictureUrl: null };
    }
  }

  public async getLid(number: string) {
    const jid = createJid(number);

    if (!this.client?.signalRepository) {
      return { wuid: jid, lid: null };
    }

    try {
      const lid = await this.client.signalRepository.lidMapping.getLIDForPN(jid);
      return { wuid: jid, lid: lid || null };
    } catch (error) {
      this.logger.error(['Failed to fetch a LID', error]);
      return { wuid: jid, lid: null };
    }
  }

  public async getStatus(number: string) {
    const jid = createJid(number);

    try {
      return { wuid: jid, status: (await this.client.fetchStatus(jid))[0]?.status };
    } catch {
      return { wuid: jid, status: null };
    }
  }

  public async fetchProfile(instanceName: string, number?: string) {
    const jid = number ? createJid(number) : this.client?.user?.id;

    const onWhatsapp = (await this.whatsappNumber({ numbers: [jid] }))?.shift();

    if (!onWhatsapp.exists) {
      throw new BadRequestException(onWhatsapp);
    }

    try {
      if (number) {
        const info = (await this.whatsappNumber({ numbers: [jid] }))?.shift();
        const picture = await this.profilePicture(info?.jid);
        const status = await this.getStatus(info?.jid);
        const business = await this.fetchBusinessProfile(info?.jid);

        return {
          wuid: info?.jid || jid,
          name: info?.name,
          numberExists: info?.exists,
          picture: picture?.profilePictureUrl,
          status: status?.status,
          isBusiness: business.isBusiness,
          email: business?.email,
          description: business?.description,
          website: business?.website?.shift(),
        };
      } else {
        const instanceNames = instanceName ? [instanceName] : null;
        const [info]: Instance[] = await waMonitor.instanceInfo(instanceNames);
        // Baileys gives the text together with its date.
        const status = (await this.getStatus(onWhatsapp.jid)).status as unknown as { status?: string } | null;
        const business = await this.fetchBusinessProfile(jid);

        return {
          wuid: jid,
          name: info?.profileName,
          numberExists: true,
          picture: info?.profilePicUrl,
          status: status?.status ?? null,
          isBusiness: business.isBusiness,
          email: business?.email,
          description: business?.description,
          website: business?.website?.shift(),
        };
      }
    } catch {
      return { wuid: jid, name: null, picture: null, status: null, os: null, isBusiness: false };
    }
  }

  public async acceptCall({ callId }: { callId: string }) {
    const jid = this.client?.user?.id || '@s.whatsapp.net';
    return (this.client as any).query({
      type: 'set',
      to: jid.split('@')[0],
      content: [{ tag: 'call', attrs: { action: 'accept', call_id: callId, id: callId, from: jid.split('@')[0] } }],
    });
  }

  public async offerCall({ number, isVideo, callDuration }: OfferCallDto) {
    const jid = createJid(number);
    try {
      const client: any = this.client;
      const ownId = client?.authState?.creds?.me?.id || '';
      const ownLidRaw = (client as any).user?.lid || '';
      const ownDev = ownId.split(':')[1]?.split('@')[0] || '0';
      const creatorJid = ownLidRaw ? ownLidRaw.replace('@lid', `:${ownDev}@lid`) : ownId;
      let toJid = jid;
      try {
        toJid = (await (client as any).signalRepository?.lidMapping?.getLIDForPN?.(jid)) || jid;
      } catch {
        this.logger.warn(`call lid fallback: …${jid.split('@')[0].slice(-4)}`);
      }
      const callId = randomBytes(16).toString('hex').toUpperCase();
      const callKey = randomBytes(32);
      const callMsg = Buffer.concat([Buffer.from([0x0a, 0x20]), callKey]);
      let encType = 'msg';
      let encContent: any = callMsg;
      try {
        const enc = await (client as any).signalRepository.encryptMessage({ jid, data: callMsg });
        encType = enc.type;
        encContent = Buffer.from(enc.ciphertext);
      } catch (e) {
        this.logger.warn(`call encrypt fallback: ${shortErrorReason(e)}`);
      }
      const offerContent = [
        { tag: 'audio', attrs: { enc: 'opus', rate: '8000' } },
        { tag: 'audio', attrs: { enc: 'opus', rate: '16000' } },
        { tag: 'net', attrs: { medium: '3' } },
        { tag: 'capability', attrs: { ver: '1' }, content: Buffer.from([1, 5, 247, 9, 224, 187, 19]) },
        { tag: 'enc', attrs: { v: '2', type: encType, count: '0' }, content: encContent },
        { tag: 'encopt', attrs: { keygen: '2' } },
      ];
      if (isVideo) {
        offerContent.splice(2, 0, {
          tag: 'video',
          attrs: { orientation: '0', screen_width: '0', screen_height: '0', device_orientation: '0', enc: 'h.264' },
        } as any);
      }
      const offer = { tag: 'offer', attrs: { 'call-id': callId, 'call-creator': creatorJid }, content: offerContent };
      const res = await client.query({
        tag: 'call',
        attrs: { id: randomBytes(8).toString('hex').toUpperCase(), to: toJid },
        content: [offer],
      });
      setTimeout(
        () => {
          try {
            void (this.client as any).rejectCall?.(callId, jid);
          } catch {
            // the call may already be over
          }
        },
        (callDuration || 10) * 1000,
      );
      return { callId, jid, encType, raw: JSON.stringify(res).slice(0, 500) };
    } catch (error) {
      this.logger.error(['Call not offered', shortErrorReason(error)]);
      throwWhatsAppError('Error offering the call', error);
    }
  }

  public generateMessageID() {
    return {
      id: generateMessageIDV2(this.client.user?.id),
    };
  }

  private async generateLinkPreview(text: string) {
    try {
      const linkRegex = /https?:\/\/[^\s]+/;
      const match = text.match(linkRegex);

      if (!match) return undefined;

      // Trim common trailing punctuation that may follow URLs in natural text
      let end = match[0].length;
      while ('.,);]'.includes(match[0][end - 1])) end -= 1;
      const url = match[0].slice(0, end);

      const previewData = await fetchLinkPreview(url, this.proxyAgents());

      if (!previewData || !previewData.title) return undefined;

      const image = previewData.images && previewData.images.length > 0 ? previewData.images[0] : undefined;

      return {
        externalAdReply: {
          title: previewData.title,
          body: previewData.description,
          mediaType: 2, // 2 for video/image preview, though usually 1 is for thumbnail
          thumbnailUrl: image,
          sourceUrl: url,
          mediaUrl: url,
          renderLargerThumbnail: true,
          // showAdAttribution: true // Removed to prevent "Sent via ad" label
        },
      };
    } catch (error) {
      this.logger.error(`Error generating link preview: ${error}`);
      return undefined;
    }
  }

  private async sendMessage(
    sender: string,
    message: any,
    mentions: any,
    linkPreview: any,
    quoted: any,
    messageId?: string,
    ephemeralExpiration?: number,
    contextInfo?: any,
    additionalNodes?: BinaryNode[],
    // participants?: GroupParticipant[],
  ) {
    sender = sender.toLowerCase();

    const option: any = { quoted };

    if (isJidGroup(sender)) {
      option.useCachedGroupMetadata = true;
      // if (participants)
      //   option.cachedGroupMetadata = async () => {
      //     return { participants: participants as GroupParticipant[] };
      //   };
    }

    if (ephemeralExpiration) option.ephemeralExpiration = ephemeralExpiration;

    // NOTE: NÃO DEVEMOS GERAR O messageId AQUI, SOMENTE SE VIER INFORMADO POR PARAMETRO. A GERAÇÃO ANTERIOR IMPEDE O WZAP DE IDENTIFICAR A SOURCE.
    if (messageId) option.messageId = messageId;

    if (message['viewOnceMessage'] || message['interactiveMessage'] || message['listMessage']) {
      const content = message['interactiveMessage'] ?? message['listMessage'];
      if (content && mentions?.length) content.contextInfo = { ...content.contextInfo, mentionedJid: mentions };

      const m = generateWAMessageFromContent(sender, message, {
        timestamp: new Date(),
        userJid: this.instance.wuid,
        messageId,
        quoted,
      });
      const id = await this.client.relayMessage(sender, message, {
        messageId,
        ...(additionalNodes?.length ? { additionalNodes } : {}),
      });
      m.key = { id: id, remoteJid: sender, participant: isPnUser(sender) ? sender : undefined, fromMe: true };
      for (const [key, value] of Object.entries(m)) {
        if (!value || (isArray(value) && value.length) === 0) {
          delete m[key];
        }
      }
      return m;
    }

    if (
      !message['audio'] &&
      !message['poll'] &&
      !message['sticker'] &&
      !message['conversation'] &&
      sender !== 'status@broadcast'
    ) {
      if (message['reactionMessage']) {
        return await this.client.sendMessage(
          sender,
          {
            react: { text: message['reactionMessage']['text'], key: message['reactionMessage']['key'] },
          } as unknown as AnyMessageContent,
          option as unknown as MiscMessageGenerationOptions,
        );
      }
    }

    if (contextInfo) {
      message['contextInfo'] = contextInfo;
    }

    if (message['conversation']) {
      return await this.client.sendMessage(
        sender,
        {
          text: message['conversation'],
          mentions,
          linkPreview: linkPreview,
          contextInfo: message['contextInfo'],
        } as unknown as AnyMessageContent,
        option as unknown as MiscMessageGenerationOptions,
      );
    }

    // Baileys puts them where each kind of message takes them.
    const mentioning = mentions?.length ? { ...message, mentions } : message;

    if (message['product']) {
      return await this.client.sendMessage(
        sender,
        mentioning as unknown as AnyMessageContent,
        option as unknown as MiscMessageGenerationOptions,
      );
    }
    if (!message['audio'] && !message['poll'] && !message['sticker'] && sender != 'status@broadcast') {
      return await this.client.sendMessage(
        sender,
        {
          forward: { key: { remoteJid: this.instance.wuid, fromMe: true }, message },
          mentions,
          contextInfo: message['contextInfo'],
        },
        option as unknown as MiscMessageGenerationOptions,
      );
    }

    if (sender === 'status@broadcast') {
      let jidList;
      if (message['status'].option.allContacts) {
        const contacts = await this.prismaRepository.contact.findMany({
          where: { instanceId: this.instanceId, remoteJid: { not: { endsWith: '@g.us' } } },
        });

        jidList = contacts.map((contact) => contact.remoteJid);
      } else {
        jidList = message['status'].option.statusJidList;
      }

      const batchSize = 10;

      const batches = Array.from({ length: Math.ceil(jidList.length / batchSize) }, (_, i) =>
        jidList.slice(i * batchSize, i * batchSize + batchSize),
      );

      let msgId: string | null = null;

      let firstMessage: WAMessage;

      const firstBatch = batches.shift();

      if (firstBatch) {
        firstMessage = await this.client.sendMessage(
          sender,
          message['status'].content as unknown as AnyMessageContent,
          {
            backgroundColor: message['status'].option.backgroundColor,
            font: message['status'].option.font,
            statusJidList: firstBatch,
          } as unknown as MiscMessageGenerationOptions,
        );

        msgId = firstMessage.key.id;
        // As long as a status lasts.
        await this.baileysCache.set(this.statusAudienceKey(msgId), jidList, 60 * 60 * 24);
      }

      if (batches.length === 0) return firstMessage;

      const results = await Promise.allSettled(
        batches.map(async (batch) => {
          const messageSent = await this.client.sendMessage(
            sender,
            message['status'].content as unknown as AnyMessageContent,
            {
              backgroundColor: message['status'].option.backgroundColor,
              font: message['status'].option.font,
              statusJidList: batch,
              messageId: msgId,
              [STATUS_CONTINUATION]: true,
            } as unknown as MiscMessageGenerationOptions,
          );

          return messageSent;
        }),
      );

      const failed = batches.filter((_, i) => results[i].status === 'rejected').flat();
      if (failed.length) {
        const reasons = results.flatMap((result) => (result.status === 'rejected' ? [result.reason] : []));
        this.logger.error(['Status not sent to some contacts', failed.length, shortErrorReason(reasons[0])]);
        message['status'].failedStatusJidList = failed;
      }

      return firstMessage;
    }

    return await this.client.sendMessage(
      sender,
      mentioning as unknown as AnyMessageContent,
      option as unknown as MiscMessageGenerationOptions,
    );
  }

  private async sendMessageWithTyping<T = proto.IMessage>(
    number: string,
    message: T,
    options?: Options,
    isIntegration = false,
    additionalNodes?: BinaryNode[],
  ) {
    const groupJid = createJid(number);
    // A group is read below: asking here too would count twice against the rate limit.
    const isWA = isJidGroup(groupJid)
      ? new OnWhatsAppDto(groupJid, true, number)
      : (await this.whatsappNumber({ numbers: [number] }))?.shift();

    if (!isWA.exists && !isJidGroup(isWA.jid) && !isWA.jid.includes('@broadcast')) {
      throw new BadRequestException(isWA);
    }

    const sender = isWA.jid.toLowerCase();
    const notice = typingNotice(this.typist, sender);
    let accepted: WAMessage;

    try {
      // The human pace replaces the caller's delay: adding both would wait twice.
      if (options?.delay && !(await this.isPaced())) {
        this.logger.verbose(`Typing for ${options.delay}ms`);
        await notice.show(options.presence === 'recording' ? 'recording' : 'composing');
        await delay(options.delay);
        // Not after the send: it can wait minutes for the quota, or leave through a newer connection.
        await notice.end();
      }

      const linkPreview = options?.linkPreview === false ? false : undefined;

      let previewContext: any = undefined;
      if (linkPreview !== false && (message as any)?.conversation) {
        previewContext = await this.generateLinkPreview((message as any).conversation);
      }

      let quoted: WAMessage;

      if (options?.quoted) {
        const m = options?.quoted;

        const msg = m?.message ? m : ((await this.getMessage(m.key, true)) as WAMessage);

        if (msg) {
          quoted = msg;
        }
      }

      let messageSent: WAMessage;

      let mentions: string[];
      let contextInfo: any;

      if (isJidGroup(sender)) {
        const group = await this.groupToSend(sender);

        if (resolveMentionsEveryOne(options)) {
          mentions = group.participants.map((participant) => participant.id);
        } else if (options?.mentioned?.length) {
          mentions = options.mentioned.map(createJid).filter((jid) => !isJidGroup(jid));
        }

        messageSent = await this.sendMessage(
          sender,
          message,
          mentions,
          linkPreview,
          quoted,
          options?.messageId ?? null,
          group?.ephemeralDuration,
          previewContext,
          additionalNodes,
          // group?.participants,
        );
      } else {
        contextInfo = {
          mentionedJid: [],
          groupMentions: [],
          //expiration: 7776000,
          ephemeralSettingTimestamp: {
            low: Math.floor(Date.now() / 1000) - 172800,
            high: 0,
            unsigned: false,
          },
          disappearingMode: { initiator: 0 },
          ...previewContext,
        };
        messageSent = await this.sendMessage(
          sender,
          message,
          mentions,
          linkPreview,
          quoted,
          options?.messageId ?? null,
          undefined,
          contextInfo,
          additionalNodes,
        );
      }

      if (!messageSent?.key) throw new Error('Nothing was sent');
      accepted = messageSent;
    } catch (error) {
      rethrowRefusal(error);
      // Already an answer, with its own status.
      if (error?.status && error?.error) throw error;
      // Without the query a database error repeats, with its phones.
      const reason = shortErrorReason(error);
      this.logger.error(['Message not sent', reason]);
      throw new BadRequestException(reason);
    } finally {
      await notice.end();
    }

    // Out of the block above: WhatsApp has the message, so from here nothing may end in an error.
    const messageRaw = await this.recordAcceptedMessage(accepted, isIntegration);
    this.afterEvents('Answered chat', () => this.noteAnswered(messageRaw));

    // The status is out for the other contacts: repeating it whole would show it to them twice.
    const failedStatusJidList = message['status']?.failedStatusJidList;
    return failedStatusJidList ? { ...messageRaw, failedStatusJidList } : messageRaw;
  }

  /**
   * Waits a little for work that follows something WhatsApp already accepted. The work goes on by itself after
   * that: a caller left waiting would give up and send the message again.
   */
  private beforeAnswer<T>(work: Promise<T>, maxMs = AFTER_SEND_WAIT_MS): Promise<T | undefined> {
    return Promise.race([work, delay(maxMs).then(() => undefined)]);
  }

  /** `messageRaw` must not change afterwards: during an outage it is stored minutes later. */
  private storeSentMessage(messageRaw: any): Promise<Message> {
    return this.retryStorage(async (retry) => {
      // A dropped connection can hide a successful insert.
      const stored = retry ? await this.findStoredMessage(messageRaw.key.id, messageRaw.key, true) : undefined;
      const row = stored ?? (await this.prismaRepository.message.create({ data: storable(messageRaw) }));
      // WhatsApp can refuse the message before its row exists.
      if (!(await this.baileysCache.get(this.failedKey(messageRaw.key.id)))) return row;
      return this.prismaRepository.message.update({ where: { id: row.id }, data: { status: 'ERROR' } });
    });
  }

  private failedKey(id: string) {
    return `failed_${this.instanceId}_${id}`;
  }

  private async recordAcceptedMessage(messageSent: WAMessage, isIntegration: boolean) {
    if (Long.isLong(messageSent?.messageTimestamp)) {
      messageSent.messageTimestamp = messageSent.messageTimestamp?.toNumber();
    }

    const messageRaw = this.prepareMessage(messageSent) as any;

    const isMedia =
      messageSent?.message?.imageMessage ||
      messageSent?.message?.videoMessage ||
      messageSent?.message?.stickerMessage ||
      messageSent?.message?.ptvMessage ||
      messageSent?.message?.documentMessage ||
      messageSent?.message?.documentWithCaptionMessage ||
      messageSent?.message?.ptvMessage ||
      messageSent?.message?.audioMessage;

    if (this.configService.get<Chatwoot>('CHATWOOT').ENABLED && this.localChatwoot?.enabled && !isIntegration) {
      this.chatwootService.eventWhatsapp(
        Events.SEND_MESSAGE,
        { instanceName: this.instance.name, instanceId: this.instanceId },
        messageRaw,
      );
    }

    const deadline = Date.now() + EXTRAS_WAIT_MS;
    const extra = (work: Promise<unknown>) => this.beforeAnswer(work, Math.max(0, deadline - Date.now()));

    if (this.configService.get<Openai>('OPENAI').ENABLED && messageRaw.message?.audioMessage) {
      await extra(this.attempt('Transcription', () => this.transcribe(messageRaw, messageRaw)));
    }

    if (this.configService.get<Database>('DATABASE').SAVE_DATA.NEW_MESSAGE) {
      const snapshot = { ...messageRaw, message: { ...messageRaw.message } };
      const storing = this.attempt('Sent message storage', () => this.storeSentMessage(snapshot));
      const row = await this.beforeAnswer(storing);

      if (isMedia && this.configService.get<S3>('S3').ENABLE) {
        const upload = (id: string) =>
          this.attempt('Media storage', () =>
            this.storeMedia(snapshot, id, snapshot, (mediaType, fileName) => [
              snapshot.key.remoteJid,
              `${snapshot.key.id}`,
              mediaType,
              fileName,
            ]),
          );
        if (row) await extra(upload(row.id));
        else void storing.then((late) => late && upload(late.id));
        if (snapshot.message.mediaUrl) messageRaw.message.mediaUrl = snapshot.message.mediaUrl;
      }
    }

    if (this.localWebhook.enabled && isMedia && this.localWebhook.webhookBase64) {
      const file = { key: messageRaw.key, message: messageRaw.message };
      const buffer = await extra(this.attempt('Media to base64', () => this.downloadFile(file)));
      if (buffer) messageRaw.message.base64 = (buffer as Buffer).toString('base64');
    }

    this.logger.verbose({ event: Events.SEND_MESSAGE, fromMe: messageRaw.key.fromMe === true });

    this.sendDataWebhook(Events.SEND_MESSAGE, messageRaw);

    if (this.configService.get<Chatwoot>('CHATWOOT').ENABLED && this.localChatwoot?.enabled && isIntegration) {
      const msg = await this.withBothAddresses(messageRaw);
      await this.attempt('Chatbots', () =>
        chatbotController.emit({
          instance: { instanceName: this.instance.name, instanceId: this.instanceId },
          remoteJid: messageRaw.key.remoteJid,
          msg,
          pushName: messageRaw.pushName,
          isIntegration,
        }),
      );
    }

    return messageRaw;
  }

  /** Stores and announces a message that did not go through `sendMessageWithTyping`. */
  private async recordSentMessage(message: WAMessage, { chatwoot }: { chatwoot: boolean }) {
    const messageRaw: any = this.prepareMessage(message);

    if (chatwoot && this.configService.get<Chatwoot>('CHATWOOT').ENABLED && this.localChatwoot?.enabled) {
      this.chatwootService.eventWhatsapp(
        Events.SEND_MESSAGE,
        { instanceName: this.instance.name, instanceId: this.instanceId },
        messageRaw,
      );
    }

    if (this.configService.get<Database>('DATABASE').SAVE_DATA.NEW_MESSAGE) {
      const snapshot = { ...messageRaw, message: { ...messageRaw.message } };
      await this.beforeAnswer(this.attempt('Sent message storage', () => this.storeSentMessage(snapshot)));
    }

    this.sendDataWebhook(Events.SEND_MESSAGE, messageRaw);
    return messageRaw;
  }

  // Instance Controller
  public async sendPresence(data: SendPresenceDto) {
    try {
      // The human pace decides when to type, one chat at a time.
      if (await this.isPaced()) return { presence: data.presence };

      const { number } = data;

      const isWA = (await this.whatsappNumber({ numbers: [number] }))?.shift();

      if (!isWA.exists && !isJidGroup(isWA.jid) && !isWA.jid.includes('@broadcast')) {
        throw new BadRequestException(isWA);
      }

      const sender = isWA.jid;

      // WhatsApp has no online status per chat, so the one asked for here only lasts for the delay.
      const notice = typingNotice(this.typist, sender);
      try {
        if (data.presence === 'composing' || data.presence === 'recording') await notice.show(data.presence);
        else if (data.presence === 'available') await notice.goOnline();
        else await this.typist.sendPresenceUpdate(data.presence, sender);
        await cancellableWait(data.delay);
      } finally {
        await notice.end();
      }

      return { presence: data.presence };
    } catch (error) {
      // Already an answer: it names the phone, and the log must not.
      if (error?.status && error?.error) throw error;
      this.logger.error(error);
      throw new BadRequestException(error.toString());
    }
  }

  // Presence Controller
  public async setPresence(data: SetPresenceDto) {
    try {
      await this.client.sendPresenceUpdate(data.presence);

      return { presence: data.presence };
    } catch (error) {
      this.logger.error(error);
      throw new BadRequestException(error.toString());
    }
  }

  // Send Message Controller
  public async textMessage(data: SendTextDto, isIntegration = false) {
    const text = data.text;

    if (!text || text.trim().length === 0) {
      throw new BadRequestException('Text is required');
    }

    return await this.sendMessageWithTyping(
      data.number,
      { conversation: data.text },
      {
        delay: data?.delay,
        presence: 'composing',
        quoted: data?.quoted,
        linkPreview: data?.linkPreview,
        mentionsEveryOne: resolveMentionsEveryOne(data),
        mentioned: data?.mentioned,
        messageId: data?.messageId,
      },
      isIntegration,
    );
  }

  public async productMessage(data: SendProductDto, isIntegration = false) {
    if (!data.productId || data.productId.trim().length === 0) {
      throw new BadRequestException('productId is required');
    }
    if (!data.businessOwnerJid || data.businessOwnerJid.trim().length === 0) {
      throw new BadRequestException('businessOwnerJid is required');
    }
    if (!data.productImage || data.productImage.trim().length === 0) {
      throw new BadRequestException('productImage is required');
    }

    const productImage = /^https?:\/\//i.test(data.productImage)
      ? await this.downloadMediaBuffer(data.productImage)
      : Buffer.from(data.productImage, 'base64');

    return await this.sendMessageWithTyping(
      data.number,
      {
        product: {
          productImage,
          productId: data.productId,
          title: data.title ?? '',
          description: data.description ?? '',
          currencyCode: data.currencyCode ?? 'USD',
          priceAmount1000: data.priceAmount1000 != null ? String(data.priceAmount1000) : undefined,
          retailerId: data.retailerId ?? '',
          url: data.url ?? '',
          productImageCount: data.productImageCount ?? 1,
        },
        businessOwnerJid: data.businessOwnerJid,
        caption: data.caption ?? '',
      },
      {
        delay: data?.delay,
        presence: 'composing',
        quoted: data?.quoted,
        mentionsEveryOne: resolveMentionsEveryOne(data),
        mentioned: data?.mentioned,
      },
      isIntegration,
    );
  }
  public async pollMessage(data: SendPollDto) {
    return await this.sendMessageWithTyping(
      data.number,
      { poll: { name: data.name, selectableCount: data.selectableCount, values: data.values } },
      {
        delay: data?.delay,
        presence: 'composing',
        quoted: data?.quoted,
        linkPreview: data?.linkPreview,
        mentionsEveryOne: resolveMentionsEveryOne(data),
        mentioned: data?.mentioned,
        messageId: data?.messageId,
      },
    );
  }

  private async statusFile(content: string): Promise<Buffer> {
    if (/^https?:\/\//i.test(content)) return this.downloadMediaBuffer(content);
    if (isBase64(content)) return Buffer.from(content, 'base64');
    throw new BadRequestException('The content must be a url or base64');
  }

  private async formatStatusMessage(status: StatusMessage) {
    if (!status.type) {
      throw new BadRequestException('Type is required');
    }

    if (!status.content) {
      throw new BadRequestException('Content is required');
    }

    if (status.allContacts) {
      const contacts = await this.prismaRepository.contact.findMany({ where: { instanceId: this.instanceId } });

      if (!contacts.length) {
        throw new BadRequestException('Contacts not found');
      }

      status.statusJidList = contacts.filter((contact) => contact.pushName).map((contact) => contact.remoteJid);
    } else {
      // With only the digits, WhatsApp takes it and nobody gets it.
      status.statusJidList = status.statusJidList?.map(createJid);
    }

    if (!status.statusJidList?.length && !status.allContacts) {
      throw new BadRequestException('StatusJidList is required');
    }

    if (status.type === 'text') {
      if (!status.backgroundColor) {
        throw new BadRequestException('Background color is required');
      }

      if (status.font === undefined || status.font === null) {
        throw new BadRequestException('Font is required');
      }

      return {
        content: { text: status.content },
        option: { backgroundColor: status.backgroundColor, font: status.font, statusJidList: status.statusJidList },
      };
    }
    if (status.type === 'image') {
      return {
        content: { image: await this.statusFile(status.content), caption: status.caption },
        option: { statusJidList: status.statusJidList },
      };
    }

    if (status.type === 'video') {
      return {
        content: { video: await this.statusFile(status.content), caption: status.caption },
        option: { statusJidList: status.statusJidList },
      };
    }

    if (status.type === 'audio') {
      const convert = await this.processAudioMp4(status.content);
      if (Buffer.isBuffer(convert)) {
        const result = {
          content: { audio: convert, ptt: true, mimetype: 'audio/ogg; codecs=opus' },
          option: { statusJidList: status.statusJidList },
        };

        return result;
      } else {
        throw new InternalServerErrorException(convert);
      }
    }

    throw new BadRequestException('Type not found');
  }

  public async statusMessage(data: SendStatusDto, file?: any) {
    const mediaData: SendStatusDto = { ...data };

    if (file) mediaData.content = file.buffer.toString('base64');

    const status = await this.formatStatusMessage(mediaData);

    const statusSent = await this.sendMessageWithTyping('status@broadcast', { status });

    return statusSent;
  }

  /** By its whole address: the same company has proxies that are used as any other. */
  private usesProxyList(): boolean {
    return /^https?:\/\/.*proxyscrape/i.test(this.localProxy?.host ?? '');
  }

  /** Another one of the list, for a new connection. */
  private async pickListedProxy() {
    try {
      const response = await axios.get(this.localProxy?.host, textRequest());
      const proxyUrl = pickProxyUrl(response.data);
      const address = LISTED_PROXY.exec(proxyUrl)?.[1] ?? 'not shown, it is not written as host:port';
      this.logger.info(`Proxy url: ${address}`);
      // Fails with an address that is not valid.
      makeProxyAgent(proxyUrl);
      this.listedProxy = proxyUrl;
    } catch (error) {
      this.logger.error(error);
      // Without it, WhatsApp would see the address of the server, which the proxy is there to hide.
      throw new ProxyListError();
    }
  }

  /** The settings can change to a list after the account connected. */
  private async readyListedProxy() {
    if (this.localProxy?.enabled && this.usesProxyList() && !this.listedProxy) await this.pickListedProxy();
  }

  public override async setProxy(data: ProxyDto) {
    await super.setProxy(data);
    // If the list does not answer now, it is asked again for the next file or connection.
    await this.readyListedProxy().catch(() => undefined);
  }

  /** The address of the proxy of the instance, if it has one. */
  private proxyInUse(): string | undefined {
    if (!this.localProxy?.enabled) return undefined;
    if (!this.usesProxyList()) return proxyAddress(this.localProxy as Required<wa.LocalProxy>);
    if (!this.listedProxy) throw new ProxyListError();
    return this.listedProxy;
  }

  /** The agents of the proxy of the instance, if it has one. */
  private proxyAgents(): Agents | undefined {
    const proxy = this.proxyInUse();
    if (!proxy) return undefined;

    const agent = makeProxyAgent(proxy);
    return { httpAgent: agent, httpsAgent: agent };
  }

  /** For the media servers of WhatsApp, also from the bots: the proxy of the instance, if it has one. */
  public async mediaAgent() {
    if (this.isProxyUnread) await this.loadProxy();
    await this.readyListedProxy();
    return this.proxyAgents()?.httpsAgent;
  }

  private async downloadFile(file: Parameters<typeof downloadMessageMedia>[0]): Promise<Buffer> {
    // Only a connected account can ask the phone for it again.
    const sendAgain = (message: WAMessage) => this.client.updateMediaMessage(message);
    return downloadMessageMedia(file, sendAgain, undefined, await this.mediaAgent());
  }

  /** For images and stickers: over https, through the proxy of the instance. */
  private imageAgents(): Agents {
    return { ...publicHttpAgents(), ...(this.proxyAgents() && { httpsAgent: this.proxyAgents().httpsAgent }) };
  }

  private async downloadMediaStream(url: string): Promise<{ stream: Readable }> {
    const response = await axios.get(url, { ...mediaRequest(), responseType: 'stream' });
    return { stream: response.data };
  }

  private async downloadMediaBuffer(url: string, agents?: Agents): Promise<Buffer> {
    const response = await axios.get(url, { ...mediaRequest(agents), responseType: 'arraybuffer' });
    return Buffer.from(response.data);
  }

  private async mediaType(url: string): Promise<string> {
    const response = await axios.get(url, { ...mediaRequest(this.imageAgents()), responseType: 'stream' });
    discardBody(response.data);
    return response.headers['content-type'] as string;
  }

  private async prepareMediaMessage(mediaMessage: MediaMessage) {
    try {
      const type = mediaMessage.mediatype === 'ptv' ? 'video' : mediaMessage.mediatype;

      let mediaInput: any;
      if (mediaMessage.mediatype === 'image') {
        let imageBuffer: Buffer;
        if (isURL(mediaMessage.media)) {
          imageBuffer = await this.downloadMediaBuffer(mediaMessage.media, this.imageAgents());
        } else {
          imageBuffer = Buffer.from(mediaMessage.media, 'base64');
        }

        mediaInput = await sharp(imageBuffer).jpeg().toBuffer();
        mediaMessage.fileName ||= 'image.jpg';
        mediaMessage.mimetype = 'image/jpeg';
      } else {
        // A video note is read twice: to send it and to know how long it lasts.
        const download = () =>
          mediaMessage.mediatype === 'ptv'
            ? this.downloadMediaBuffer(mediaMessage.media)
            : this.downloadMediaStream(mediaMessage.media);
        mediaInput = isURL(mediaMessage.media) ? await download() : Buffer.from(mediaMessage.media, 'base64');
      }

      const prepareMedia = await prepareWAMessageMedia(
        {
          [type]: mediaInput,
        } as any,
        { upload: this.client.waUploadToServer },
      );

      const mediaType = mediaMessage.mediatype + 'Message';

      if (mediaMessage.mediatype === 'video' && !mediaMessage.fileName) {
        mediaMessage.fileName = nameOfType(mediaMessage);
      }

      let mimetype = typeOfMedia(mediaMessage);

      if (mediaMessage.mediatype === 'document') {
        const document = await describeDocument(mediaMessage, (url) => this.mediaType(url));
        mediaMessage.fileName = document.fileName;
        mimetype = document.mimetype;
      } else if (!mimetype) {
        mimetype = Buffer.isBuffer(mediaInput)
          ? detectAudioType(mediaInput).mimetype
          : await this.mediaType(mediaMessage.media);
      }

      if (mediaMessage.mediatype === 'ptv') {
        prepareMedia[mediaType] = prepareMedia[type + 'Message'];
        mimetype = 'video/mp4';

        if (!prepareMedia[mediaType]) {
          throw new Error('Failed to prepare video message');
        }

        try {
          if (mediaInput.length === 0) {
            throw new Error('Invalid media buffer');
          }

          const duration = await getVideoDuration(mediaInput);
          if (!duration || duration <= 0) {
            throw new Error('Invalid media duration');
          }

          this.logger.verbose(`Video duration: ${duration} seconds`);
          prepareMedia[mediaType].seconds = duration;
        } catch (error) {
          this.logger.error('Error getting video duration:');
          this.logger.error(error);
          throw new Error(`Failed to get video duration: ${error.message}`);
        }
      }

      prepareMedia[mediaType].caption = mediaMessage?.caption;
      prepareMedia[mediaType].mimetype = mimetype;
      prepareMedia[mediaType].fileName = mediaMessage.fileName;

      if (mediaMessage.mediatype === 'video') {
        prepareMedia[mediaType].gifPlayback = mediaMessage.gifPlayback === true || mediaMessage.gifPlayback === 'true';

        if (mediaMessage.gifAttribution !== undefined) {
          const gifAttribution = Number(mediaMessage.gifAttribution);
          if (gifAttribution === 0 || gifAttribution === 1 || gifAttribution === 2) {
            prepareMedia[mediaType].gifAttribution = gifAttribution;
          }
        }
      }

      return generateWAMessageFromContent(
        '',
        { [mediaType]: { ...prepareMedia[mediaType] } },
        { userJid: this.instance.wuid },
      );
    } catch (error) {
      this.logger.error(error);
      throw new InternalServerErrorException(error?.toString() || error);
    }
  }

  private async convertToWebP(image: string): Promise<Buffer> {
    try {
      let imageBuffer: Buffer;

      if (isBase64(image)) {
        const base64Data = image.replace(/^data:image\/(jpeg|png|gif);base64,/, '');
        imageBuffer = Buffer.from(base64Data, 'base64');
      } else {
        const timestamp = new Date().getTime();
        const parsedURL = new URL(image);
        parsedURL.searchParams.set('timestamp', timestamp.toString());
        const url = parsedURL.toString();

        imageBuffer = await this.downloadMediaBuffer(url, this.imageAgents());
      }

      const isAnimated = this.isAnimated(image, imageBuffer);

      if (isAnimated) {
        return await sharp(imageBuffer, { animated: true }).webp({ quality: 80 }).toBuffer();
      } else {
        return await sharp(imageBuffer).webp().toBuffer();
      }
    } catch (error) {
      console.error('Erro ao converter a imagem para WebP:', error);
      throw error;
    }
  }

  private isAnimatedWebp(buffer: Buffer): boolean {
    if (buffer.length < 21) return false;

    // Only the extended format (VP8X) can animate, and it says so in its animation flag (0x02).
    return buffer.toString('ascii', 12, 16) === 'VP8X' && (buffer[20] & 0x02) !== 0;
  }

  private isAnimated(image: string, buffer: Buffer): boolean {
    const lowerCaseImage = image.toLowerCase();

    if (lowerCaseImage.includes('.gif')) return true;

    if (lowerCaseImage.includes('.webp')) return this.isAnimatedWebp(buffer);

    // Base64 input (or a URL without extension) has no name to look at: check the file signature instead.
    if (buffer.length >= 6 && buffer.toString('ascii', 0, 4) === 'GIF8') return true;
    if (
      buffer.length >= 12 &&
      buffer.toString('ascii', 0, 4) === 'RIFF' &&
      buffer.toString('ascii', 8, 12) === 'WEBP'
    ) {
      return this.isAnimatedWebp(buffer);
    }

    return false;
  }

  public async mediaSticker(data: SendStickerDto, file?: any) {
    const mediaData: SendStickerDto = { ...data };

    if (file) mediaData.sticker = file.buffer.toString('base64');

    // In a form it comes as text.
    const asItIs = ['true', true].includes(data?.notConvertSticker as any);
    const original = () =>
      isURL(mediaData.sticker)
        ? this.downloadMediaBuffer(mediaData.sticker, this.imageAgents())
        : Buffer.from(mediaData.sticker, 'base64');
    const convert = asItIs ? await original() : await this.convertToWebP(mediaData.sticker);
    const gifPlayback = mediaData.sticker.includes('.gif');
    // WhatsApp only plays a sticker when the StickerMessage says it is animated.
    const isAnimated = this.isAnimatedWebp(convert);
    const result = await this.sendMessageWithTyping(
      data.number,
      { sticker: convert, gifPlayback, ...(isAnimated ? { isAnimated: true } : {}) },
      {
        delay: data?.delay,
        presence: 'composing',
        quoted: data?.quoted,
        mentionsEveryOne: resolveMentionsEveryOne(data),
        mentioned: data?.mentioned,
        messageId: data?.messageId,
      },
    );

    return result;
  }

  public async mediaMessage(data: SendMediaDto, file?: any, isIntegration = false) {
    const generate = await this.prepareMediaMessage(withUpload(data, file));

    const mediaSent = await this.sendMessageWithTyping(
      data.number,
      { ...generate.message },
      {
        delay: data?.delay,
        presence: 'composing',
        quoted: data?.quoted,
        mentionsEveryOne: resolveMentionsEveryOne(data),
        mentioned: data?.mentioned,
        messageId: data?.messageId,
      },
      isIntegration,
    );

    return mediaSent;
  }

  public async ptvMessage(data: SendPtvDto, file?: any, isIntegration = false) {
    const mediaData: SendMediaDto = {
      number: data.number,
      media: data.video,
      mediatype: 'ptv',
      mimetype: 'video/mp4',
      delay: data?.delay,
      quoted: data?.quoted,
      mentionsEveryOne: resolveMentionsEveryOne(data),
      mentioned: data?.mentioned,
      messageId: data?.messageId,
    };

    if (file) mediaData.media = file.buffer.toString('base64');

    const generate = await this.prepareMediaMessage(mediaData);

    const mediaSent = await this.sendMessageWithTyping(
      data.number,
      { ...generate.message },
      {
        delay: data?.delay,
        presence: 'composing',
        quoted: data?.quoted,
        mentionsEveryOne: resolveMentionsEveryOne(data),
        mentioned: data?.mentioned,
        messageId: data?.messageId,
      },
      isIntegration,
    );

    return mediaSent;
  }

  public async processAudioMp4(audio: string) {
    const limits = audioLimits();
    const source = await openAudio(audio, limits.signal);

    return this.runAudioConverter(
      source,
      limits,
      [],
      ['-vn', '-ab', '128k', '-ar', '44100', '-f', 'mp4', '-movflags', 'frag_keyframe+empty_moov'],
    );
  }

  private async runAudioConverter(
    source: Readable,
    limits: AudioLimits,
    inputOptions: string[],
    outputOptions: string[],
  ) {
    try {
      return await convertAudio(source, inputOptions, outputOptions, limits);
    } catch (error) {
      this.logger.error(['Audio conversion failed', error]);
      if (error instanceof InvalidAudioError) throw new BadRequestException(error.message);
      throw new InternalServerErrorException('Failed to convert audio');
    }
  }

  public async processAudio(audio: string): Promise<Buffer> {
    const audioConverterConfig = this.configService.get<AudioConverter>('AUDIO_CONVERTER');
    if (audioConverterConfig.API_URL) {
      this.logger.verbose('Using audio converter API');
      const formData = new FormData();

      if (isURL(audio)) {
        formData.append('url', audio);
      } else {
        formData.append('base64', audio);
      }

      const { data } = await postToConverter(audioConverterConfig, formData);

      if (!data.audio) {
        throw new InternalServerErrorException('Failed to convert audio');
      }

      this.logger.verbose('Audio converted');
      return Buffer.from(data.audio, 'base64');
    } else {
      const limits = audioLimits();
      const source = await openAudio(audio, limits.signal, true);

      const isLpcm = isURL(audio) && /\.lpcm($|\?)/i.test(audio);
      if (isLpcm) this.logger.verbose('Detected LPCM input – applying raw PCM settings');

      return this.runAudioConverter(source, limits, isLpcm ? ['-f', 's16le', '-ar', '24000', '-ac', '1'] : [], [
        '-vn',
        '-acodec',
        'libopus',
        '-b:a',
        '48k',
        '-ar',
        '48000',
        '-ac',
        '1',
        '-avoid_negative_ts',
        'make_zero',
        '-compression_level',
        '10',
        '-application',
        'voip',
        '-fflags',
        '+bitexact',
        '-flags',
        '+bitexact',
        '-map_metadata',
        '-1',
        '-map_chapters',
        '-1',
        '-f',
        'ogg',
      ]);
    }
  }

  public async audioWhatsapp(data: SendAudioDto, file?: any, isIntegration = false) {
    const mediaData: SendAudioDto = { ...data };

    if (file?.buffer) {
      mediaData.audio = file.buffer.toString('base64');
    } else if (!isURL(data.audio) && !isBase64(data.audio)) {
      console.error('Invalid file or audio source');
      throw new BadRequestException('File buffer, URL, or base64 audio is required');
    }

    if (!data?.encoding && data?.encoding !== false) {
      data.encoding = true;
    }

    if (data?.encoding) {
      const convert = await this.processAudio(mediaData.audio);

      if (Buffer.isBuffer(convert)) {
        // Baileys rc13 calcula seconds/waveform nativamente (getAudioDuration/getAudioWaveform via audio-decode) quando ausentes
        const messageContent = { audio: convert, ptt: true, mimetype: 'audio/ogg; codecs=opus' };

        const result = this.sendMessageWithTyping<AnyMessageContent>(
          data.number,
          messageContent as any,
          {
            presence: 'recording',
            delay: data?.delay,
            quoted: data?.quoted,
            mentionsEveryOne: resolveMentionsEveryOne(data),
            mentioned: data?.mentioned,
          },
          isIntegration,
        );

        return result;
      } else {
        throw new InternalServerErrorException('Failed to convert audio');
      }
    }

    const audioBuffer = isURL(data.audio)
      ? await this.downloadMediaBuffer(data.audio)
      : Buffer.from(data.audio, 'base64');

    // Baileys computes seconds and waveform from the audio itself when they are missing.
    return await this.sendMessageWithTyping<AnyMessageContent>(
      data.number,
      {
        audio: audioBuffer,
        ptt: true,
        mimetype: 'audio/ogg; codecs=opus',
      },
      {
        presence: 'recording',
        delay: data?.delay,
        quoted: data?.quoted,
        mentionsEveryOne: resolveMentionsEveryOne(data),
        mentioned: data?.mentioned,
      },
      isIntegration,
    );
  }

  private generateRandomId(length = 11) {
    const characters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    let result = '';
    for (let i = 0; i < length; i++) {
      result += characters.charAt(Math.floor(Math.random() * characters.length));
    }
    return result;
  }

  private toJSONString(button: Button): string {
    const toString = (obj: any) => JSON.stringify(obj);

    const json = {
      call: () => toString({ display_text: button.displayText, phone_number: button.phoneNumber }),
      reply: () => toString({ display_text: button.displayText, id: button.id }),
      copy: () => toString({ display_text: button.displayText, copy_code: button.copyCode }),
      url: () => toString({ display_text: button.displayText, url: button.url, merchant_url: button.url }),
      pix: () =>
        toString({
          currency: button.currency,
          total_amount: { value: 0, offset: 100 },
          reference_id: this.generateRandomId(),
          type: 'physical-goods',
          order: {
            status: 'pending',
            subtotal: { value: 0, offset: 100 },
            order_type: 'ORDER',
            items: [
              { name: '', amount: { value: 0, offset: 100 }, quantity: 0, sale_amount: { value: 0, offset: 100 } },
            ],
          },
          payment_settings: [
            {
              type: 'pix_static_code',
              pix_static_code: {
                merchant_name: button.name,
                key: button.key,
                key_type: this.mapKeyType.get(button.keyType),
              },
            },
          ],
          share_payment_status: false,
        }),
    };

    return json[button.type]?.() || '';
  }

  private readonly mapType = new Map<TypeButton, string>([
    ['reply', 'quick_reply'],
    ['copy', 'cta_copy'],
    ['url', 'cta_url'],
    ['call', 'cta_call'],
    ['pix', 'payment_info'],
  ]);

  private readonly mapKeyType = new Map<KeyType, string>([
    ['phone', 'PHONE'],
    ['email', 'EMAIL'],
    ['cpf', 'CPF'],
    ['cnpj', 'CNPJ'],
    ['random', 'EVP'],
  ]);

  public async buttonMessage(data: SendButtonsDto) {
    if (!data.buttons || data.buttons.length === 0) {
      throw new BadRequestException('At least one button is required');
    }

    const hasReplyButtons = data.buttons.some((btn) => btn.type === 'reply');
    const hasPixButton = data.buttons.some((btn) => btn.type === 'pix');
    const hasCTAButtons = data.buttons.some((btn) => btn.type === 'url' || btn.type === 'call' || btn.type === 'copy');

    /* =========================
     * REGRAS DE VALIDAÇÃO
     * ========================= */

    // Reply
    if (hasReplyButtons) {
      if (data.buttons.length > 3) {
        throw new BadRequestException('Maximum of 3 reply buttons allowed');
      }
      if (hasCTAButtons || hasPixButton) {
        throw new BadRequestException('Reply buttons cannot be mixed with CTA or PIX buttons');
      }
    }

    // PIX
    if (hasPixButton) {
      if (data.buttons.length > 1) {
        throw new BadRequestException('Only one PIX button is allowed');
      }
      if (hasReplyButtons || hasCTAButtons) {
        throw new BadRequestException('PIX button cannot be mixed with other button types');
      }

      const message: proto.IMessage = {
        interactiveMessage: {
          nativeFlowMessage: {
            buttons: [
              {
                name: this.mapType.get('pix'),
                buttonParamsJson: this.toJSONString(data.buttons[0]),
              },
            ],
            messageParamsJson: JSON.stringify({
              from: 'api',
              templateId: v4(),
            }),
          },
        },
      };

      return await this.sendMessageWithTyping(
        data.number,
        message,
        {
          delay: data?.delay,
          presence: 'composing',
          quoted: data?.quoted,
          mentionsEveryOne: resolveMentionsEveryOne(data),
          mentioned: data?.mentioned,
        },
        false,
        [buildInteractiveBizNode()],
      );
    }

    // CTA (url / call / copy)
    if (hasCTAButtons) {
      if (data.buttons.length > 2) {
        throw new BadRequestException('Maximum of 2 CTA buttons allowed');
      }
      if (hasReplyButtons) {
        throw new BadRequestException('CTA buttons cannot be mixed with reply buttons');
      }
    }

    /* =========================
     * HEADER (opcional)
     * ========================= */

    const generatedMedia = data?.thumbnailUrl
      ? await this.prepareMediaMessage({ mediatype: 'image', media: withoutDataUrl(data.thumbnailUrl) })
      : null;

    /* =========================
     * BOTÕES
     * ========================= */

    const buttons = data.buttons.map((btn) => ({
      name: this.mapType.get(btn.type),
      buttonParamsJson: this.toJSONString(btn),
    }));

    /* =========================
     * MENSAGEM FINAL
     * ========================= */

    const text = titledText(data.title, data.description);

    const message: proto.IMessage = {
      interactiveMessage: {
        body: text ? { text } : undefined,
        footer: data?.footer ? { text: data.footer } : undefined,
        header: generatedMedia?.message?.imageMessage
          ? {
              hasMediaAttachment: true,
              imageMessage: generatedMedia.message.imageMessage,
            }
          : undefined,
        nativeFlowMessage: {
          buttons,
          messageParamsJson: JSON.stringify({
            from: 'api',
            templateId: v4(),
          }),
        },
      },
    };

    return await this.sendMessageWithTyping(
      data.number,
      message,
      {
        delay: data?.delay,
        presence: 'composing',
        quoted: data?.quoted,
        mentionsEveryOne: resolveMentionsEveryOne(data),
        mentioned: data?.mentioned,
      },
      false,
      [buildInteractiveBizNode()],
    );
  }

  public async locationMessage(data: SendLocationDto) {
    return await this.sendMessageWithTyping(
      data.number,
      {
        locationMessage: {
          degreesLatitude: data.latitude,
          degreesLongitude: data.longitude,
          name: data?.name,
          address: data?.address,
        },
      },
      {
        delay: data?.delay,
        presence: 'composing',
        quoted: data?.quoted,
        mentionsEveryOne: resolveMentionsEveryOne(data),
        mentioned: data?.mentioned,
      },
    );
  }

  public async listMessage(data: SendListDto) {
    // Formato LEGADO (`listMessage` com listType SINGLE_SELECT) — funciona em Web, iOS e Android.
    // O formato moderno (interactiveMessage + nativeFlowMessage com single_select) só renderiza
    // em mobile recente; no WhatsApp Web/Desktop a mensagem chega vazia.
    const message: proto.IMessage = {
      listMessage: {
        title: data.title || '',
        description: data.description || '',
        buttonText: data.buttonText || 'Ver Menu',
        footerText: data.footerText || '',
        listType: proto.Message.ListMessage.ListType.SINGLE_SELECT,
        sections: (data.sections || []).map((section) => ({
          title: section.title || '',
          rows: (section.rows || []).map((row) => ({
            title: row.title || '',
            description: row.description || '',
            rowId: row.rowId || '',
          })),
        })),
      },
    };

    return await this.sendMessageWithTyping(
      data.number,
      message,
      {
        delay: data?.delay,
        presence: 'composing',
        quoted: data?.quoted,
        mentionsEveryOne: resolveMentionsEveryOne(data),
        mentioned: data?.mentioned,
      },
      false,
      [buildListBizNode()],
    );
  }

  public async carouselMessage(data: SendCarouselDto) {
    if (!data.cards?.length) {
      throw new BadRequestException('At least one card is required');
    }
    if (data.cards.length > 10) {
      throw new BadRequestException('Maximum of 10 cards allowed');
    }

    for (const card of data.cards) {
      if (!card.buttons?.length) {
        throw new BadRequestException('Each card must have at least one button');
      }
      if (card.buttons.length > 3) {
        throw new BadRequestException('Maximum of 3 buttons per card');
      }
      if (card.buttons.some((b) => b.type === 'pix')) {
        throw new BadRequestException('PIX buttons are not supported in carousel');
      }
    }

    const buildCardButtons = (card: CarouselCard) =>
      card.buttons.map((btn) =>
        toNativeFlowButton(btn, {
          generateRandomId: this.generateRandomId.bind(this),
          mapKeyType: this.mapKeyType,
        }),
      );

    // Otimização iOS: 1 card sem imagem → nativeFlowMessage direto (sem carouselMessage wrapper)
    const isSingleNoImage = data.cards.length === 1 && !data.cards[0].imageUrl;

    let interactiveMessage: proto.Message.IInteractiveMessage;

    if (isSingleNoImage) {
      const card = data.cards[0];
      interactiveMessage = {
        body: { text: [data.body, titledText(card.title, card.body)].filter(Boolean).join('\n\n') },
        footer: card.footer ? { text: card.footer } : undefined,
        nativeFlowMessage: {
          buttons: buildCardButtons(card),
          messageParamsJson: JSON.stringify({ from: 'api', templateId: v4() }),
        },
      };
    } else {
      const cards = await Promise.all(
        data.cards.map(async (card) => {
          let header: proto.Message.InteractiveMessage.IHeader | undefined;
          if (card.imageUrl) {
            const prepared = await this.prepareMediaMessage({
              mediatype: 'image',
              media: withoutDataUrl(card.imageUrl),
            });
            if (prepared?.message?.imageMessage) {
              header = { hasMediaAttachment: true, imageMessage: prepared.message.imageMessage };
            }
          }
          return {
            header,
            body: { text: titledText(card.title, card.body) },
            footer: card.footer ? { text: card.footer } : undefined,
            nativeFlowMessage: { buttons: buildCardButtons(card) },
          } as proto.Message.IInteractiveMessage;
        }),
      );

      interactiveMessage = {
        body: { text: data.body },
        carouselMessage: { cards, messageVersion: 1 },
      };
    }

    const message: proto.IMessage = { interactiveMessage };

    return await this.sendMessageWithTyping(
      data.number,
      message,
      {
        delay: data?.delay,
        presence: 'composing',
        quoted: data?.quoted,
        mentionsEveryOne: resolveMentionsEveryOne(data),
        mentioned: data?.mentioned,
      },
      false,
      [buildInteractiveBizNode()],
    );
  }

  public async contactMessage(data: SendContactDto) {
    const message: proto.IMessage = {};

    const vcard = (contact: ContactMessage) => {
      let result = 'BEGIN:VCARD\n' + 'VERSION:3.0\n' + `N:${contact.fullName}\n` + `FN:${contact.fullName}\n`;

      if (contact.organization) {
        result += `ORG:${contact.organization};\n`;
      }

      if (contact.email) {
        result += `EMAIL:${contact.email}\n`;
      }

      if (contact.url) {
        result += `URL:${contact.url}\n`;
      }

      if (!contact.wuid) {
        contact.wuid = createJid(contact.phoneNumber);
      }

      result += `item1.TEL;waid=${contact.wuid}:${contact.phoneNumber}\n` + 'item1.X-ABLabel:Celular\n' + 'END:VCARD';

      return result;
    };

    if (data.contact.length === 1) {
      message.contactMessage = { displayName: data.contact[0].fullName, vcard: vcard(data.contact[0]) };
    } else {
      message.contactsArrayMessage = {
        displayName: `${data.contact.length} contacts`,
        contacts: data.contact.map((contact) => {
          return { displayName: contact.fullName, vcard: vcard(contact) };
        }),
      };
    }

    return await this.sendMessageWithTyping(data.number, { ...message }, {});
  }

  /**
   * Loads a poll/event creation message from the database together with its messageSecret and resolves the JIDs
   * used for the message-secret encryption (see Baileys decryptPollVote / whatsmeow encryptMsgSecret).
   *
   * WhatsApp clients derive the key from the creator and sender in the LID domain when the chat uses LID
   * addressing; for messages sent by this account (including the self-chat) the own LID is used.
   */
  private async getMessageSecretContext(
    key: proto.IMessageKey,
    messageTypes: string[],
    jidMode: 'auto' | 'lid' | 'pn' = 'auto',
  ) {
    const stored = await this.prismaRepository.message.findFirst({
      where: { instanceId: this.instanceId, ...(await this.ofId(key.id)) },
    });

    if (!stored) {
      throw new NotFoundException('Mensagem não encontrada');
    }

    const storedKey = stored.key as proto.IMessageKey & { remoteJidAlt?: string; participantAlt?: string };
    const storedMessage = stored.message as Record<string, any>;
    const requestedJid = jidNormalizedUser(key.remoteJid);

    if (
      requestedJid !== jidNormalizedUser(storedKey.remoteJid) &&
      requestedJid !== jidNormalizedUser(storedKey.remoteJidAlt || '')
    ) {
      throw new BadRequestException('O remoteJid não corresponde à mensagem');
    }

    const messageType = messageTypes.find((type) => storedMessage?.[type]);
    if (!messageType) {
      throw new BadRequestException(`A mensagem não é do tipo ${messageTypes.join(' ou ')}`);
    }

    let secret: any = storedMessage?.messageContextInfo?.messageSecret;
    if (typeof secret === 'string') {
      secret = Buffer.from(secret, 'base64');
    } else if (secret?.type === 'Buffer' && Array.isArray(secret.data)) {
      secret = Buffer.from(secret.data);
    } else if (secret && !Buffer.isBuffer(secret)) {
      secret = Buffer.from(Object.values(secret) as number[]);
    }
    if (!Buffer.isBuffer(secret) || secret.length !== 32) {
      throw new BadRequestException('messageSecret não disponível para esta mensagem');
    }

    const ownLid = this.client.user?.lid ? jidNormalizedUser(this.client.user.lid) : undefined;
    const ownPn = jidNormalizedUser(this.client.user?.id || this.instance.wuid);
    const isGroup = isJidGroup(storedKey.remoteJid);
    const author = storedKey.fromMe ? undefined : isGroup ? storedKey.participant : storedKey.remoteJid;

    let useLid = storedKey.fromMe ? !!ownLid : String(author || '').endsWith('@lid');
    if (jidMode === 'lid') useLid = !!ownLid;
    if (jidMode === 'pn') useLid = false;

    let creatorJid: string;
    let senderJid: string;
    if (useLid) {
      senderJid = ownLid;
      creatorJid = storedKey.fromMe ? ownLid : jidNormalizedUser(author);
    } else {
      senderJid = ownPn;
      const authorPn = String(author || '').endsWith('@lid')
        ? storedKey.participantAlt || storedKey.remoteJidAlt || author
        : author;
      creatorJid = storedKey.fromMe ? ownPn : jidNormalizedUser(authorPn);
    }

    // Mirror the primary device: in LID-addressed chats (including the self-chat) both the creation key and the
    // relay target use the LID chat JID.
    let keyRemoteJid = storedKey.remoteJid;
    if (useLid && !isGroup && jidNormalizedUser(storedKey.remoteJid) === ownPn) {
      keyRemoteJid = ownLid;
    } else if (useLid && !isGroup && storedKey.remoteJidAlt?.endsWith('@lid')) {
      keyRemoteJid = storedKey.remoteJidAlt;
    }

    const creationKey: proto.IMessageKey = { remoteJid: keyRemoteJid, fromMe: !!storedKey.fromMe, id: storedKey.id };
    if (isGroup && storedKey.participant) {
      creationKey.participant = storedKey.participant;
    }

    return { storedKey, storedMessage, messageType, secret: secret as Buffer, creatorJid, senderJid, creationKey };
  }

  private encryptMessageSecretPayload(
    secret: Buffer,
    messageId: string,
    creatorJid: string,
    senderJid: string,
    useCase: 'Poll Vote' | 'Event Response',
    plaintext: Uint8Array,
  ) {
    const useCaseSecret = Buffer.concat([
      Buffer.from(messageId),
      Buffer.from(creatorJid),
      Buffer.from(senderJid),
      Buffer.from(useCase),
      Buffer.from([1]),
    ]);
    const baseKey = createHmac('sha256', Buffer.alloc(32)).update(secret).digest();
    const encKey = createHmac('sha256', baseKey).update(useCaseSecret).digest();
    const encIv = randomBytes(12);

    const cipher = createCipheriv('aes-256-gcm', encKey, encIv);
    cipher.setAAD(Buffer.from(`${messageId}\u0000${senderJid}`));
    const encPayload = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);

    return { encPayload, encIv };
  }

  public async pollVoteMessage(data: SendPollVoteDto) {
    const context = await this.getMessageSecretContext(
      data.key,
      ['pollCreationMessage', 'pollCreationMessageV2', 'pollCreationMessageV3'],
      data.jidMode,
    );

    const poll = context.storedMessage[context.messageType];
    const optionNames: string[] = (poll.options || []).map((option: any) => option.optionName);
    const unknownOptions = (data.options || []).filter((option) => !optionNames.includes(option));
    if (unknownOptions.length) {
      throw new BadRequestException({
        error: 'Opção(ões) de enquete desconhecida(s)',
        unknown: unknownOptions,
        available: optionNames,
      });
    }

    const selectableCount = poll.selectableOptionsCount || 0;
    if (selectableCount && data.options.length > selectableCount) {
      throw new BadRequestException(`É possível selecionar no máximo ${selectableCount} opção(ões)`);
    }

    const plaintext = proto.Message.PollVoteMessage.encode({
      selectedOptions: data.options.map((option) => createHash('sha256').update(option).digest()),
    }).finish();
    const vote = this.encryptMessageSecretPayload(
      context.secret,
      context.storedKey.id,
      context.creatorJid,
      context.senderJid,
      'Poll Vote',
      plaintext,
    );

    const message: proto.IMessage = {
      pollUpdateMessage: {
        pollCreationMessageKey: context.creationKey,
        vote,
        metadata: {},
        senderTimestampMs: Date.now(),
      },
    };

    try {
      const messageId = await this.client.relayMessage(context.creationKey.remoteJid, message, {
        additionalAttributes: { type: 'poll' },
        // Same markers as a vote sent by the phone; without content_type the server acks but does not deliver the vote.
        additionalNodes: [{ tag: 'meta', attrs: { polltype: 'vote', content_type: 'add_on' } }],
      });

      this.logger.verbose(`Poll vote sent for poll ${context.storedKey.id}`);

      return {
        status: 'SENT',
        voteMessageId: messageId,
        poll: { id: context.storedKey.id, remoteJid: context.storedKey.remoteJid },
        options: data.options,
        crypto: { creator: context.creatorJid, voter: context.senderJid, keyRemoteJid: context.creationKey.remoteJid },
      };
    } catch (error) {
      rethrowRefusal(error);
      this.logger.error(`Failed to send poll vote: ${error?.message || error}`);
      throw new BadRequestException('Falha ao enviar o voto na enquete', error?.message);
    }
  }

  public async eventResponseMessage(data: SendEventResponseDto) {
    const context = await this.getMessageSecretContext(data.key, ['eventMessage'], data.jidMode);

    const responseTypes = {
      going: proto.Message.EventResponseMessage.EventResponseType.GOING,
      not_going: proto.Message.EventResponseMessage.EventResponseType.NOT_GOING,
      maybe: proto.Message.EventResponseMessage.EventResponseType.MAYBE,
    };

    const plaintext = proto.Message.EventResponseMessage.encode({
      response: responseTypes[data.response],
      timestampMs: Date.now(),
      extraGuestCount: data.extraGuestCount || 0,
    }).finish();
    const encrypted = this.encryptMessageSecretPayload(
      context.secret,
      context.storedKey.id,
      context.creatorJid,
      context.senderJid,
      'Event Response',
      plaintext,
    );

    const message: proto.IMessage = {
      encEventResponseMessage: { eventCreationMessageKey: context.creationKey, ...encrypted },
    };

    try {
      const messageId = await this.client.relayMessage(context.creationKey.remoteJid, message, {
        additionalAttributes: { type: 'event' },
        additionalNodes: [{ tag: 'meta', attrs: { event_type: 'response' } }],
      });

      this.logger.verbose(`Event response sent for event ${context.storedKey.id}`);

      return {
        status: 'SENT',
        responseMessageId: messageId,
        event: { id: context.storedKey.id, remoteJid: context.storedKey.remoteJid },
        response: data.response,
        crypto: {
          creator: context.creatorJid,
          responder: context.senderJid,
          keyRemoteJid: context.creationKey.remoteJid,
        },
      };
    } catch (error) {
      rethrowRefusal(error);
      this.logger.error(`Failed to send event response: ${error?.message || error}`);
      throw new BadRequestException('Falha ao enviar a resposta ao evento', error?.message);
    }
  }

  public async reactionMessage(data: SendReactionDto) {
    return await this.sendMessageWithTyping(data.key.remoteJid, {
      reactionMessage: { key: data.key, text: data.reaction },
    });
  }

  // Chat Controller
  public async whatsappNumber(data: WhatsAppNumberDto) {
    const jids: {
      groups: { number: string; jid: string }[];
      broadcast: { number: string; jid: string }[];
      users: { number: string; jid: string; name?: string }[];
    } = { groups: [], broadcast: [], users: [] };

    const onWhatsapp: OnWhatsAppDto[] = [];

    data.numbers.forEach((number) => {
      const jid = createJid(number).replace('+', '');

      if (isJidNewsletter(jid)) {
        onWhatsapp.push(
          new OnWhatsAppDto(
            jid,
            true, // Newsletters are always valid
            number,
            undefined, // Can be fetched later if needed
            'newsletter', // Indicate it's a newsletter type
          ),
        );
        return;
      }

      if (isJidGroup(jid)) {
        jids.groups.push({ number, jid });
      } else if (jid === 'status@broadcast') {
        jids.broadcast.push({ number, jid });
      } else {
        jids.users.push({ number, jid });
      }
    });

    // BROADCAST
    onWhatsapp.push(...jids.broadcast.map(({ jid, number }) => new OnWhatsAppDto(jid, false, number)));

    // GROUPS
    const groups = await Promise.all(
      jids.groups.map(async ({ jid, number }) => {
        // Reuse the same metadata cache used by the send path. A fresh
        // groupMetadata request here added a redundant WhatsApp round-trip.
        const group = await this.getGroupMetadataCache(jid);

        if (!group) {
          return new OnWhatsAppDto(jid, false, number);
        }

        return new OnWhatsAppDto(group.id, true, number, group?.subject);
      }),
    );
    onWhatsapp.push(...groups);

    // USERS
    const people = [...new Set(jids.users.map(({ jid }) => jid).filter(isPersonJid))];
    const contacts: any[] = await this.prismaRepository.contact.findMany({
      where: { instanceId: this.instanceId, remoteJid: { in: people } },
    });
    const nameOf = (jid: string) => contacts.find((c) => c.remoteJid === jid)?.pushName;

    const checked = await getOnWhatsappCache(this.instanceId, people);
    const toAsk = people.filter((jid) => isPnUser(jid) && !checked.has(jid));

    let answers: { jid: string; exists: boolean }[] = [];
    if (toAsk.length > 0) {
      this.logger.verbose(`Checking ${toAsk.length} numbers via Baileys (not found in cache)`);
      // Voice calls look numbers up on the socket itself, so a rate pause does not stop them.
      await this.assertActive();
      answers = await this.client.onWhatsApp(...toAsk);
    }

    const confirmed: { remoteJid: string; aliases: string[] }[] = [];

    for (const { jid, number } of jids.users) {
      const known = checked.get(jid);
      if (known) {
        onWhatsapp.push(new OnWhatsAppDto(known, true, number, nameOf(known)));
        continue;
      }

      // WhatsApp has no lookup for a LID, so a complete one is taken as valid. It is not remembered.
      if (isPersonJid(jid) && isLidUser(jid)) {
        onWhatsapp.push(new OnWhatsAppDto(jid, true, number, nameOf(jid), 'lid'));
        continue;
      }

      const other = otherWriting(jid);
      // WhatsApp leaves out the numbers without an account, so the answer to `other` can be to its own question.
      const isOther = !(mayBeTwoPeople(jid) && toAsk.includes(other));
      const answer = answers.find((a) => a.jid === jid) ?? answers.find((a) => isOther && a.jid === other);
      const found = answer?.jid || jid;
      if (answer?.exists) confirmed.push({ remoteJid: found, aliases: [jid] });
      onWhatsapp.push(new OnWhatsAppDto(found, !!answer?.exists, number, nameOf(found)));
    }

    await saveOnWhatsappCache(this.instanceId, confirmed);

    return onWhatsapp;
  }

  /**
   * The messages a receipt can be sent for: received ones, and in a group only knowing who wrote them, because
   * WhatsApp ignores the rest. `ignored` has the ids of the others.
   */
  private async receiptKeys(messages: ReadMessageDto['readMessages'], action: string) {
    const keys: WAMessageKey[] = [];
    const ignored: string[] = [];
    for (const { remoteJid, fromMe, id, participant } of messages) {
      const inGroup = isJidGroup(remoteJid);
      const author =
        participant ??
        (inGroup
          ? await this.attempt('Stored message', () => this.findStoredMessage(id, { remoteJid, fromMe }, true))
          : undefined
        )?.key?.participant;
      const isContact = [isPnUser, isLidUser, isHostedPnUser, isHostedLidUser].some((is) => is(remoteJid));
      if (!fromMe && (inGroup ? author : isContact || remoteJid.endsWith('@c.us'))) {
        keys.push({ remoteJid, fromMe, id, ...(inGroup ? { participant: author } : {}) });
      } else ignored.push(id);
    }
    if (!keys.length) {
      throw new BadRequestException(
        `Only messages received in a contact or group chat can be marked as ${action}. In a group, "participant" is needed when the message is not stored`,
      );
    }
    return { keys, ignored: ignored.length ? { ignored } : {} };
  }

  public async markMessageAsRead(data: ReadMessageDto) {
    const { keys, ignored } = await this.receiptKeys(data.readMessages, 'read');

    try {
      await this.client.readMessages(keys);
      return { message: 'Read messages', read: 'success', ...ignored };
    } catch (error) {
      throw new InternalServerErrorException('Read messages fail', error.toString());
    }
  }

  public async markMessageAsPlayed(data: MarkMessageAsPlayedDto) {
    const { keys, ignored } = await this.receiptKeys(data.playedMessages, 'played');

    try {
      // Baileys exposes sendReceipts(keys, type) where type='played' triggers the
      // PLAYED ack (blue microphone). Used when an agent plays back an audio
      // message received from a contact, mirroring the contact's view in WhatsApp.
      await this.client.sendReceipts(keys, 'played');
      return { message: 'Played messages', played: 'success', ...ignored };
    } catch (error) {
      throw new InternalServerErrorException('Mark messages as played fail', error.toString());
    }
  }

  public async getLastMessage(number: string) {
    // One that came with the private id of the contact has the number apart, and some countries write it in two ways.
    const other = mayBeTwoPeople(number) ? undefined : otherWriting(number);
    const written = [number, other].filter(Boolean);
    const where: any = {
      instanceId: this.instanceId,
      OR: ['remoteJid', 'remoteJidAlt'].flatMap((field) =>
        written.map((equals) => ({ key: { path: jsonPath(field), equals } })),
      ),
    };

    const messages = await this.prismaRepository.message.findMany({
      where,
      orderBy: { messageTimestamp: 'desc' },
      take: 1,
    });

    if (messages.length === 0) {
      throw new NotFoundException('Messages not found');
    }

    let lastMessage = messages.pop();

    for (const message of messages) {
      if (message.messageTimestamp >= lastMessage.messageTimestamp) {
        lastMessage = message;
      }
    }

    return lastMessage as unknown as LastMessage;
  }

  /** The message that a change of the whole chat starts from: the one that was given, or the last one stored. */
  private async lastMessageOf({ chat, lastMessage }: MarkChatUnreadDto) {
    if (!lastMessage?.key) {
      if (!chat) throw new BadRequestException('Give "chat" or "lastMessage"');
      const stored = await this.getLastMessage(createJid(chat));
      return { number: chat, jid: stored.key.remoteJid, last_message: stored };
    }

    lastMessage.messageTimestamp ??= Math.floor(Date.now() / 1000);
    const { remoteJid } = lastMessage.key;
    return { number: remoteJid, jid: createJid(remoteJid), last_message: lastMessage };
  }

  public async archiveChat(data: ArchiveChatDto) {
    const { number, jid, last_message } = await this.lastMessageOf(data);

    try {
      await this.client.chatModify({ archive: data.archive, lastMessages: [last_message] }, jid);

      return { chatId: number, archived: data.archive };
    } catch (error) {
      throw new InternalServerErrorException({
        archived: false,
        message: ['An error occurred while archiving the chat. Open a calling.', error.toString()],
      });
    }
  }

  public async markChatUnread(data: MarkChatUnreadDto) {
    const { number, jid, last_message } = await this.lastMessageOf(data);

    try {
      await this.client.chatModify({ markRead: false, lastMessages: [last_message] }, jid);

      return { chatId: number, markedChatUnread: true };
    } catch (error) {
      throw new InternalServerErrorException({
        markedChatUnread: false,
        message: ['An error occurred while marked unread the chat. Open a calling.', error.toString()],
      });
    }
  }

  /**
   * Asks the phone for the messages of one chat that come before a saved message: by default the oldest one we have,
   * or `messageId`. The phone answers later with a messaging-history.set event (ON_DEMAND), saved like any history.
   */
  public async fetchHistoryOnDemand(data: FetchHistoryOnDemandDto) {
    // The answer would be dropped (history not saved) or piled into the Chatwoot import buffer: refuse instead.
    if (!this.configService.get<Database>('DATABASE').SAVE_DATA.HISTORIC) {
      throw new BadRequestException('History saving is off (DATABASE_SAVE_DATA_HISTORIC)');
    }
    if (this.configService.get<Chatwoot>('CHATWOOT').ENABLED && this.localChatwoot?.enabled) {
      throw new BadRequestException('Not available while Chatwoot is on for this instance');
    }

    const waitMs = this.lastHistoryRequestAt + HISTORY_ON_DEMAND_GAP_MS - Date.now();
    if (waitMs > 0) {
      throw new BadRequestException(`Wait ${Math.ceil(waitMs / 1000)} s before the next history request`);
    }
    this.lastHistoryRequestAt = Date.now();

    const remoteJid = createJid(data.chat);
    const count = Math.min(Math.max(Math.trunc(data.count ?? HISTORY_ON_DEMAND_MAX), 1), HISTORY_ON_DEMAND_MAX);
    const conditions: any[] = [
      { instanceId: this.instanceId },
      {
        OR: [
          { key: { path: jsonPath('remoteJid'), equals: remoteJid } },
          { key: { path: jsonPath('remoteJidAlt'), equals: remoteJid } },
        ],
      },
    ];
    if (data.messageId) {
      conditions.push(await this.ofId(data.messageId));
    }

    const [anchor] = await this.prismaRepository.message.findMany({
      where: { AND: conditions },
      orderBy: [{ messageTimestamp: 'asc' }, { id: 'asc' }],
      take: 1,
    });
    if (!anchor) {
      throw new NotFoundException('No saved message in this chat to start from');
    }

    const key = anchor.key as { id: string; remoteJid: string; fromMe: boolean };
    const timestamp = Number(anchor.messageTimestamp);
    try {
      const requestId = await this.client.fetchMessageHistory(
        count,
        { id: key.id, remoteJid: key.remoteJid, fromMe: key.fromMe },
        timestamp * 1000,
      );
      return { chat: key.remoteJid, anchor: { id: key.id, timestamp }, count, requestId };
    } catch (error) {
      throw new InternalServerErrorException('Could not ask the phone for history', error?.toString());
    }
  }

  private async recordDeletion(response: WAMessage) {
    const deleted = response.message?.protocolMessage?.key;
    const messageId = deleted?.id;
    if (!messageId) return;

    let message = await this.retryStorage(() => this.storedCopy(deleted, true));
    if (!message) return;

    if (this.configService.get<Database>('DATABASE').DELETE_DATA.LOGICAL_MESSAGE_DELETE) {
      const existingKey = typeof message.key === 'object' && message.key !== null ? message.key : {};
      message = await this.retryStorage(() =>
        this.prismaRepository.message.update({
          where: { id: message.id },
          data: { key: { ...existingKey, deleted: true }, status: 'DELETED' },
        }),
      );
      await this.recordChange(message.id, messageId, response.key, 'DELETED');
    } else {
      await this.retryStorage(() => this.prismaRepository.message.deleteMany({ where: { id: message.id } }));
    }

    this.sendDataWebhook(Events.MESSAGES_DELETE, {
      id: message.id,
      instanceId: message.instanceId,
      key: message.key,
      messageType: message.messageType,
      status: 'DELETED',
      source: message.source,
      messageTimestamp: message.messageTimestamp,
      pushName: message.pushName,
      participant: message.participant,
      message: message.message,
    });
  }

  private async recordChange(messageId: string, keyId: string, key: WAMessageKey, status: string) {
    if (!this.configService.get<Database>('DATABASE').SAVE_DATA.MESSAGE_UPDATE) return;

    await this.retryStorage(() =>
      this.prismaRepository.messageUpdate.create({
        data: {
          messageId,
          keyId,
          remoteJid: key.remoteJid,
          fromMe: key.fromMe,
          participant: key.participant,
          status,
          instanceId: this.instanceId,
        },
      }),
    );
  }

  public async deleteMessage(del: DeleteMessage) {
    try {
      const response = await this.client.sendMessage(del.remoteJid, { delete: del });
      if (response) await this.beforeAnswer(this.attempt('Deletion', () => this.recordDeletion(response)));

      return response;
    } catch (error) {
      rethrowRefusal(error);
      throw new InternalServerErrorException('Error while deleting message for everyone', error?.toString());
    }
  }

  public async mapMediaType(mediaType) {
    const map = {
      imageMessage: 'image',
      videoMessage: 'video',
      documentMessage: 'document',
      stickerMessage: 'sticker',
      audioMessage: 'audio',
      ptvMessage: 'video',
    };
    return map[mediaType] || null;
  }

  public async getBase64FromMediaMessage(data: getBase64FromMediaMessageDto, getBuffer = false) {
    try {
      const m = data?.message;
      const convertToMp4 = data?.convertToMp4 ?? false;

      const msg = m?.message ? m : ((await this.getMessage(m.key, true)) as proto.IWebMessageInfo);

      if (!msg?.message) {
        throw 'Message not found';
      }

      for (const subtype of MessageSubtype) {
        if (msg.message[subtype]?.message) {
          msg.message = msg.message[subtype].message;
        }
      }

      if (
        Object.keys(msg.message).length === 1 &&
        Object.prototype.hasOwnProperty.call(msg.message, 'messageContextInfo')
      ) {
        this.logger.verbose('Message contains only messageContextInfo, skipping media processing');
        return null;
      }

      let mediaMessage: any;
      let mediaType: string;

      if (msg.message?.templateMessage) {
        const template =
          msg.message.templateMessage.hydratedTemplate || msg.message.templateMessage.hydratedFourRowTemplate;

        for (const type of TypeMediaMessage) {
          if (template[type]) {
            mediaMessage = template[type];
            mediaType = type;
            msg.message = { [type]: { ...template[type], url: template[type].staticUrl } };
            break;
          }
        }

        if (!mediaMessage) {
          throw 'Template message does not contain a supported media type';
        }
      } else {
        for (const type of TypeMediaMessage) {
          mediaMessage = msg.message[type];
          if (mediaMessage) {
            mediaType = type;
            break;
          }
        }

        if (!mediaMessage) {
          throw 'The message is not of the media type';
        }
      }

      if (typeof mediaMessage['mediaKey'] === 'object') {
        msg.message[mediaType].mediaKey = Uint8Array.from(Object.values(mediaMessage['mediaKey']));
      }

      let buffer: Buffer;

      try {
        buffer = await this.downloadFile({ key: msg.key, message: msg.message });
      } catch (error) {
        if (error instanceof MediaRefusedError) throw error;
        this.logger.error('Download Media failed, trying to retry in 5 seconds...');
        await new Promise((resolve) => setTimeout(resolve, 5000));
        const mediaType = Object.keys(msg.message).find((key) => key.endsWith('Message'));
        if (!mediaType) throw new Error('Could not determine mediaType for fallback');

        try {
          buffer = await downloadMediaContent(
            {
              mediaKey: msg.message?.[mediaType]?.mediaKey,
              directPath: msg.message?.[mediaType]?.directPath,
              url: `https://mmg.whatsapp.net${msg?.message?.[mediaType]?.directPath}`,
            },
            await this.mapMediaType(mediaType),
            undefined,
            await this.mediaAgent(),
          );
          this.logger.info('Download Media with downloadContentFromMessage was successful!');
        } catch (fallbackErr) {
          this.logger.error('Download Media with downloadContentFromMessage also failed!');
          throw fallbackErr;
        }
      }
      const typeMessage = getContentType(msg.message);

      const ext = mimeTypes.extension(mediaMessage?.['mimetype']);
      const fileName = mediaMessage?.['fileName'] || `${msg.key.id}.${ext}` || `${v4()}.${ext}`;

      if (convertToMp4 && typeMessage === 'audioMessage') {
        try {
          const convert = await this.processAudioMp4(buffer.toString('base64'));

          if (Buffer.isBuffer(convert)) {
            const result = {
              mediaType,
              fileName,
              caption: mediaMessage['caption'],
              size: {
                fileLength: mediaMessage['fileLength'],
                height: mediaMessage['height'],
                width: mediaMessage['width'],
              },
              mimetype: 'audio/mp4',
              base64: convert.toString('base64'),
              buffer: getBuffer ? convert : null,
            };

            return result;
          }
        } catch (error) {
          this.logger.error('Error converting audio to mp4:');
          this.logger.error(error);
          throw new BadRequestException('Failed to convert audio to MP4');
        }
      }

      return {
        mediaType,
        fileName,
        caption: mediaMessage['caption'],
        size: { fileLength: mediaMessage['fileLength'], height: mediaMessage['height'], width: mediaMessage['width'] },
        mimetype: mediaMessage['mimetype'],
        // A third more memory: only for whoever asks for it.
        base64: getBuffer ? null : buffer.toString('base64'),
        buffer: getBuffer ? buffer : null,
      };
    } catch (error) {
      this.logger.error('Error processing media message:');
      this.logger.error(error);
      throw new BadRequestException(error.toString());
    }
  }

  public async fetchPrivacySettings() {
    const privacy = await this.client.fetchPrivacySettings();

    return {
      readreceipts: privacy.readreceipts,
      profile: privacy.profile,
      status: privacy.status,
      online: privacy.online,
      last: privacy.last,
      groupadd: privacy.groupadd,
    };
  }

  public async updatePrivacySettings(settings: PrivacySettingDto) {
    try {
      await this.client.updateReadReceiptsPrivacy(settings.readreceipts);
      await this.client.updateProfilePicturePrivacy(settings.profile);
      await this.client.updateStatusPrivacy(settings.status);
      await this.client.updateOnlinePrivacy(settings.online);
      await this.client.updateLastSeenPrivacy(settings.last);
      await this.client.updateGroupsAddPrivacy(settings.groupadd);

      this.reloadConnection();

      return {
        update: 'success',
        data: {
          readreceipts: settings.readreceipts,
          profile: settings.profile,
          status: settings.status,
          online: settings.online,
          last: settings.last,
          groupadd: settings.groupadd,
        },
      };
    } catch (error) {
      throw new InternalServerErrorException('Error updating privacy settings', error.toString());
    }
  }

  public async fetchBusinessProfile(number: string): Promise<NumberBusiness> {
    try {
      const jid = number ? createJid(number) : this.instance.wuid;

      const profile = await this.client.getBusinessProfile(jid);

      if (!profile) {
        const info = await this.whatsappNumber({ numbers: [jid] });

        return { isBusiness: false, message: 'Not is business profile', ...info?.shift() };
      }

      return { isBusiness: true, ...profile };
    } catch (error) {
      throwWhatsAppError('Error fetching business profile', error);
    }
  }

  public async updateProfileName(name: string) {
    try {
      await this.client.updateProfileName(name);

      return { update: 'success' };
    } catch (error) {
      throw new InternalServerErrorException('Error updating profile name', error.toString());
    }
  }

  public async updateContact(data: UpdateContactDto) {
    const jid = createJid(data.number);

    if (isJidGroup(jid) || isJidNewsletter(jid) || isJidBroadcast(jid)) {
      throw new BadRequestException('Only individual contacts can be updated');
    }

    let pnJid: string | null = null;
    let lidJid: string | null = null;

    if (isLidUser(jid)) {
      lidJid = jid;
    } else {
      const onWhatsapp = (await this.whatsappNumber({ numbers: [jid] }))?.shift();

      if (!onWhatsapp?.exists) {
        throw new BadRequestException(onWhatsapp);
      }

      if (isLidUser(onWhatsapp.jid)) {
        lidJid = onWhatsapp.jid;
      } else {
        pnJid = onWhatsapp.jid;
      }
    }

    const lidMapping = this.client.signalRepository.lidMapping;
    if (!pnJid) {
      const pn = await lidMapping.getPNForLID(lidJid);
      pnJid = pn ? jidNormalizedUser(pn) : isPnUser(jid) ? jid : null;
    }
    if (!lidJid) {
      const lid = await lidMapping.getLIDForPN(pnJid);
      lidJid = lid ? jidNormalizedUser(lid) : null;
    }

    if (!pnJid) {
      throw new BadRequestException(`No phone number is known for ${lidJid}`);
    }

    // Same shape the phone uses when it syncs a contact: the phone number JID
    // goes in the patch index and the LID travels inside the action.
    const contact: proto.SyncActionValue.IContactAction = { fullName: data.fullName };
    if (data.firstName) contact.firstName = data.firstName;
    if (lidJid) contact.lidJid = lidJid;
    if (data.saveOnPrimaryAddressbook !== undefined) {
      contact.saveOnPrimaryAddressbook = data.saveOnPrimaryAddressbook;
    }

    try {
      await this.client.addOrEditContact(pnJid, contact);
    } catch (error) {
      throw new InternalServerErrorException('Error updating contact', error.toString());
    }

    // emitOwnEvents is off, so Baileys will not echo this change back to us.
    await this.contactHandle['contacts.update']([{ id: pnJid, name: data.fullName }]);

    // Chats that arrived addressed to the LID keep their own contact row.
    if (lidJid && this.configService.get<Database>('DATABASE').SAVE_DATA.CONTACTS) {
      await this.prismaRepository.contact.updateMany({
        where: { remoteJid: lidJid, instanceId: this.instanceId },
        data: { pushName: data.fullName },
      });
    }

    return { update: 'success', remoteJid: pnJid, lid: lidJid, fullName: data.fullName };
  }

  public async updateProfileStatus(status: string) {
    try {
      await this.client.updateProfileStatus(status);

      return { update: 'success' };
    } catch (error) {
      throw new InternalServerErrorException('Error updating profile status', error.toString());
    }
  }

  public async updateProfilePicture(picture: string) {
    try {
      let pic: WAMediaUpload;
      if (isURL(picture)) {
        const timestamp = new Date().getTime();
        const parsedURL = new URL(picture);
        parsedURL.searchParams.set('timestamp', timestamp.toString());
        const url = parsedURL.toString();

        pic = await this.downloadMediaBuffer(url, this.imageAgents());
      } else if (isBase64(picture)) {
        pic = Buffer.from(picture, 'base64');
      } else {
        throw new BadRequestException('"profilePicture" must be a url or a base64');
      }

      await this.client.updateProfilePicture(this.instance.wuid, pic);

      this.reloadConnection();

      return { update: 'success' };
    } catch (error) {
      throw new InternalServerErrorException('Error updating profile picture', error.toString());
    }
  }

  public async removeProfilePicture() {
    try {
      await this.client.removeProfilePicture(this.instance.wuid);

      this.reloadConnection();

      return { update: 'success' };
    } catch (error) {
      throw new InternalServerErrorException('Error removing profile picture', error.toString());
    }
  }

  public async blockUser(data: BlockUserDto) {
    try {
      const { number } = data;

      const isWA = (await this.whatsappNumber({ numbers: [number] }))?.shift();

      if (!isWA.exists && !isJidGroup(isWA.jid) && !isWA.jid.includes('@broadcast')) {
        throw new BadRequestException(isWA);
      }

      const sender = isWA.jid;

      await this.client.updateBlockStatus(sender, data.status);

      return { block: 'success' };
    } catch (error) {
      throw new InternalServerErrorException('Error blocking user', error.toString());
    }
  }

  private async formatUpdateMessage(data: UpdateMessageDto) {
    try {
      if (!this.configService.get<Database>('DATABASE').SAVE_DATA.NEW_MESSAGE) {
        return { text: data.text };
      }

      const msg: any = await this.getMessage(data.key, true);

      if (msg?.messageType === 'conversation' || msg?.messageType === 'extendedTextMessage') {
        return { text: data.text };
      }

      const kind = { imageMessage: 'image', videoMessage: 'video' }[msg?.messageType as string];
      const url = kind && storedMediaUrl(msg.message?.[msg.messageType]);
      // Read here: Baileys has no limit of time for it, and in a channel it does not use the proxy.
      if (url) return { [kind]: await this.storedFile(msg, url), caption: data.text };

      return null;
    } catch (error) {
      this.logger.error(error);
      throw new BadRequestException(error.toString());
    }
  }

  /** What was sent, not what the media servers keep: that is encrypted, except in a channel, which has no key. */
  private async storedFile({ key, messageType, message }: any, url: string): Promise<Buffer> {
    const media = message[messageType];
    // From the database, bytes come as an object with an index for each one.
    const mediaKey = typeof media.mediaKey === 'string' ? media.mediaKey : Object.values(media.mediaKey ?? {});
    if (!mediaKey.length) return downloadStoredMedia(url, undefined, await this.mediaAgent());

    const bytes = typeof mediaKey === 'string' ? Buffer.from(mediaKey, 'base64') : Uint8Array.from(mediaKey);
    return this.downloadFile({ key, message: { [messageType]: { ...media, url, mediaKey: bytes } } });
  }

  private async recordEdition(messageId: string, text: string, key: WAMessageKey) {
    // Only our own messages can be edited.
    const edited = { ...key, id: messageId, fromMe: true };
    const message: any = await this.retryStorage(() => this.storedCopy(edited, true));
    if (!message) return;

    const content = { ...message.message };
    if (message.messageType === 'conversation' || message.messageType === 'extendedTextMessage') {
      content.conversation = text;
    } else {
      content[message.messageType] = { ...content[message.messageType], caption: text };
    }

    await this.retryStorage(() =>
      this.prismaRepository.message.update({
        where: { id: message.id },
        // The time stays: WhatsApp counts the 15 minutes to edit from the message itself.
        data: { message: content, status: 'EDITED' },
      }),
    );
    await this.recordChange(message.id, messageId, key, 'EDITED');
  }

  /** WhatsApp takes an edition it will not show and answers nothing, so what cannot be edited is refused here. */
  private async assertEditable(jid: string, key: proto.IMessageKey) {
    const stores = this.configService.get<Database>('DATABASE').SAVE_DATA.NEW_MESSAGE;
    const stored: any = stores
      ? await this.findStoredMessage(key.id, key).catch((error) => {
          this.logger.error(['Message to edit not read', shortErrorReason(error)]);
          throw { status: 503, error: 'Service Unavailable', message: ['Database not available, nothing was sent'] };
        })
      : undefined;

    if (stores && !stored) throw new NotFoundException('Message not found');
    if (stored && stored.key?.remoteJid !== jid) throw new BadRequestException('RemoteJid does not match');
    if (!(stored ?? { key }).key.fromMe) throw new BadRequestException('Only your own messages can be edited');
    if (stored?.key.deleted || stored?.status === 'DELETED') throw new BadRequestException('Message was deleted');

    // Channel posts have a longer window.
    const age = Date.now() / 1000 - stored?.messageTimestamp;
    if (age > EDIT_WINDOW_SECONDS && !isJidNewsletter(jid)) {
      throw new BadRequestException('Message is older than 15 minutes');
    }
  }

  public async updateMessage(data: UpdateMessageDto) {
    const jid = createJid(data.number);
    await this.assertEditable(jid, data.key);

    const options = await this.formatUpdateMessage(data);

    if (!options) {
      this.logger.error('Message not compatible');
      throw new BadRequestException('Message not compatible');
    }

    try {
      const { id, remoteJid, fromMe, participant } = data.key;
      const edit = { id, remoteJid, fromMe, ...(participant && { participant }) };
      const messageSent = await this.client.sendMessage(jid, { ...(options as any), edit });
      if (messageSent) {
        const editedMessage =
          messageSent?.message?.protocolMessage || messageSent?.message?.editedMessage?.message?.protocolMessage;

        if (editedMessage) {
          this.sendDataWebhook(Events.SEND_MESSAGE_UPDATE, editedMessage);
          if (this.configService.get<Chatwoot>('CHATWOOT').ENABLED && this.localChatwoot?.enabled)
            this.chatwootService.eventWhatsapp(
              'send.message.update',
              { instanceName: this.instance.name, instanceId: this.instance.id },
              editedMessage,
            );

          const messageId = messageSent.message?.protocolMessage?.key?.id;
          if (messageId && this.configService.get<Database>('DATABASE').SAVE_DATA.NEW_MESSAGE) {
            await this.beforeAnswer(
              this.attempt('Edition', () => this.recordEdition(messageId, data.text, messageSent.key)),
            );
          }
        }
      }

      return messageSent;
    } catch (error) {
      this.logger.error(error);
      throw error;
    }
  }

  public async fetchLabels(): Promise<LabelDto[]> {
    const labels = await this.prismaRepository.label.findMany({ where: { instanceId: this.instanceId } });

    return labels.map((label) => ({
      color: label.color,
      name: label.name,
      id: label.labelId,
      predefinedId: label.predefinedId,
    }));
  }

  public async syncLabels(): Promise<LabelDto[]> {
    const collector = {
      observedLabelState: false,
      labelsByChatId: new Map<string, Set<string>>(),
    };

    this.labelAssociationSnapshotCollector = collector;
    try {
      // The socket reads the version through its cached key store: a write to the raw auth state
      // leaves the cached version in place and the resync stays incremental.
      await this.client.authState.keys.set({ 'app-state-sync-version': { regular: null } });
      await this.client.resyncAppState(['regular'], true);

      await this.eventProcessingQueue.catch(() => undefined);

      if (collector.observedLabelState) {
        await this.replaceChatLabelsFromSnapshot(this.instanceId, collector.labelsByChatId);
      } else {
        this.logger.warn(
          'labels sync snapshot finished without label state mutations; keeping existing chat label projection',
        );
      }
    } finally {
      this.labelAssociationSnapshotCollector = undefined;
    }

    return this.fetchLabels();
  }

  private collectLabelAssociationSnapshot(data: { association: LabelAssociation; type: 'remove' | 'add' }) {
    const collector = this.labelAssociationSnapshotCollector;
    if (!collector) {
      return;
    }

    collector.observedLabelState = true;
    if (data.association.type !== 'label_jid') {
      return;
    }

    const chatId = data.association.chatId;
    const labelId = data.association.labelId;
    const labels = collector.labelsByChatId.get(chatId) ?? new Set<string>();

    if (data.type === 'add') {
      labels.add(labelId);
    } else {
      labels.delete(labelId);
    }

    if (labels.size) {
      collector.labelsByChatId.set(chatId, labels);
    } else {
      collector.labelsByChatId.delete(chatId);
    }
  }

  private async replaceChatLabelsFromSnapshot(instanceId: string, labelsByChatId: Map<string, Set<string>>) {
    await this.prismaRepository.$transaction(async (transaction) => {
      await transaction.chat.updateMany({
        where: { instanceId },
        data: { labels: [] },
      });

      for (const [chatId, labelSet] of labelsByChatId) {
        const labels = [...labelSet].sort();
        if (!labels.length) {
          continue;
        }

        await transaction.chat.upsert({
          where: {
            instanceId_remoteJid: {
              instanceId,
              remoteJid: chatId,
            },
          },
          update: { labels },
          create: {
            id: cuid(),
            instanceId,
            remoteJid: chatId,
            labels,
          },
        });
      }
    });
  }

  public async handleLabel(data: HandleLabelDto) {
    const whatsappContact = await this.whatsappNumber({ numbers: [data.number] });
    if (whatsappContact.length === 0) {
      throw new NotFoundException('Number not found');
    }
    const contact = whatsappContact[0];
    if (!contact.exists) {
      throw new NotFoundException('Number is not on WhatsApp');
    }

    try {
      if (data.action === 'add') {
        await this.client.addChatLabel(contact.jid, data.labelId);
        await this.addLabel(data.labelId, this.instanceId, contact.jid);

        return { numberJid: contact.jid, labelId: data.labelId, add: true };
      }
      if (data.action === 'remove') {
        await this.client.removeChatLabel(contact.jid, data.labelId);
        await this.removeLabel(data.labelId, this.instanceId, contact.jid);

        return { numberJid: contact.jid, labelId: data.labelId, remove: true };
      }
    } catch (error) {
      throw new BadRequestException(`Unable to ${data.action} label to chat`, error.toString());
    }
  }

  // Group
  /** Reads the group from WhatsApp and keeps it. Throws what WhatsApp answered. */
  private async fetchGroupMetadata(groupJid: string): Promise<GroupMetadata> {
    try {
      const data = await this.client.groupMetadata(groupJid);
      if (data && this.keepsGroupMetadata())
        await groupMetadataCache.set(this.groupKey(groupJid), { timestamp: Date.now(), data });
      return data;
    } catch (error) {
      const reason = warning(error, 'whatsapp');
      if (reason) await this.pauseSending(reason);
      throw error;
    }
  }

  /** By instance: only the members of a group can read it. */
  private groupKey(groupJid: string) {
    return `${this.instanceId}:${groupJid}`;
  }

  private keepsGroupMetadata() {
    const { REDIS, LOCAL } = this.configService.get<CacheConf>('CACHE') ?? {};
    return (REDIS?.ENABLED && REDIS?.URI !== '') || LOCAL?.ENABLED;
  }

  /** What is stored of a group: WhatsApp is not asked. */
  private async groupAtHand(groupJid: string, maxAge = Infinity): Promise<GroupMetadata | undefined> {
    const kept = this.keepsGroupMetadata() ? await groupMetadataCache.get(this.groupKey(groupJid)) : undefined;
    return kept && Date.now() - kept.timestamp <= maxAge ? kept.data : undefined;
  }

  private async updateGroupMetadataCache(groupJid: string, metadata?: GroupMetadata) {
    // Without a cache the fetched metadata would be thrown away, and each fetch counts against the rate limit.
    if (!this.keepsGroupMetadata()) return null;
    try {
      if (!metadata) return await this.fetchGroupMetadata(groupJid);
      await groupMetadataCache.set(this.groupKey(groupJid), { timestamp: Date.now(), data: metadata });
      return metadata;
    } catch (error) {
      this.logger.error(error);
      return null;
    }
  }

  private ownJids(): string[] {
    return [this.instance.wuid, this.client?.user?.id, this.client?.user?.lid]
      .filter(Boolean)
      .map((jid) => jidNormalizedUser(jid));
  }

  // A group the instance was removed from would otherwise keep answering as existing from the cache.
  private async syncGroupMetadataCache(update: { id: string; participants: unknown[]; action: string }) {
    const ownJids = this.ownJids();
    const removedSelf =
      update.action === 'remove' &&
      update.participants.some((participant: any) =>
        [participant, participant?.id, participant?.phoneNumber, participant?.lid].some(
          (jid) => typeof jid === 'string' && ownJids.includes(jidNormalizedUser(jid)),
        ),
      );

    if (!removedSelf) return this.updateGroupMetadataCache(update.id);

    await groupMetadataCache.delete(this.groupKey(update.id)).catch((error) => this.logger.error(error));
  }

  private async readGroup(groupJid: string): Promise<GroupMetadata> {
    const kept = this.keepsGroupMetadata() ? await groupMetadataCache.get(this.groupKey(groupJid)) : undefined;
    if (kept && Date.now() - kept.timestamp <= GROUP_METADATA_TTL_MS) return kept.data;

    try {
      return await this.fetchGroupMetadata(groupJid);
    } catch (error) {
      if (!kept || isNotInGroup(error)) throw error;
      this.logger.warn(['Group list not refreshed, using the previous one', shortErrorReason(error)]);
      return kept.data;
    }
  }

  private getGroupMetadataCache = async (groupJid: string): Promise<GroupMetadata | null> => {
    if (!isJidGroup(groupJid)) return null;
    return (await this.attempt('Group metadata', () => this.readGroup(groupJid))) ?? null;
  };

  /** The group of a message about to be sent. When it cannot be read, says why: nothing was sent. */
  private async groupToSend(groupJid: string): Promise<GroupMetadata> {
    let group: GroupMetadata;
    try {
      group = await this.readGroup(groupJid);
    } catch (error) {
      this.logger.error(['Group not read', shortErrorReason(error)]);
      if (warning(error, 'whatsapp')) {
        throw new SendRefusedError('WhatsApp limitou a leitura do grupo: nada foi enviado', 60_000);
      }
      if (!isNotInGroup(error)) {
        throw {
          status: 503,
          error: 'WhatsApp Error',
          message: ['The group could not be read, nothing was sent', { reason: whatsappFailure(error).reason }],
        };
      }
    }
    if (!group) throw new NotFoundException('Group not found');
    return group;
  }

  public async createGroup(create: CreateGroupDto) {
    try {
      const participants = (await this.whatsappNumber({ numbers: create.participants }))
        .filter((participant) => participant.exists)
        .map((participant) => participant.jid);
      const created = await this.client.groupCreate(create.subject, participants);
      const { id } = created;

      // The group exists from here: an error would make the caller create it again, with the same people.
      const warnings: string[] = [];
      const step = async <T>(warning: string, run: () => Promise<T>): Promise<T | undefined> => {
        try {
          return await run();
        } catch (error) {
          this.logger.warn([warning, shortErrorReason(error)]);
          warnings.push(warning);
        }
      };

      if (create?.description) {
        await step('The description was not set', () => this.client.groupUpdateDescription(id, create.description));
      }

      if (create?.profilePicture) {
        const image = withoutDataUrl(create.profilePicture);
        await step('The picture was not set', async () => {
          await assertPublicMediaUrl(image);
          await this.updateGroupPicture({ groupJid: id, image });
        });
      }

      if (create?.promoteParticipants) {
        await step('The participants were not promoted', () =>
          this.updateGParticipant({ groupJid: id, action: 'promote', participants }),
        );
      }

      const group = await step('The group could not be read again', () => this.client.groupMetadata(id));

      return { ...(group ?? created), ...(warnings.length ? { warnings } : {}) };
    } catch (error) {
      this.logger.error(error);
      throw new InternalServerErrorException('Error creating group', error.toString());
    }
  }

  public async updateGroupPicture(picture: GroupPictureDto) {
    try {
      let pic: WAMediaUpload;
      if (isURL(picture.image)) {
        const timestamp = new Date().getTime();
        const parsedURL = new URL(picture.image);
        parsedURL.searchParams.set('timestamp', timestamp.toString());
        const url = parsedURL.toString();

        pic = await this.downloadMediaBuffer(url, this.imageAgents());
      } else if (isBase64(picture.image)) {
        pic = Buffer.from(picture.image, 'base64');
      } else {
        throw new BadRequestException('"profilePicture" must be a url or a base64');
      }
      await this.client.updateProfilePicture(picture.groupJid, pic);

      return { update: 'success' };
    } catch (error) {
      throw new InternalServerErrorException('Error update group picture', error.toString());
    }
  }

  public async updateGroupSubject(data: GroupSubjectDto) {
    try {
      await this.client.groupUpdateSubject(data.groupJid, data.subject);

      return { update: 'success' };
    } catch (error) {
      throw new InternalServerErrorException('Error updating group subject', error.toString());
    }
  }

  public async updateGroupDescription(data: GroupDescriptionDto) {
    try {
      await this.client.groupUpdateDescription(data.groupJid, data.description);

      return { update: 'success' };
    } catch (error) {
      throw new InternalServerErrorException('Error updating group description', error.toString());
    }
  }

  public async findGroup(id: GroupJid, reply: 'inner' | 'out' = 'out') {
    try {
      const group = await this.client.groupMetadata(id.groupJid);

      if (!group) {
        this.logger.error('Group not found');
        return null;
      }

      const picture = await this.profilePicture(group.id);

      return {
        id: group.id,
        subject: group.subject,
        subjectOwner: group.subjectOwner,
        subjectTime: group.subjectTime,
        pictureUrl: picture.profilePictureUrl,
        size: group.participants?.length ?? 0,
        creation: group.creation,
        owner: group.owner,
        desc: group.desc,
        descId: group.descId,
        restrict: group.restrict,
        announce: group.announce,
        participants: group.participants ?? [],
        isCommunity: group.isCommunity,
        isCommunityAnnounce: group.isCommunityAnnounce,
        linkedParent: group.linkedParent,
      };
    } catch (error) {
      if (reply === 'inner') {
        return;
      }
      throw new NotFoundException('Error fetching group', error.toString());
    }
  }

  public async fetchAllGroups(getParticipants: GetParticipant) {
    // groupFetchAllParticipating() can resolve to undefined/null (for example when the Baileys
    // store is not synced yet right after a reconnection), which made Object.values throw
    // "Cannot convert undefined or null to object".
    const allGroups = await this?.client?.groupFetchAllParticipating();
    const fetch = allGroups ? Object.values(allGroups) : [];

    let groups = [];
    for (const group of fetch) {
      if (!group) continue;

      const picture = await this.profilePicture(group.id);

      const result = {
        id: group.id,
        subject: group.subject,
        subjectOwner: group.subjectOwner,
        subjectTime: group.subjectTime,
        pictureUrl: picture?.profilePictureUrl,
        size: group.participants?.length ?? 0,
        creation: group.creation,
        owner: group.owner,
        desc: group.desc,
        descId: group.descId,
        restrict: group.restrict,
        announce: group.announce,
        isCommunity: group.isCommunity,
        isCommunityAnnounce: group.isCommunityAnnounce,
        linkedParent: group.linkedParent,
      };

      if (getParticipants.getParticipants == 'true') {
        result['participants'] = group.participants ?? [];
      }

      groups = [...groups, result];
    }

    return groups;
  }

  public async inviteCode(id: GroupJid) {
    try {
      const code = await this.client.groupInviteCode(id.groupJid);
      return { inviteUrl: `https://chat.whatsapp.com/${code}`, inviteCode: code };
    } catch (error) {
      throw new NotFoundException('No invite code', error.toString());
    }
  }

  public async inviteInfo(id: GroupInvite) {
    try {
      return await this.client.groupGetInviteInfo(id.inviteCode);
    } catch {
      throw new NotFoundException('No invite info', id.inviteCode);
    }
  }

  public async sendInvite(id: GroupSendInvite) {
    try {
      const inviteCode = await this.inviteCode({ groupJid: id.groupJid });

      const inviteUrl = inviteCode.inviteUrl;

      const numbers = id.numbers.map((number) => createJid(number));
      const description = id.description ?? '';

      const msg = `${description}\n\n${inviteUrl}`;

      const message = { conversation: msg };

      const refused: { number: string; reason: string }[] = [];
      for await (const number of numbers) {
        try {
          await this.sendMessageWithTyping(number, message);
        } catch (error) {
          // After a first delivery, an error for the whole request would make the caller repeat it.
          if (refused.length === numbers.length - 1) throw error;
          refused.push({
            number,
            reason: String(error?.message?.[0]?.exists === false ? 'not on WhatsApp' : error?.message),
          });
        }
      }

      return { send: true, inviteUrl, ...(refused.length ? { refused } : {}) };
    } catch (error) {
      rethrowRefusal(error);
      throw new NotFoundException('No send invite');
    }
  }

  public async acceptInviteCode(id: AcceptGroupInvite) {
    try {
      const groupJid = await this.client.groupAcceptInvite(id.inviteCode);
      // WhatsApp only names the group to who is already in it.
      if (!groupJid) return { accepted: true, waitingForApproval: true };
      return { accepted: true, groupJid: groupJid };
    } catch (error) {
      throw new NotFoundException('Accept invite error', error.toString());
    }
  }

  public async revokeInviteCode(id: GroupJid) {
    try {
      const inviteCode = await this.client.groupRevokeInvite(id.groupJid);
      return { revoked: true, inviteCode };
    } catch (error) {
      throw new NotFoundException('Revoke error', error.toString());
    }
  }

  public async findParticipants(id: GroupJid) {
    try {
      const participants = (await this.client.groupMetadata(id.groupJid)).participants;
      const contacts = await this.prismaRepository.contact.findMany({
        where: { instanceId: this.instanceId, remoteJid: { in: participants.map((p) => p.id) } },
      });
      const parsedParticipants = participants.map((participant) => {
        const contact = contacts.find((c) => c.remoteJid === participant.id);
        return {
          ...participant,
          name: participant.name ?? contact?.pushName,
          imgUrl: participant.imgUrl ?? contact?.profilePicUrl,
        };
      });

      const usersContacts = parsedParticipants.filter((c) => c.id.includes('@s.whatsapp'));
      if (usersContacts) {
        await saveOnWhatsappCache(
          this.instanceId,
          usersContacts.map((c) => ({ remoteJid: c.id })),
        );
      }

      return { participants: parsedParticipants };
    } catch (error) {
      this.logger.error(error);
      throw new NotFoundException('No participants', error.toString());
    }
  }

  public async updateGParticipant(update: GroupUpdateParticipantDto) {
    try {
      const participants = update.participants.map((p) => createJid(p));
      if (update.action === 'remove') {
        await this.featureDependencies.turnedAway(
          update.groupJid,
          participants.map((jid) => personOf(jid)),
        );
      }
      const updateParticipants = (await this.client.groupParticipantsUpdate(
        update.groupJid,
        participants,
        update.action,
      )) as any[];

      if (update.action === 'add' && update.inviteOnAddFailure) {
        const metadata = await this.client.groupMetadata(update.groupJid).catch(() => null);

        for (const participant of updateParticipants) {
          if (participant.status !== '403') {
            continue;
          }

          const addRequest = getBinaryNodeChild(participant.content, 'add_request');
          const inviteCode = addRequest?.attrs?.code;
          const inviteExpiration = addRequest?.attrs?.expiration;

          if (!inviteCode || !inviteExpiration) {
            participant.invite = {
              sent: false,
              reason: 'missing_add_request',
            };
            continue;
          }

          try {
            await this.sendGroupInviteV4({
              groupJid: update.groupJid,
              recipientJid: participant.jid,
              inviteCode,
              inviteExpiration,
              groupName: metadata?.subject ?? '',
              caption: update.inviteCaption,
            });

            participant.invite = {
              sent: true,
              code: inviteCode,
              expiration: inviteExpiration,
            };
          } catch (error) {
            this.logger.error([
              'Failed to send WhatsApp group invite',
              {
                groupJid: update.groupJid,
                participantJid: participant.jid,
                error: error?.message ?? error?.toString(),
                stack: error?.stack,
              },
            ]);

            participant.invite = {
              sent: false,
              reason: 'send_failed',
            };
          }
        }
      }

      return { updateParticipants: updateParticipants };
    } catch (error) {
      throw new BadRequestException('Error updating participants', error.toString());
    }
  }

  private async sendGroupInviteV4(data: {
    groupJid: string;
    recipientJid: string;
    inviteCode: string;
    inviteExpiration: string | number;
    groupName: string;
    caption?: string;
  }) {
    await this.sendMessageWithTyping(data.recipientJid, {
      groupInviteMessage: {
        groupJid: data.groupJid,
        inviteCode: data.inviteCode,
        inviteExpiration: Number(data.inviteExpiration),
        groupName: data.groupName,
        caption: data.caption ?? 'You have been invited to join this WhatsApp group.',
      },
    });
  }

  public async updateGSetting(update: GroupUpdateSettingDto) {
    try {
      const updateSetting = await this.client.groupSettingUpdate(update.groupJid, update.action);
      return { updateSetting: updateSetting };
    } catch (error) {
      throw new BadRequestException('Error updating setting', error.toString());
    }
  }

  public async updateMemberAddMode(update: GroupUpdateMemberAddModeDto) {
    try {
      await this.client.groupMemberAddMode(update.groupJid, update.mode);
      return { update: 'success', mode: update.mode };
    } catch (error) {
      throw new BadRequestException('Error updating member add mode', error.toString());
    }
  }

  public async toggleEphemeral(update: GroupToggleEphemeralDto) {
    try {
      await this.client.groupToggleEphemeral(update.groupJid, update.expiration);
      return { success: true };
    } catch (error) {
      throw new BadRequestException('Error updating setting', error.toString());
    }
  }

  public async leaveGroup(id: GroupJid) {
    try {
      await this.client.groupLeave(id.groupJid);
      await groupMetadataCache.delete(this.groupKey(id.groupJid)).catch((error) => this.logger.error(error));
      return { groupJid: id.groupJid, leave: true };
    } catch (error) {
      throw new BadRequestException('Unable to leave the group', error.toString());
    }
  }

  public async templateMessage() {
    throw new Error('Method not available in the Baileys service');
  }

  private deserializeMessageBuffers(obj: any): any {
    if (obj === null || obj === undefined) {
      return obj;
    }

    if (typeof obj === 'object' && !Array.isArray(obj) && !Buffer.isBuffer(obj)) {
      const keys = Object.keys(obj);
      const isIndexedObject = keys.every((key) => !isNaN(Number(key)));

      if (isIndexedObject && keys.length > 0) {
        const values = keys.sort((a, b) => Number(a) - Number(b)).map((key) => obj[key]);
        return new Uint8Array(values);
      }
    }

    // Is Buffer?, converter to Uint8Array
    if (Buffer.isBuffer(obj)) {
      return new Uint8Array(obj);
    }

    // Process arrays recursively
    if (Array.isArray(obj)) {
      return obj.map((item) => this.deserializeMessageBuffers(item));
    }

    // Process objects recursively
    if (typeof obj === 'object') {
      const converted: any = {};
      for (const key in obj) {
        if (Object.prototype.hasOwnProperty.call(obj, key)) {
          converted[key] = this.deserializeMessageBuffers(obj[key]);
        }
      }
      return converted;
    }

    return obj;
  }

  // Saves a history batch in one query; if the batch is refused, saves it message by message so one bad
  // message costs only itself. Only an unavailable database stops attempts for the remaining valid rows.
  // Returns how many messages could not be saved.
  private async saveHistoryMessages(messagesRaw: any[], savedIds?: Set<string>): Promise<number> {
    if (!messagesRaw.length) return 0;
    try {
      await this.insertHistory(messagesRaw, true);
      if (savedIds) messagesRaw.forEach((message) => savedIds.add(message.key.id));
      return 0;
    } catch (error) {
      // Only a database that is down gives up the batch here. Running out of time or pool connections (P1008,
      // P2024) may come from the size of the batch, and WhatsApp does not send the history again: try one by one.
      if (isDatabaseDown(error)) {
        this.logger.error([
          'History sync: database unavailable, batch not saved',
          messagesRaw.length,
          shortErrorReason(error),
        ]);
        return messagesRaw.length;
      }
      this.logger.warn(['History sync: batch refused, saving one by one', messagesRaw.length, shortErrorReason(error)]);
    }

    // A timeout may have happened after the database committed the batch.
    const committed = await this.retryStorage(() =>
      this.storedIds(messagesRaw.map((message) => message?.key?.id).filter(Boolean)),
    );
    let failed = 0;
    let failedInARow = 0;
    for (let index = 0; index < messagesRaw.length; index++) {
      const messageRaw = messagesRaw[index];
      if (messageRaw?.key?.id && committed.has(messageRaw.key.id)) {
        savedIds?.add(messageRaw.key.id);
        continue;
      }
      // After repeated failures, avoid querying rows known to violate the required messageType column.
      if (failedInARow >= HISTORY_MAX_FAILURES_IN_A_ROW && messageRaw?.messageType == null) {
        failed++;
        continue;
      }
      try {
        await this.insertHistory([messageRaw], false);
        savedIds?.add(messageRaw.key.id);
        failedInARow = 0;
      } catch (error) {
        failed++;
        failedInARow++;
        if (failed <= HISTORY_FAILURES_LOGGED) {
          this.logger.error(['History sync: message not saved', messageRaw?.key?.id, shortErrorReason(error)]);
        }
        if (isDatabaseUnavailable(error)) {
          const rest = messagesRaw.length - index - 1;
          this.logger.error(['History sync: gave up on the rest of the batch', rest, shortErrorReason(error)]);
          return failed + rest;
        }
      }
    }
    if (failed > HISTORY_FAILURES_LOGGED) this.logger.error(['History sync: messages not saved in this batch', failed]);
    return failed;
  }

  /** Copies the context of the content into the one of the message, whose own fields win. */
  private liftContext(messageRaw: any, content: any) {
    const context = withoutPreviewImages(content?.contextInfo);
    if (context) messageRaw.contextInfo = { ...context, ...messageRaw.contextInfo };
  }

  private prepareMessage(message: WAMessage): Message {
    const keyAny = message.key as any;

    const content = unwrapEphemeral(message.message);

    const messageRaw: any = {
      key: {
        ...message.key,
        remoteJid: keyAny.remoteJid?.split(':', 1)[0],
        participant: keyAny.participant?.split(':', 1)[0],
      },
      pushName:
        message.pushName ||
        (message.key.fromMe
          ? 'Você'
          : message?.participant || (message.key?.participant ? message.key.participant.split('@')[0] : null)),
      message: this.deserializeMessageBuffers({ ...content }),
      // Without a fallback, one message of a type Baileys does not name makes Prisma reject the whole
      // history batch it came in (up to 5000 messages), as Evolution API 2.3.7 did not.
      messageType: getContentType(content) || 'unknown',
      messageTimestamp: Long.isLong(message.messageTimestamp)
        ? message.messageTimestamp.toNumber()
        : (message.messageTimestamp as number),
      source: getDevice(keyAny.id),
      instanceId: this.instanceId,
      status: status[message.status],
      contextInfo: this.deserializeMessageBuffers(content?.messageContextInfo ?? message.message?.messageContextInfo),
    };

    if (!messageRaw.status && message.key.fromMe === false) {
      messageRaw.status = status[3]; // DELIVERED MESSAGE
    }

    if (messageRaw.message.extendedTextMessage) {
      // The text envelope is dropped below: its quote, mentions, forward mark and ad origin move up here.
      this.liftContext(messageRaw, messageRaw.message.extendedTextMessage);
      messageRaw.messageType = 'conversation';
      messageRaw.message.conversation = messageRaw.message.extendedTextMessage.text;
      delete messageRaw.message.extendedTextMessage;
    }

    if (messageRaw.message.documentWithCaptionMessage?.message?.documentMessage) {
      messageRaw.messageType = 'documentMessage';
      messageRaw.message.documentMessage = messageRaw.message.documentWithCaptionMessage.message.documentMessage;
      delete messageRaw.message.documentWithCaptionMessage;
    }

    // Photos, audios and the rest keep their own context too: 2.3.7 repeated it here, and programs read it here.
    this.liftContext(messageRaw, messageRaw.message[messageRaw.messageType]);

    const quotedMessage = messageRaw?.contextInfo?.quotedMessage;
    if (quotedMessage) {
      if (quotedMessage.extendedTextMessage) {
        quotedMessage.conversation = quotedMessage.extendedTextMessage.text;
        delete quotedMessage.extendedTextMessage;
      }

      if (quotedMessage.documentWithCaptionMessage?.message?.documentMessage) {
        quotedMessage.documentMessage = quotedMessage.documentWithCaptionMessage.message.documentMessage;
        delete quotedMessage.documentWithCaptionMessage;
      }
    }

    if (isJidNewsletter(message.key.remoteJid) && message.key.fromMe) {
      messageRaw.status = status[3]; // DELIVERED MESSAGE TO NEWSLETTER CHANNEL
    }

    return messageRaw;
  }

  private async syncChatwootLostMessages() {
    if (!this.configService.get<Chatwoot>('CHATWOOT').ENABLED || !this.localChatwoot?.enabled) return;

    const stops = this.stops;
    const chatwootConfig = await this.findChatwoot();
    if (stops !== this.stops) return;

    const prepare = (message: any) => this.prepareMessage(message);
    const sync = async () => {
      // Two at once would export the same messages twice.
      const since = Date.now();
      if (this.lostMessagesSince && since - this.lostMessagesSince < LOST_MESSAGES_LIMIT_MS) return;
      if (this.lostMessagesSince) this.logger.warn('Chatwoot lost messages: the previous import did not finish');
      this.lostMessagesSince = since;
      try {
        await this.chatwootService.syncLostMessages({ instanceName: this.instance.name }, chatwootConfig, prepare);
      } finally {
        if (this.lostMessagesSince === since) this.lostMessagesSince = undefined;
      }
    };
    void this.attempt('Chatwoot lost messages', sync);

    // One per instance: every connection schedules it again.
    void this.lostMessagesTask?.destroy();
    this.lostMessagesTask = cron.schedule('0,30 * * * *', () => this.attempt('Chatwoot lost messages', sync));
  }

  private async updateMessagesReadedByTimestamp(remoteJid: string, timestamp?: number): Promise<number> {
    if (timestamp === undefined || timestamp === null) return 0;

    const provider = this.configService.get<Database>('DATABASE').PROVIDER;
    let result: number;

    if (provider === 'mysql') {
      // MySQL version
      result = await this.prismaRepository.$executeRaw`
        UPDATE Message
        SET status = ${status[4]}
        WHERE instanceId = ${this.instanceId}
        AND ${mysqlKeyIs('remoteJid', remoteJid)}
        AND JSON_UNQUOTE(JSON_EXTRACT(\`key\`, '$.fromMe')) = 'false'
        AND messageTimestamp <= ${timestamp}
        AND (status IS NULL OR status = ${status[3]})
      `;
    } else {
      // PostgreSQL version
      result = await this.prismaRepository.$executeRaw`
        UPDATE ${postgresTable('Message')}
        SET "status" = ${status[4]}
        WHERE "instanceId" = ${this.instanceId}
        AND "key"->>'remoteJid' = ${remoteJid}
        AND ("key"->>'fromMe')::boolean = false
        AND "messageTimestamp" <= ${timestamp}
        AND ("status" IS NULL OR "status" = ${status[3]})
      `;
    }

    if (result) {
      if (result > 0) {
        await this.updateChatUnreadMessages(remoteJid);
      }

      return result;
    }

    return 0;
  }

  private async countUnreadMessages(remoteJid: string): Promise<number> {
    const provider = this.configService.get<Database>('DATABASE').PROVIDER;

    const rows: any[] =
      provider === 'mysql'
        ? await this.prismaRepository.$queryRaw`
            SELECT COUNT(*) as count FROM Message
            WHERE instanceId = ${this.instanceId}
            AND ${mysqlKeyIs('remoteJid', remoteJid)}
            AND JSON_UNQUOTE(JSON_EXTRACT(\`key\`, '$.fromMe')) = 'false'
            AND status = ${status[3]}
          `
        : await this.prismaRepository.$queryRaw`
            SELECT COUNT(*)::int as count FROM ${postgresTable('Message')}
            WHERE "instanceId" = ${this.instanceId}
            AND "key"->>'remoteJid' = ${remoteJid}
            AND ("key"->>'fromMe')::boolean = false
            AND "status" = ${status[3]}
          `;
    return Number(rows[0]?.count) || 0;
  }

  private async updateChatUnreadMessages(remoteJid: string): Promise<number> {
    const [chat, unreadMessages] = await Promise.all([
      this.prismaRepository.chat.findFirst({ where: { instanceId: this.instanceId, remoteJid } }),
      this.countUnreadMessages(remoteJid),
    ]);

    if (chat && chat.unreadMessages !== unreadMessages) {
      await this.prismaRepository.chat.update({ where: { id: chat.id }, data: { unreadMessages } });
    }

    return unreadMessages;
  }

  /** The chat of a phone can be stored under its LID. */
  private async chatAddresses(remoteJid: string): Promise<string[]> {
    if (!isPnUser(remoteJid)) return [remoteJid];
    const lid = await this.attempt('LID of a phone', () =>
      this.client.signalRepository.lidMapping.getLIDForPN(remoteJid),
    );
    return lid ? [remoteJid, jidNormalizedUser(lid)] : [remoteJid];
  }

  /** Answering a chat reads it, as when the answer is written on the phone. */
  private async noteAnswered({ key, messageTimestamp }: { key: WAMessageKey; messageTimestamp: number }) {
    if (isJidBroadcast(key.remoteJid)) return;
    for (const remoteJid of await this.chatAddresses(key.remoteJid)) {
      const chat = await this.prismaRepository.chat.findFirst({ where: { instanceId: this.instanceId, remoteJid } });
      if (chat?.unreadMessages || (await this.countUnreadMessages(remoteJid))) {
        await this.announceUnread(remoteJid, messageTimestamp);
      }
    }
  }

  /** In the queue of the events: a message can be read before its row is stored. */
  private afterEvents(step: string, run: () => Promise<unknown>) {
    this.eventProcessingQueue = this.eventProcessingQueue.then(
      async () => void (await this.attempt(step, () => this.retryStorage(run))),
    );
  }

  /** Our account read these messages: they and the ones before them stop being unread. */
  private async noteRead(keys: WAMessageKey[]) {
    const readChats = new Map<string, number>();
    const stores = this.configService.get<Database>('DATABASE').SAVE_DATA.NEW_MESSAGE;
    for (const key of keys) {
      const { id, remoteJid } = key;
      const stored = await this.findInChat(id, key);
      // New messages have no row, so its time is unknown: it is later than any row, which can only be of the history.
      if (!stored && !stores) {
        for (const chat of await this.chatAddresses(remoteJid)) readChats.set(chat, Math.floor(Date.now() / 1000));
      }
      if (!stored || stored.key.fromMe) continue;
      const chat = stored.key.remoteJid;
      readChats.set(chat, Math.max(Number(stored.messageTimestamp), readChats.get(chat) ?? 0));
    }
    for (const [chat, readUntil] of readChats) await this.announceUnread(chat, readUntil);
  }

  /** Our account read the chat up to `readUntil`, or a message of it was deleted. */
  private async announceUnread(remoteJid: string, readUntil: number) {
    if (readUntil) await this.updateMessagesReadedByTimestamp(remoteJid, readUntil);
    const unreadMessages = await this.updateChatUnreadMessages(remoteJid);

    const chat = await this.prismaRepository.chat.findFirst({ where: { instanceId: this.instanceId, remoteJid } });
    if (chat) this.sendDataWebhook(Events.CHATS_UPSERT, [{ remoteJid, instanceId: this.instanceId, unreadMessages }]);
  }

  private async addLabel(labelId: string, instanceId: string, chatId: string) {
    const id = cuid();
    const provider = this.configService.get<Database>('DATABASE').PROVIDER;

    if (provider === 'mysql') {
      // MySQL version - use INSERT ... ON DUPLICATE KEY UPDATE
      await this.prismaRepository.$executeRawUnsafe(
        `INSERT INTO Chat (id, instanceId, remoteJid, labels, createdAt, updatedAt)
         VALUES (?, ?, ?, JSON_ARRAY(?), NOW(), NOW())
         ON DUPLICATE KEY UPDATE
           labels = IF(
             JSON_CONTAINS(COALESCE(labels, JSON_ARRAY()), JSON_QUOTE(?)),
             labels,
             JSON_ARRAY_APPEND(COALESCE(labels, JSON_ARRAY()), '$', ?)
           ),
           updatedAt = NOW()`,
        id,
        instanceId,
        chatId,
        labelId,
        labelId,
        labelId,
      );
    } else {
      // PostgreSQL version
      await this.prismaRepository.$executeRawUnsafe(
        `INSERT INTO ${postgresTable('Chat').sql} ("id", "instanceId", "remoteJid", "labels", "createdAt", "updatedAt")
         VALUES ($4, $2, $3, to_jsonb(ARRAY[$1]::text[]), NOW(), NOW()) ON CONFLICT ("instanceId", "remoteJid")
       DO
        UPDATE
            SET "labels" = (
            SELECT to_jsonb(array_agg(DISTINCT elem))
            FROM (
            SELECT jsonb_array_elements_text("Chat"."labels") AS elem
            UNION
            SELECT $1::text AS elem
            ) sub
            ),
            "updatedAt" = NOW();`,
        labelId,
        instanceId,
        chatId,
        id,
      );
    }
  }

  private async removeLabel(labelId: string, instanceId: string, chatId: string) {
    const id = cuid();
    const provider = this.configService.get<Database>('DATABASE').PROVIDER;

    if (provider === 'mysql') {
      // MySQL version - use INSERT ... ON DUPLICATE KEY UPDATE
      await this.prismaRepository.$executeRawUnsafe(
        `INSERT INTO Chat (id, instanceId, remoteJid, labels, createdAt, updatedAt)
         VALUES (?, ?, ?, JSON_ARRAY(), NOW(), NOW())
         ON DUPLICATE KEY UPDATE
           labels = IF(
             JSON_CONTAINS(COALESCE(labels, JSON_ARRAY()), JSON_QUOTE(?)),
             JSON_REMOVE(labels, JSON_UNQUOTE(JSON_SEARCH(labels, 'one', ?, '!'))),
             COALESCE(labels, JSON_ARRAY())
           ),
           updatedAt = NOW()`,
        id,
        instanceId,
        chatId,
        labelId,
        labelId.replace(/[!%_]/g, '!$&'),
      );
    } else {
      // PostgreSQL version
      await this.prismaRepository.$executeRawUnsafe(
        `INSERT INTO ${postgresTable('Chat').sql} ("id", "instanceId", "remoteJid", "labels", "createdAt", "updatedAt")
         VALUES ($4, $2, $3, '[]'::jsonb, NOW(), NOW()) ON CONFLICT ("instanceId", "remoteJid")
       DO
        UPDATE
            SET "labels" = COALESCE (
            (
            SELECT jsonb_agg(elem)
            FROM jsonb_array_elements_text("Chat"."labels") AS elem
            WHERE elem <> $1
            ),
            '[]'::jsonb
            ),
            "updatedAt" = NOW();`,
        labelId,
        instanceId,
        chatId,
        id,
      );
    }
  }

  public async baileysOnWhatsapp(jid: string) {
    const response = await this.client.onWhatsApp(jid);

    return response;
  }

  public async baileysProfilePictureUrl(jid: string, type: 'image' | 'preview', timeoutMs: number) {
    const response = await this.client.profilePictureUrl(jid, type, timeoutMs);

    return response;
  }

  public async baileysAssertSessions(jids: string[]) {
    const response = await this.client.assertSessions(jids);

    return response;
  }

  public async baileysCreateParticipantNodes(jids: string[], message: proto.IMessage, extraAttrs: any) {
    const response = await this.client.createParticipantNodes(jids, message, extraAttrs);

    const convertedResponse = {
      ...response,
      nodes: response.nodes.map((node: any) => ({
        ...node,
        content: node.content?.map((c: any) => ({
          ...c,
          content: c.content instanceof Uint8Array ? Buffer.from(c.content).toString('base64') : c.content,
        })),
      })),
    };

    return convertedResponse;
  }

  public async baileysSendNode(stanza: any) {
    const response = await this.client.sendNode(stanza);

    return response;
  }

  public async baileysGetUSyncDevices(jids: string[], useCache: boolean, ignoreZeroDevices: boolean) {
    const response = await this.client.getUSyncDevices(jids, useCache, ignoreZeroDevices);

    return response;
  }

  public async baileysGenerateMessageTag() {
    const response = await this.client.generateMessageTag();

    return response;
  }

  public async baileysSignalRepositoryDecryptMessage(jid: string, type: 'pkmsg' | 'msg', ciphertext: string) {
    try {
      const ciphertextBuffer = Buffer.from(ciphertext, 'base64');

      const response = await this.client.signalRepository.decryptMessage({ jid, type, ciphertext: ciphertextBuffer });

      return response instanceof Uint8Array ? Buffer.from(response).toString('base64') : response;
    } catch (error) {
      this.logger.error('Error decrypting message:');
      this.logger.error(error);
      throw error;
    }
  }

  public async baileysGetAuthState() {
    const response = { me: this.client.authState.creds.me, account: this.client.authState.creds.account };

    return response;
  }

  //Business Controller
  public async fetchCatalog(instanceName: string, data: getCollectionsDto) {
    const limit = data.limit || 10;
    const { info, isBusiness } = await this.fetchBusinessOwner(data.number);

    const catalog: Product[] = [];
    let hasMore = false;
    let catalogError: WhatsAppFailure | undefined;
    const deadline = Date.now() + CATALOG_TIMEOUT_MS;
    try {
      let cursor: string | undefined = null;
      for (let page = 0; page < 5; page++) {
        const { products, nextPageCursor } = await answeredInTime(
          this.getCatalog({ jid: info.jid, limit, cursor }),
          deadline - Date.now(),
        );
        catalog.push(...(products ?? []));

        hasMore = catalogHasMore(nextPageCursor);
        if (!hasMore) break;
        cursor = nextPageCursor;
      }
    } catch (error) {
      this.logger.error(['Error fetching catalog', shortErrorReason(error)]);
      catalogError = catalogFailure(error);
    }

    return {
      wuid: info.jid,
      numberExists: info.exists,
      isBusiness,
      catalogLength: catalog.length,
      catalog,
      ...(hasMore ? { hasMore } : {}),
      ...(catalogError ? { catalogError } : {}),
    };
  }

  // Whether an account is Business comes from its profile alone; a catalog that fails says nothing about it.
  private async fetchBusinessOwner(number?: string) {
    const jid = number ? createJid(number) : this.client?.user?.id;
    const [info] = await this.whatsappNumber({ numbers: [jid] }).catch((error) =>
      throwWhatsAppError('Error checking the number', error),
    );

    if (!info?.exists) {
      throw new BadRequestException(info);
    }

    const { isBusiness } = await this.fetchBusinessProfile(info.jid);
    return { info, isBusiness };
  }

  public async getCatalog({
    jid,
    limit,
    cursor,
  }: GetCatalogOptions): Promise<{ products: Product[]; nextPageCursor: string | undefined }> {
    const catalog = await this.client.getCatalog({ jid: jid ? createJid(jid) : this.instance.wuid, limit, cursor });

    return catalog ?? { products: undefined, nextPageCursor: undefined };
  }

  public async fetchCollections(instanceName: string, data: getCollectionsDto) {
    const limit = data.limit <= 20 ? data.limit : 20; //(tem esse limite, não sei porque)
    const { info, isBusiness } = await this.fetchBusinessOwner(data.number);

    let collections: CatalogCollection[] = [];
    let collectionsError: WhatsAppFailure | undefined;
    try {
      collections = await answeredInTime(this.getCollections(info.jid, limit), CATALOG_TIMEOUT_MS);
    } catch (error) {
      this.logger.error(['Error fetching collections', shortErrorReason(error)]);
      collectionsError = catalogFailure(error);
    }

    return {
      wuid: info.jid,
      name: info.name,
      numberExists: info.exists,
      isBusiness,
      collectionsLength: collections?.length,
      collections,
      ...(collectionsError ? { collectionsError } : {}),
    };
  }

  public async getCollections(jid?: string | undefined, limit?: number): Promise<CatalogCollection[]> {
    const result = await this.client.getCollections(jid ? createJid(jid) : this.instance.wuid, limit);

    return result ? result.collections : [{ id: undefined, name: undefined, products: [], status: undefined }];
  }

  public async fetchMessages(query: Query<Message>) {
    const keyFilters = query?.where?.key as ExtendedIMessageKey;
    const ofId = keyFilters?.id ? await this.ofId(keyFilters.id) : {};

    const timestampFilter = {};
    if (query?.where?.messageTimestamp) {
      if (query.where.messageTimestamp['gte'] && query.where.messageTimestamp['lte']) {
        timestampFilter['messageTimestamp'] = {
          gte: Math.floor(new Date(query.where.messageTimestamp['gte']).getTime() / 1000),
          lte: Math.floor(new Date(query.where.messageTimestamp['lte']).getTime() / 1000),
        };
      }
    }

    const count = await this.prismaRepository.message.count({
      where: {
        instanceId: this.instanceId,
        id: query?.where?.id,
        source: query?.where?.source,
        messageType: query?.where?.messageType,
        ...timestampFilter,
        AND: [
          ofId,
          keyFilters?.fromMe != null ? { key: { path: jsonPath('fromMe'), equals: keyFilters?.fromMe } } : {},
          keyFilters?.participant ? { key: { path: jsonPath('participant'), equals: keyFilters?.participant } } : {},
          {
            OR: [
              keyFilters?.remoteJid ? { key: { path: jsonPath('remoteJid'), equals: keyFilters?.remoteJid } } : {},
              keyFilters?.remoteJidAlt
                ? { key: { path: jsonPath('remoteJidAlt'), equals: keyFilters?.remoteJidAlt } }
                : {},
            ],
          },
        ],
      },
    });

    if (!query?.offset) {
      query.offset = 50;
    }

    if (!query?.page) {
      query.page = 1;
    }

    const messages = await this.prismaRepository.message.findMany({
      where: {
        instanceId: this.instanceId,
        id: query?.where?.id,
        source: query?.where?.source,
        messageType: query?.where?.messageType,
        ...timestampFilter,
        AND: [
          ofId,
          keyFilters?.fromMe != null ? { key: { path: jsonPath('fromMe'), equals: keyFilters?.fromMe } } : {},
          keyFilters?.participant ? { key: { path: jsonPath('participant'), equals: keyFilters?.participant } } : {},
          {
            OR: [
              keyFilters?.remoteJid ? { key: { path: jsonPath('remoteJid'), equals: keyFilters?.remoteJid } } : {},
              keyFilters?.remoteJidAlt
                ? { key: { path: jsonPath('remoteJidAlt'), equals: keyFilters?.remoteJidAlt } }
                : {},
            ],
          },
        ],
      },
      // It is in seconds: without the id, messages of the same second change places from one page to the next.
      orderBy: [{ messageTimestamp: 'desc' }, { id: 'desc' }],
      skip: query.offset * (query?.page === 1 ? 0 : (query?.page as number) - 1),
      take: query.offset,
      select: {
        id: true,
        key: true,
        pushName: true,
        messageType: true,
        message: true,
        messageTimestamp: true,
        instanceId: true,
        source: true,
        contextInfo: true,
        MessageUpdate: { select: { status: true } },
      },
    });

    const formattedMessages = messages.map((message) => {
      const messageKey = message.key as { fromMe: boolean; remoteJid: string; id: string; participant?: string };

      if (!message.pushName) {
        if (messageKey.fromMe) {
          message.pushName = 'Você';
        } else if (messageKey.participant) {
          // Never contextInfo.participant: that is who wrote the quoted message, not who sent this one.
          message.pushName = messageKey.participant.split('@')[0];
        }
      }

      return message;
    });

    return {
      messages: {
        total: count,
        pages: Math.ceil(count / query.offset),
        currentPage: query.page,
        records: formattedMessages,
      },
    };
  }

  public async baileysDecryptPollVote(pollCreationMessageKey: proto.IMessageKey) {
    try {
      this.logger.verbose('Starting poll vote decryption process');

      // Buscar a mensagem de criação da enquete
      const pollCreationMessage = (await this.getMessage(pollCreationMessageKey, true)) as proto.IWebMessageInfo;

      if (!pollCreationMessage) {
        throw new NotFoundException('Poll creation message not found');
      }

      // Extrair opções da enquete
      const pollOptions =
        (pollCreationMessage.message as any)?.pollCreationMessage?.options ||
        (pollCreationMessage.message as any)?.pollCreationMessageV3?.options ||
        [];

      if (!pollOptions || pollOptions.length === 0) {
        throw new NotFoundException('Poll options not found');
      }

      // Recuperar chave de criptografia
      const pollMessageSecret = (await this.getMessage(pollCreationMessageKey)) as any;
      let pollEncKey = pollMessageSecret?.messageContextInfo?.messageSecret;

      if (!pollEncKey) {
        throw new NotFoundException('Poll encryption key not found');
      }

      // Normalizar chave de criptografia
      if (typeof pollEncKey === 'string') {
        pollEncKey = Buffer.from(pollEncKey, 'base64');
      } else if (pollEncKey?.type === 'Buffer' && Array.isArray(pollEncKey.data)) {
        pollEncKey = Buffer.from(pollEncKey.data);
      }

      if (Buffer.isBuffer(pollEncKey) && pollEncKey.length === 44) {
        pollEncKey = Buffer.from(pollEncKey.toString('utf8'), 'base64');
      }

      // Buscar todas as mensagens de atualização de votos
      const allPollUpdateMessages = await this.prismaRepository.message.findMany({
        where: {
          instanceId: this.instanceId,
          messageType: 'pollUpdateMessage',
        },
        select: {
          id: true,
          key: true,
          message: true,
          messageTimestamp: true,
        },
      });

      this.logger.verbose(`Found ${allPollUpdateMessages.length} pollUpdateMessage messages in database`);

      // Filtrar apenas mensagens relacionadas a esta enquete específica
      const pollUpdateMessages = allPollUpdateMessages.filter((msg) => {
        const pollUpdate = (msg.message as any)?.pollUpdateMessage;
        if (!pollUpdate) return false;

        const creationKey = pollUpdate.pollCreationMessageKey;
        if (!creationKey) return false;

        return (
          creationKey.id === pollCreationMessageKey.id &&
          jidNormalizedUser(creationKey.remoteJid || '') === jidNormalizedUser(pollCreationMessageKey.remoteJid || '')
        );
      });

      this.logger.verbose(`Filtered to ${pollUpdateMessages.length} matching poll update messages`);

      // Preparar candidatos de JID para descriptografia
      const creatorCandidates = [
        this.instance.wuid,
        this.client.user?.lid,
        pollCreationMessage.key.participant,
        (pollCreationMessage.key as any).participantAlt,
        pollCreationMessage.key.remoteJid,
        (pollCreationMessage.key as any).remoteJidAlt,
      ].filter(Boolean);

      const uniqueCreators = [...new Set(creatorCandidates.map((id) => jidNormalizedUser(id)))];

      // Processar votos
      const votesByUser = new Map<string, { timestamp: number; selectedOptions: string[]; voterJid: string }>();

      this.logger.verbose(`Processing ${pollUpdateMessages.length} poll update messages for decryption`);

      for (const pollUpdateMsg of pollUpdateMessages) {
        const pollVote = (pollUpdateMsg.message as any)?.pollUpdateMessage?.vote;
        if (!pollVote) continue;

        const key = pollUpdateMsg.key as any;
        const voterCandidates = [
          this.instance.wuid,
          this.client.user?.lid,
          key.participant,
          key.participantAlt,
          key.remoteJidAlt,
          key.remoteJid,
        ].filter(Boolean);

        const uniqueVoters = [...new Set(voterCandidates.map((id) => jidNormalizedUser(id)))];

        let selectedOptionNames: string[] = [];
        let successfulVoterJid: string | undefined;

        // Verificar se o voto já está descriptografado
        if (pollVote.selectedOptions && Array.isArray(pollVote.selectedOptions)) {
          const selectedOptions = pollVote.selectedOptions;
          this.logger.verbose('Vote already has selectedOptions, checking format');

          // Verificar se são strings (já descriptografado) ou buffers (precisa descriptografar)
          if (selectedOptions.length > 0 && typeof selectedOptions[0] === 'string') {
            // Já está descriptografado como nomes de opções
            selectedOptionNames = selectedOptions;
            successfulVoterJid = uniqueVoters[0];
            this.logger.verbose(
              `Using already decrypted vote: voter=${successfulVoterJid}, options=${selectedOptionNames.join(',')}`,
            );
          } else {
            // Está como hash, precisa converter para nomes
            selectedOptionNames = pollOptions
              .filter((option: any) => {
                const hash = createHash('sha256').update(option.optionName).digest();
                return selectedOptions.some((selected: any) => {
                  if (Buffer.isBuffer(selected)) {
                    return Buffer.compare(selected, hash) === 0;
                  }
                  return false;
                });
              })
              .map((option: any) => option.optionName);
            successfulVoterJid = uniqueVoters[0];
          }
        } else if (pollVote.encPayload && pollEncKey) {
          // Tentar descriptografar
          let decryptedVote: any = null;

          for (const creator of uniqueCreators) {
            for (const voter of uniqueVoters) {
              try {
                decryptedVote = decryptPollVote(pollVote, {
                  pollCreatorJid: creator,
                  pollMsgId: pollCreationMessage.key.id,
                  pollEncKey,
                  voterJid: voter,
                } as any);

                if (decryptedVote) {
                  successfulVoterJid = voter;
                  break;
                }
              } catch {
                // Continue tentando outras combinações
              }
            }
            if (decryptedVote) break;
          }

          if (decryptedVote && decryptedVote.selectedOptions) {
            // Converter hashes para nomes de opções
            selectedOptionNames = pollOptions
              .filter((option: any) => {
                const hash = createHash('sha256').update(option.optionName).digest();
                return decryptedVote.selectedOptions.some((selected: any) => {
                  if (Buffer.isBuffer(selected)) {
                    return Buffer.compare(selected, hash) === 0;
                  }
                  return false;
                });
              })
              .map((option: any) => option.optionName);

            this.logger.verbose(
              `Successfully decrypted vote for voter: ${successfulVoterJid}, creator: ${uniqueCreators[0]}`,
            );
          } else {
            this.logger.warn(`Failed to decrypt vote. Last error: Could not decrypt with any combination`);
            continue;
          }
        } else {
          this.logger.warn('Vote has no encPayload and no selectedOptions, skipping');
          continue;
        }

        if (selectedOptionNames.length > 0 && successfulVoterJid) {
          const normalizedVoterJid = jidNormalizedUser(successfulVoterJid);
          const existingVote = votesByUser.get(normalizedVoterJid);

          // Manter apenas o voto mais recente de cada usuário
          if (!existingVote || pollUpdateMsg.messageTimestamp > existingVote.timestamp) {
            votesByUser.set(normalizedVoterJid, {
              timestamp: pollUpdateMsg.messageTimestamp,
              selectedOptions: selectedOptionNames,
              voterJid: successfulVoterJid,
            });
          }
        }
      }

      // Agrupar votos por opção
      const results: Record<string, { votes: number; voters: string[] }> = {};

      // Inicializar todas as opções com zero votos
      pollOptions.forEach((option: any) => {
        results[option.optionName] = {
          votes: 0,
          voters: [],
        };
      });

      // Agregar votos
      votesByUser.forEach((voteData) => {
        voteData.selectedOptions.forEach((optionName) => {
          if (results[optionName]) {
            results[optionName].votes++;
            if (!results[optionName].voters.includes(voteData.voterJid)) {
              results[optionName].voters.push(voteData.voterJid);
            }
          }
        });
      });

      // Obter nome da enquete
      const pollName =
        (pollCreationMessage.message as any)?.pollCreationMessage?.name ||
        (pollCreationMessage.message as any)?.pollCreationMessageV3?.name ||
        'Enquete sem nome';

      // Calcular total de votos únicos
      const totalVotes = votesByUser.size;

      return {
        poll: {
          name: pollName,
          totalVotes,
          results,
        },
      };
    } catch (error) {
      this.logger.error(`Error decrypting poll votes: ${error}`);
      throw new InternalServerErrorException('Error decrypting poll votes', error.toString());
    }
  }

  public async fetchChannels(query: Query<Contact>) {
    const page = Number((query as any)?.page ?? 1);
    const limit = Number((query as any)?.limit ?? (query as any)?.rows ?? 50);
    const skip = (page - 1) * limit;

    const messages = await this.prismaRepository.message.findMany({
      where: {
        instanceId: this.instanceId,
        AND: [{ key: { path: jsonPath('remoteJid'), not: null } }],
      },
      orderBy: [{ messageTimestamp: 'desc' }, { id: 'desc' }],
      select: {
        key: true,
        messageTimestamp: true,
      },
    });

    const channelMap = new Map<string, { remoteJid: string; pushName: undefined; lastMessageTimestamp: number }>();

    for (const msg of messages) {
      const key = msg.key as any;
      const remoteJid = key?.remoteJid as string | undefined;
      if (!remoteJid || !isJidNewsletter(remoteJid)) continue;

      if (!channelMap.has(remoteJid)) {
        channelMap.set(remoteJid, {
          remoteJid,
          pushName: undefined, // Push name is never stored for channels, so we set it as undefined
          lastMessageTimestamp: msg.messageTimestamp,
        });
      }
    }

    const allChannels = Array.from(channelMap.values());

    const total = allChannels.length;
    const pages = Math.ceil(total / limit);
    const records = allChannels.slice(skip, skip + limit);

    return {
      total,
      pages,
      currentPage: page,
      limit,
      records,
    };
  }
}
