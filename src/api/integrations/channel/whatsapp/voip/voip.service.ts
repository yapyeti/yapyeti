import { BadRequestException, ForbiddenException, InternalServerErrorException, NotFoundException } from '@exceptions';
import { createJid } from '@utils/createJid';
import { validate } from '@utils/schemaValidator';
import { voipConnectorSchema, voipLimitsSchema, voipSettingsSchema } from '@validate/voip.schema';
import type { BinaryNode, WASocket } from 'baileys';
import { createHash, randomUUID } from 'crypto';
import { PassThrough, Readable } from 'stream';

import { BYTES_PER_MS, VoiceOutput } from './agent-voice';
import { BridgeRecording } from './bridge-recording';
import { CallHistory, CallNotice, HistoryQuery, HistoryWrites, NOTICE_MARGIN_MS, recordOf } from './call-history';
import {
  Caller,
  CallLimits,
  CallQuota,
  CallRefusedError,
  CallSlots,
  CountedCall,
  DEFAULT_LIMITS,
  isAllowedDestination,
  isAllowedTransfer,
  isSameNumber,
  LimitsChange,
  limitsChanged,
  LimitsPermission,
  MAX_TRANSFERS_PER_CALL,
  ofCaller,
  Reservation,
  serverCallSlots,
  TransferTarget,
} from './call-limits';
import {
  CallTransfer,
  CONNECT_MS,
  DIAL_REPLY_MS,
  DIAL_RESULT_MS,
  legFailure,
  RING_SECONDS,
  transferFailure,
  TransferRefusedError,
  TransferRequested,
  TransferView,
} from './call-transfer';
import { DialStatus, Peer, TransferFailure, TransferRequest } from './connector-protocol';
import {
  assertConnectorUrl,
  assertReachable,
  ConnectorSettings,
  ConnectorTarget,
  connectorView,
  isAllowedConnectorHost,
  mergeConnector,
  openConnectorSocket,
} from './connector-target';
import { RecordingStore } from './recording-store';
import { ConnectorUnavailableError, ConnectorView, VoiceConnector } from './voice-connector';
import { VoiceRelay } from './voice-relay';
import { decodeAudioBase64, transcodeToPcm } from './voip.audio';
import {
  RelaySendStats,
  VoipAudioPlayer,
  VoipBackend,
  VoipBridgeSocket,
  VoipCall,
  VoipCallEndReason,
  VoipCallManager,
  VoipCallState,
  VoipCallStatus,
  VoipIncomingCall,
  VoipWebhookEvent,
} from './voip.types';
import { pcmDurationMs, WAV_HEADER_BYTES, WavFileWriter } from './wav';

/** WhatsApp call ids are hex; this also keeps them safe as file names. */
const CALL_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Finished calls kept for status, per instance. Their recordings stay on disk. */
const MAX_FINISHED_CALLS = 50;
/** How long the engine has to hang up before it is let go. */
const ENGINE_TIMEOUT_MS = 5_000;
/** How long recordings, notices and calls half placed have to finish when the service closes. */
const CLOSE_TIMEOUT_MS = 5_000;
/** How long the engine can take to tell of a call that was already declined. */
const REJECTED_MS = 60_000;
/** Checks that a bridge URL is a WebSocket URL; returns the reason when it is not. */
export function bridgeUrlProblem(url: string | undefined): string | undefined {
  if (!url) return 'The audio bridge is not set up: set VOIP_BRIDGE_URL';
  try {
    const { protocol } = new URL(url);
    if (protocol === 'ws:' || protocol === 'wss:') return undefined;
  } catch {
    // Reported below.
  }
  return 'VOIP_BRIDGE_URL must be a ws:// or wss:// URL';
}

/** Waits for `promise`, but no longer than `ms`. */
async function settled(promise: Promise<unknown>, ms: number): Promise<void> {
  let timer: NodeJS.Timeout;
  const timeout = new Promise((resolve) => (timer = setTimeout(resolve, ms)));
  await Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export function isValidCallId(callId: unknown): callId is string {
  return typeof callId === 'string' && CALL_ID.test(callId);
}

export function assertCallId(callId: unknown): string {
  if (!isValidCallId(callId)) throw new BadRequestException('callId is not a valid call id');
  return callId;
}

export interface VoipLogger {
  info(value: unknown): void;
  warn(value: unknown): void;
  error(value: unknown): void;
}

/** An automatic answer of the last hour. `also` is the other address of the caller, if it is known. */
type AnswerAttempt = { origin: string; also?: string; time: number };

/** `number` only if WhatsApp confirmed it. */
interface Identity {
  number?: string;
  caller: Caller;
}

type StoredConfig = Omit<VoipSettingsInput, 'connector' | 'limits'>;

/** Kept apart from the rest of the settings: the connector has the token, and the limits belong to the operator. */
interface StoredAccess {
  connector: ConnectorSettings;
  limits: Partial<CallLimits>;
  limitsPermission: Partial<LimitsPermission>;
}

interface StoredSettings {
  config: unknown;
  attempts?: unknown;
  connector?: unknown;
  limits?: unknown;
  limitsPermission?: unknown;
  calls?: unknown;
}

export interface VoipServiceOptions {
  enabled: boolean;
  /** Where recordings go; one folder per instance id. */
  recordingsDir: string;
  /** A call is hung up after this long, whatever happens. */
  maxCallSeconds: number;
  ffmpegPath: string;
  instanceId: () => string;
  instanceName?: () => string;
  /** Whether the WhatsApp session can place calls right now. */
  whatsappOpen?: () => boolean;
  loadBackend: () => Promise<VoipBackend>;
  settingsStore?: {
    read(instanceId: string): Promise<StoredSettings | null | undefined>;
    saveAttempts(instanceId: string, attempts: AnswerAttempt[]): Promise<void>;
    /** The calls of the last day. */
    saveCalls?(instanceId: string, calls: CountedCall[]): Promise<void>;
    write(instanceId: string, value: StoredConfig, access: StoredAccess): Promise<void>;
  };
  confirmedNumber?: (from: string) => Promise<string | undefined>;
  /** The address that hides the number of a phone, once WhatsApp has confirmed that both are the same person. */
  confirmedLid?: (from: string) => Promise<string | undefined>;
  /** The number of the instance: no call is transferred to it. */
  ownNumber?: () => string | undefined;
  allowAutoAnswer?: (from: string) => Promise<boolean>;
  /** May return a promise that ends when the notice was delivered. */
  emit: (event: VoipWebhookEvent, data: Record<string, unknown>) => unknown;
  logger: VoipLogger;
  /** Where the calls are kept. Without it, only the last ones are known, and until the server stops. */
  history?: ConstructorParameters<typeof CallHistory>[0]['db'];
  /** Decodes a clip to call PCM. Replaced in tests. */
  transcode?: (bytes: Buffer) => Readable;
  /** Voice connector of the instances that have none of their own (VOIP_BRIDGE_URL). */
  bridgeUrl?: string;
  /** Bearer token for `bridgeUrl` only (VOIP_BRIDGE_TOKEN). */
  bridgeToken?: string;
  /** How long a connector has to take a call (VOIP_BRIDGE_CONNECT_TIMEOUT_MS). */
  bridgeConnectTimeoutMs?: number;
  /** Hosts on the internal network that an instance may use as its connector (VOIP_CONNECTOR_ALLOWED_HOSTS). */
  connectorAllowedHosts?: string[];
  /** Calls in progress on the whole server (VOIP_MAX_CONCURRENT_CALLS). */
  maxTotalCalls?: number;
  callSlots?: CallSlots;
  /** Writes of the history at the same time, shared by all the instances. */
  historyWrites?: HistoryWrites;
  /** Agent voice kept waiting so stalls of the bridge are not heard (VOIP_BRIDGE_CUSHION_MS). 0 to adapt instead. */
  bridgeCushionMs?: number;
  /** Opens the socket of the connector. Replaced in tests. */
  openBridge?: (
    url: string,
    headers: Record<string, string>,
    trusted: boolean,
  ) => VoipBridgeSocket | Promise<VoipBridgeSocket>;
}

export interface VoipCallOptions {
  /** Record the peer and any bridge reply to WAV. Default false. */
  record?: boolean;
  /** Base64 clip played into the call as soon as it is active. */
  audio?: string;
  /** Hang up after this many seconds (capped by VOIP_MAX_CALL_SECONDS). */
  maxDurationSeconds?: number;
  /** Stream the call through the voice connector instead of playing a clip. */
  bridge?: boolean;
}

export interface VoipSettingsInput {
  autoAnswer?: boolean;
  autoAnswerMode?: 'list' | 'all';
  autoAnswerNumbers?: string[];
  autoAnswerDelayMs?: number;
  record?: boolean;
  /** Base64 clip played to callers that are answered automatically; empty string clears it. */
  audio?: string;
  /** Hand calls answered automatically to the voice connector. */
  bridge?: boolean;
  connector?: ConnectorSettings;
  limits?: Partial<CallLimits>;
}

type CallStatusView = VoipCallStatus | 'rejected' | 'missed' | 'answeredElsewhere' | 'failed';

export interface VoipCallView {
  callId: string;
  direction: 'outgoing' | 'incoming';
  peer: string;
  status: CallStatusView;
  createdAt: string;
  activeAt?: string;
  endedAt?: string;
  endReason?: VoipCallEndReason | { by: 'elsewhere' | 'missed'; reason?: string };
  error?: string;
  /** `partial`: the disk failed and the end is missing. */
  recording?: { available: boolean; bytes: number; durationMs: number; partial?: boolean };
  played: { clips: number };
  /** `partial`: it was up with another call for a while, and that part is not counted. */
  relay: { sentPackets: number; sentBytes: number; shedAll: number; partial?: boolean };
  bridge?: ConnectorView;
  /** The last transfer that was asked for. */
  transfer?: TransferView;
  /** This call was placed to take that one. */
  transferOf?: string;
  stats?: Record<string, number | string>;
}

interface CallEntry {
  /** Its id in the history: the caller chooses the `callId`. */
  id: string;
  view: VoipCallView;
  call?: VoipCall;
  greeting?: Buffer;
  record: boolean;
  connector?: VoiceConnector;
  /** Somebody is already answering it: two answers at once would leave the call on the wrong voice. */
  answering?: boolean;
  /** The last answer stopped before picking up because the database failed. */
  notSaved?: boolean;
  /** Gives back the place the call takes in the limits. */
  release?: () => void;
  maxSeconds: number;
  /** When it reaches `maxSeconds`, on the clock of `performance`. */
  endsAt?: number;
  transfer?: CallTransfer<CallEntry>;
  transfersAsked: number;
  /** This call was placed for that transfer of that call. */
  transferOf?: { entry: CallEntry; transfer: CallTransfer<CallEntry> };
  /** Takes the voice of the other person into this call. */
  relay?: VoiceRelay;
  activated: boolean;
  /** Rejected by the settings without telling the engine, which will still say how it ended. */
  declined?: boolean;
  player?: VoipAudioPlayer;
  recordingFile?: string;
  mix?: BridgeRecording;
  writer?: WavFileWriter;
  /** The voice being recorded, when no connector is on the call. */
  recorded?: Readable;
  timer?: NodeJS.Timeout;
  answerTimer?: NodeJS.Timeout;
}

/**
 * Real WhatsApp voice calls for one Baileys instance, on baileys-voip: place, answer, reject and hang
 * up calls, play audio into them and record peer and bridge audio.
 *
 * The call manager belongs to one socket. `attach` is called right after the API creates a socket
 * and `detach` before it drops one, so a reconnect never leaves two engines on one account.
 */
export class VoipCallService {
  private manager?: VoipCallManager;
  private backend?: VoipBackend;
  private ready?: Promise<void>;
  private loadFailure?: string;
  private generation = 0;
  private readonly entries = new Map<string, CallEntry>();
  private settingsLoaded?: Promise<void>;
  private writes = Promise.resolve();
  private callWrites = Promise.resolve();
  private attempts: AnswerAttempt[] = [];
  private readonly quota: CallQuota;
  private readonly recordings: RecordingStore;
  private readonly calls: CallHistory;
  /** What must not be cut by a stop: recordings, notices and calls that the engine is placing or answering. */
  private readonly unfinished = new Set<Promise<unknown>>();
  /** Calls declined before the engine told of them. */
  private readonly rejected = new Set<string>();
  private closed = false;
  private settings: {
    autoAnswerMode: 'list' | 'all';
    autoAnswerNumbers?: string[];
    autoAnswer: boolean;
    autoAnswerDelayMs: number;
    record: boolean;
    bridge: boolean;
    greeting?: Buffer;
    connector: ConnectorSettings;
    limits: Partial<CallLimits>;
  } = {
    autoAnswerMode: 'list',
    autoAnswer: false,
    autoAnswerDelayMs: 15_000,
    // Recording keeps people's voices: off unless asked for.
    record: false,
    bridge: false,
    connector: {},
    limits: {},
  };

  constructor(private readonly options: VoipServiceOptions) {
    this.quota = new CallQuota(options.maxTotalCalls ?? 10, options.callSlots ?? serverCallSlots);
    this.recordings = new RecordingStore(options.recordingsDir);
    this.calls = new CallHistory({
      ...options,
      db: options.history,
      recordings: this.recordings,
      writes: options.historyWrites,
      live: () => [...this.entries.values()].filter(({ view }) => !view.endedAt).map((entry) => this.recordOf(entry)),
      isRecording: (id) => [...this.entries.values()].some((entry) => entry.id === id && this.isRecording(entry)),
    });
  }

  get enabled(): boolean {
    return this.options.enabled;
  }

  get connected(): boolean {
    return !!this.manager && this.whatsappOpen;
  }

  private get whatsappOpen(): boolean {
    return this.options.whatsappOpen?.() ?? true;
  }

  /** True while this service answers incoming calls itself, so other call handling must stay out of the way. */
  get autoAnswering(): boolean {
    return this.options.enabled && this.settings.autoAnswer;
  }

  /** Starts calling on a new socket. Does nothing when VoIP is disabled. */
  attach(sock: unknown): void {
    if (!this.options.enabled || this.closed) return;
    const generation = ++this.generation;
    const previous = this.manager;
    this.manager = undefined;
    this.loadFailure = undefined;
    // Without its socket the engine cannot call, and it says nothing of the calls it drops.
    (sock as Partial<WASocket>).ev?.on('connection.update', ({ connection }) => {
      if (connection !== 'close' || generation !== this.generation) return;
      void this.detach({ by: 'connection', reason: 'WhatsApp disconnected' });
    });
    (sock as Partial<WASocket>).ws?.on('CB:call', (stanza: BinaryNode) => {
      if (generation === this.generation) this.onRawEnd(stanza);
    });
    if (previous) void previous.destroy().catch((error) => this.options.logger.warn(`VoIP destroy: ${error}`));
    this.ready = this.options
      .loadBackend()
      .then((backend) => {
        if (generation !== this.generation) return;
        const manager = backend.createCallManager(sock, (stats) => this.onRelayStats(stats));
        this.backend = backend;
        this.manager = manager;
        this.listen(manager, generation);
        this.options.logger.info('VoIP call manager attached');
      })
      .catch((error) => {
        if (generation === this.generation) this.loadFailure = `VoIP engine failed to load: ${error?.message ?? error}`;
        this.options.logger.error(`VoIP engine failed to load: ${error?.message ?? error}`);
        this.emit('voip.error', { error: `engine failed to load: ${error?.message ?? error}` });
      });
  }

  /** Hangs up every call and stops listening to the current socket. */
  async detach(reason: VoipCallEndReason = { by: 'local', reason: 'disconnected' }): Promise<void> {
    this.generation++;
    const manager = this.manager;
    this.manager = undefined;
    this.ready = undefined;
    // The engine drops its calls with the socket without reporting them: close them here.
    for (const entry of this.entries.values()) {
      if (entry.view.endedAt) continue;
      clearTimeout(entry.answerTimer);
      entry.player?.stop();
      this.onEnded(entry, reason);
    }
    if (!manager) return;
    // Hanging up may wait for an answer from a socket that is already half dead.
    const failed = (error: unknown) => this.options.logger.warn(`VoIP destroy: ${error}`);
    await settled(manager.destroy().catch(failed), ENGINE_TIMEOUT_MS);
  }

  /**
   * Ends every call for good: the instance is being deleted or the server stops. Waits until the recordings are saved,
   * the notices delivered and a call that was being placed is hung up by the engine, but not for ever.
   */
  async close(): Promise<void> {
    this.closed = true;
    const detached = this.detach();
    // What waited for another try is saved now. And again at the end, for the calls that ended meanwhile.
    const saved = Promise.all([this.calls.flush(), Promise.allSettled(this.unfinished).then(() => this.calls.flush())]);
    await Promise.all([detached, settled(saved, CLOSE_TIMEOUT_MS)]);
    if (this.calls.pending) {
      this.options.logger.error(`VoIP: how ${this.calls.pending} calls ended could not be saved before the stop`);
    }
  }

  private finishBeforeClosing<T>(work: Promise<T>): Promise<T> {
    const done = () => this.unfinished.delete(work);
    this.unfinished.add(work);
    work.then(done, done);
    return work;
  }

  private emit(event: VoipWebhookEvent, data: Record<string, unknown>) {
    const notice = Promise.resolve(this.options.emit(event, data));
    // Only this one: the retries of the others would delay every stop.
    if (event === 'voip.ended') void this.finishBeforeClosing(notice);
  }

  async place(jid: string, options: VoipCallOptions = {}): Promise<VoipCallView> {
    this.requireEnabled();
    const greeting = options.audio ? decodeAudioBase64(options.audio) : undefined;
    // The limits are part of the settings: without them nobody can be called.
    await this.restoreSettings();
    if (options.bridge) this.connectorTarget();
    const manager = await this.requireManager();
    if (!this.whatsappOpen) throw new BadRequestException('WhatsApp is not connected');
    const number = await this.requireAllowedDestination(jid);
    // It may have disconnected during the lookup, and the connector must not hear of a call that cannot be placed.
    if (this.manager !== manager || !this.whatsappOpen) throw new BadRequestException('WhatsApp is not connected');

    const reservation = this.quota.reserve(this.limits);
    let connector: VoiceConnector | undefined;
    let dialled = false;
    try {
      if (options.bridge) {
        connector = this.newConnector('outgoing', { number });
        await connector.connect();
      }
      await this.saveCalls();
      if (this.manager !== manager) throw new BadRequestException('The WhatsApp session changed: try again');
      if (connector && !connector.available) throw new ConnectorUnavailableError('The voice connector left the call');
      dialled = true;
      const call = await this.finishBeforeClosing(manager.place(jid));
      return this.track(call, 'outgoing', { ...options, greeting, connector }, reservation).view;
    } catch (error) {
      connector?.close('call not placed');
      reservation.release();
      // A call that was cut by losing the session never got to ring.
      if (!dialled || this.manager !== manager) {
        reservation.refund();
        await this.saveCalls().catch(() => undefined);
      }
      throw error;
    }
  }

  async accept(callId: string, options: VoipCallOptions = {}): Promise<VoipCallView> {
    this.requireEnabled();
    assertCallId(callId);
    const greeting = options.audio ? decodeAudioBase64(options.audio) : undefined;
    await this.restoreSettings();
    if (options.bridge) this.connectorTarget();
    const manager = await this.requireManager();
    const incoming = manager.ringing.get(callId);
    if (!incoming) throw new NotFoundException(`Call ${callId} is not ringing`);
    const { caller } = await this.identify(incoming.from);
    const reservation = this.quota.reserve(this.limits, caller);
    return this.answer(incoming, { ...options, greeting }, reservation);
  }

  async reject(callId: string): Promise<VoipCallView> {
    this.requireEnabled();
    assertCallId(callId);
    const manager = await this.requireManager();
    const incoming = manager.ringing.get(callId);
    if (!incoming) throw new NotFoundException(`Call ${callId} is not ringing`);
    const entry = this.newEntry(callId, 'incoming', incoming.from);
    try {
      await incoming.reject();
    } catch (error) {
      // The engine forgets the call before it rejects it: if that fails, nothing else would close it.
      if (!manager.ringing.has(callId)) {
        entry.view.error = `not rejected: ${error?.message ?? error}`;
        this.finish(entry, 'failed', { by: 'local', reason: 'the engine could not reject' });
      }
      throw error;
    }
    this.finish(entry, 'rejected', { by: 'local' });
    return entry.view;
  }

  async hangup(callId: string): Promise<VoipCallView> {
    this.requireEnabled();
    const entry = this.liveEntry(callId);
    await entry.call.hangup();
    return entry.view;
  }

  /** Plays a base64 clip into an active call, replacing whatever was playing. */
  async play(callId: string, audio: string): Promise<VoipCallView> {
    this.requireEnabled();
    const bytes = decodeAudioBase64(audio);
    const entry = this.liveEntry(callId);
    if (entry.transferOf || entry.transfer?.completed) {
      throw new TransferRefusedError(409, 'busy', `call ${callId} is part of a transfer: people speak on it`);
    }
    if (entry.call.status !== 'active') throw new BadRequestException(`Call ${callId} is ${entry.call.status}`);
    // Playing a clip would replace the connector's audio for the rest of the call.
    if (entry.connector) {
      throw new BadRequestException(`Call ${callId} is on a voice connector: the connector speaks for it`);
    }
    this.playInto(entry, bytes);
    return entry.view;
  }

  /**
   * Hands an active call over to somebody else. Resolves once it is allowed and under way: how it goes is in the
   * `voip.transfer` notices and in the view of the call.
   */
  async transfer(which: { callId?: string; sessionId?: string }, target: TransferTarget) {
    this.requireEnabled();
    const entry = which.callId === undefined ? this.sessionEntry(which.sessionId) : this.entry(which.callId);
    const transferId = `api-${randomUUID()}`;
    await this.requestTransfer(entry, { transferId, by: 'api', target });
    return { callId: entry.view.callId, transferId, status: 'accepted' as const };
  }

  status(callId?: string) {
    if (callId !== undefined) return this.entry(callId).view;
    return {
      enabled: this.enabled,
      connected: this.connected,
      settings: {
        autoAnswer: this.settings.autoAnswer,
        autoAnswerMode: this.settings.autoAnswerMode,
        autoAnswerNumberCount: this.settings.autoAnswerNumbers?.length ?? 0,
        autoAnswerDelayMs: this.settings.autoAnswerDelayMs,
        record: this.settings.record,
        audio: !!this.settings.greeting,
        bridge: this.settings.bridge,
        connector: connectorView(this.settings.connector, !!this.options.bridgeUrl),
        limits: this.limits,
      },
      bridgeConfigured: !!(this.settings.connector.url || this.options.bridgeUrl),
      callsLastDay: this.quota.counts,
      calls: [...this.entries.values()].map((entry) => entry.view),
    };
  }

  /** The calls that were kept, also from before a restart. */
  async history(query: HistoryQuery) {
    this.requireEnabled();
    return this.calls.page(query);
  }

  private recordOf({ id, view, recordingFile, transferOf }: CallEntry) {
    return recordOf(view, { id, recordingFile, transferOfId: transferOf?.entry.id });
  }

  private keep(entry: CallEntry) {
    this.calls.save(this.recordOf(entry));
  }

  private keepNotice(callId: string, notice: Omit<CallNotice, 'callId'>) {
    this.calls.saveNotice({ ...notice, callId: isValidCallId(callId) ? callId : null });
  }

  /**
   * Recorded audio (both voices on bridged calls) as a base64 WAV, once the call has ended. `id` is the one of the
   * history, for a call whose `callId` was used again.
   */
  async recording(callId: string, id?: string) {
    this.requireEnabled();
    const kept = id === undefined ? undefined : await this.calls.recordingOf(id);
    if (kept) return this.readRecording(kept.callId, kept.file);
    assertCallId(callId);
    // Calls from before a restart, and those forgotten to make room for others, are only on disk.
    const entry = this.entries.get(callId);
    if (entry && this.isRecording(entry)) {
      throw new BadRequestException(`The recording of ${callId} is not finished`);
    }
    // An older call may have had the same id, and its recording is not the one of this call.
    if (entry && !entry.recordingFile) throw new NotFoundException(`Call ${callId} has no recording`);
    return this.readRecording(callId, entry?.recordingFile);
  }

  private isRecording({ writer, view }: CallEntry): boolean {
    return !!writer && !view.recording?.available && !writer.destroyed;
  }

  private async readRecording(callId: string, file?: string) {
    const recording = await this.recordings
      .read(this.options.instanceId(), callId, file)
      .catch((error: NodeJS.ErrnoException) => {
        // As in recordingFailed: the message has the path on the server.
        this.options.logger.error(`VoIP: recording of ${callId} could not be read: ${error?.message ?? error}`);
        const code = error?.code ?? 'unknown error';
        throw new InternalServerErrorException(`The recording of ${callId} could not be read: ${code}`);
      });
    if (!recording) throw new NotFoundException(`Call ${callId} has no recording`);
    const { wav, durationMs } = recording;
    return {
      callId,
      mimetype: 'audio/wav',
      fileName: `${callId}.wav`,
      durationMs,
      base64: wav.toString('base64'),
    };
  }

  /** An unlinked instance may receive an API request before its first socket is created. */
  async restoreSettings() {
    const store = this.options.settingsStore;
    if (!this.enabled || !store) return;
    if (!this.settingsLoaded) {
      this.settingsLoaded = store
        .read(this.options.instanceId())
        .then((value) => {
          if (!value) return;
          if (!validate(value.config, voipSettingsSchema).valid) throw new Error('Invalid stored settings');
          const config = value.config as VoipSettingsInput;
          const previous = value.attempts ?? [];
          if (
            !Array.isArray(previous) ||
            previous.some((a) => typeof a?.origin !== 'string' || !Number.isFinite(a.time))
          ) {
            throw new Error('Invalid voice quota');
          }
          const connector = this.storedPart(value.connector, voipConnectorSchema) as ConnectorSettings;
          const limits: Partial<CallLimits> = {
            ...(this.storedPart(value.limits, voipLimitsSchema) as Partial<CallLimits>),
            ...(this.storedPart(value.limitsPermission, voipLimitsSchema) as Partial<LimitsPermission>),
          };
          // A development version saved only the time of each call.
          const saved = value.calls ?? [];
          const calls = Array.isArray(saved) && saved.map((call) => (typeof call === 'number' ? { time: call } : call));
          if (!calls || !calls.every((call: any) => Number.isFinite(call?.time))) {
            throw new Error('Invalid call count');
          }
          // A missing connector must not prevent the operator from disabling it via the settings endpoint.
          this.settings = { ...this.settings, connector, limits };
          const unavailable = config.bridge && !this.connectorUsable;
          this.setSettings(unavailable ? { ...config, bridge: false, autoAnswer: false } : config);
          this.attempts.push(...previous.filter((a) => a.time > Date.now() - 3600000));
          this.quota.restore(calls as unknown as CountedCall[]);
        })
        .catch(() => {
          this.settingsLoaded = undefined;
          throw new BadRequestException('Voice settings unavailable');
        });
    }
    await this.settingsLoaded;
  }

  private storedPart(value: unknown, schema: object): unknown {
    const part = value ?? {};
    if (!validate(part, schema).valid) throw new Error('Invalid stored settings');
    return part;
  }

  async updateSettings(input: VoipSettingsInput) {
    return this.change(() => input);
  }

  /**
   * What the key of the instance can change of its limits, once the global key has allowed it. One by one, and not the
   * whole list: two people who change it at once do not undo what the other did.
   */
  async changeLimits({ add = [], remove = [], maxConcurrentCalls }: LimitsChange) {
    this.requireEnabled();
    return this.change(() => {
      const { instanceCanChange, instanceMaxConcurrentCalls: most, allowedDestinations } = this.limits;
      if (!instanceCanChange) {
        throw new ForbiddenException(
          'instanceCanChange: the limits of this instance only change with the global key. To let its own key change who can be called, send {"limits": {"instanceCanChange": true}} to POST /voip/settings with the global key',
        );
      }
      if (maxConcurrentCalls > most) {
        throw new ForbiddenException(
          `maxConcurrentCalls: it cannot go over ${most}, which is instanceMaxConcurrentCalls. Only the global key can raise it`,
        );
      }
      const kept = allowedDestinations.filter((entry) => !remove.includes(entry));
      const limits: Partial<CallLimits> = {
        allowedDestinations: [...new Set([...kept, ...add])],
        // With the most as it is: fewer calls by the instance do not lower it, and by the global key they do.
        ...(maxConcurrentCalls !== undefined && { maxConcurrentCalls, instanceMaxConcurrentCalls: most }),
      };
      // With one that is not valid, the settings could not be read after a restart.
      if (!validate(limits, voipLimitsSchema).valid) {
        throw new BadRequestException('allowedDestinations: there is room for 1000 entries. Take off some first');
      }
      return { limits };
    });
  }

  /** Serialize partial updates. A refused write must not change who can answer a call. */
  private async change(inputOf: () => VoipSettingsInput) {
    const write = this.writes.then(async () => {
      await this.restoreSettings();
      const input = inputOf();
      const before = this.limits;
      const next = this.prepareSettings(input);
      if (input.connector?.url) await assertReachable(this.connectorTarget(next.connector));
      const { greeting, connector, limits: all, ...config } = next;
      const { instanceCanChange, instanceMaxConcurrentCalls, ...limits } = all;
      const limitsPermission = { instanceCanChange, instanceMaxConcurrentCalls };
      try {
        await this.options.settingsStore?.write(
          this.options.instanceId(),
          { ...config, audio: greeting?.toString('base64') ?? '' },
          { connector, limits, limitsPermission },
        );
      } catch {
        throw new BadRequestException('Voice settings could not be saved');
      }
      this.settings = next;
      const changed = limitsChanged(before, this.limits);
      if (changed.length) this.options.logger.info(`VoIP: the limits have changed: ${changed.join('; ')}`);
    });
    this.writes = write.catch(() => undefined);
    await write;
    return this.status();
  }

  setSettings(input: VoipSettingsInput) {
    this.settings = this.prepareSettings(input);
    return this.status();
  }

  private prepareSettings(input: VoipSettingsInput) {
    this.requireEnabled();
    const next = { ...this.settings };
    if (input.audio !== undefined) next.greeting = input.audio === '' ? undefined : decodeAudioBase64(input.audio);
    if (input.autoAnswer !== undefined) next.autoAnswer = input.autoAnswer;
    if (input.autoAnswerDelayMs !== undefined) next.autoAnswerDelayMs = input.autoAnswerDelayMs;
    if (input.record !== undefined) next.record = input.record;
    if (input.bridge !== undefined) next.bridge = input.bridge;
    if (input.autoAnswerMode !== undefined) next.autoAnswerMode = input.autoAnswerMode;
    if (input.autoAnswerNumbers !== undefined) next.autoAnswerNumbers = [...input.autoAnswerNumbers];
    if (input.connector) next.connector = mergeConnector(next.connector, input.connector, this.allowedHosts);
    if (input.limits) next.limits = this.mergeLimits(input.limits);
    if (next.bridge) this.connectorTarget(next.connector);
    if (next.autoAnswerMode !== 'list' && next.autoAnswerMode !== 'all')
      throw new BadRequestException('Invalid answer mode');
    if (this.options.settingsStore || input.autoAnswerMode !== undefined) next.autoAnswerNumbers ??= [];
    if (next.autoAnswer && next.autoAnswerMode === 'list' && next.autoAnswerNumbers?.length === 0) {
      throw new BadRequestException('Automatic answering requires a non-empty list or explicit all mode');
    }
    return next;
  }

  private mergeLimits(input: Partial<CallLimits>): Partial<CallLimits> {
    const next = { ...this.settings.limits, ...input };
    const now = this.limits.maxConcurrentCalls;
    const most = input.instanceMaxConcurrentCalls;
    if (most === undefined) {
      const calls = next.maxConcurrentCalls ?? now;
      // Without a number of its own, what the instance has when it is allowed is the most that its key can set, and not the
      // most of another time that it was allowed.
      if (input.instanceCanChange && !this.limits.instanceCanChange) next.instanceMaxConcurrentCalls = calls;
      // If not, the instance could undo that the global key lowers its calls.
      else if (input.maxConcurrentCalls < this.limits.instanceMaxConcurrentCalls)
        next.instanceMaxConcurrentCalls = calls;
    }
    if (most !== undefined && input.maxConcurrentCalls === undefined) next.maxConcurrentCalls = Math.min(now, most);
    return next;
  }

  private requireEnabled() {
    if (!this.options.enabled) throw new BadRequestException('VoIP is disabled: set VOIP_ENABLED=true');
  }

  private get allowedHosts(): string[] {
    return this.options.connectorAllowedHosts ?? [];
  }

  /** The connector of the instance or, without one, the one of the server. Each with its own token, never mixed. */
  private connectorTarget(connector = this.settings.connector): ConnectorTarget {
    if (connector.url) {
      const { url, token } = connector;
      const target = { url, token, trusted: isAllowedConnectorHost(url, this.allowedHosts) };
      assertConnectorUrl(target);
      return target;
    }
    const problem = bridgeUrlProblem(this.options.bridgeUrl);
    if (problem) throw new BadRequestException(problem);
    return { url: this.options.bridgeUrl, token: this.options.bridgeToken, trusted: true };
  }

  private get connectorUsable(): boolean {
    try {
      return !!this.connectorTarget();
    } catch {
      return false;
    }
  }

  private get limits(): CallLimits {
    const limits = { ...DEFAULT_LIMITS, ...this.settings.limits };
    return { ...limits, maxCallSeconds: Math.min(limits.maxCallSeconds, this.options.maxCallSeconds) };
  }

  /** Returns the number that will be called. */
  private async requireAllowedDestination(jid: string): Promise<string> {
    const number = await this.phoneNumber(jid);
    if (!number) throw new CallRefusedError('allowedDestinations', 'the destination is not a confirmed phone number');
    if (!isAllowedDestination(number, this.limits.allowedDestinations)) {
      throw new CallRefusedError(
        'allowedDestinations',
        `calls to the number ending in ${number.slice(-4)} are not allowed on this instance`,
      );
    }
    return number;
  }

  private async phoneNumber(jid: string): Promise<string | undefined> {
    const direct = /^([1-9][0-9]{4,14})@s\.whatsapp\.net$/.exec(jid)?.[1];
    if (direct || !/^[0-9]+@lid$/.test(jid)) return direct;
    return this.options.confirmedNumber?.(jid).catch(() => undefined);
  }

  private async saveCalls(): Promise<void> {
    // One after another, so an older count never replaces a newer one.
    const write = this.callWrites.then(() =>
      this.options.settingsStore?.saveCalls?.(this.options.instanceId(), this.quota.lastDay),
    );
    this.callWrites = write.catch(() => undefined);
    try {
      await write;
    } catch {
      // Without the count, a restart would give the calls of the day back.
      throw new BadRequestException('The calls of the day could not be saved');
    }
  }

  private newConnector(direction: 'incoming' | 'outgoing', peer: Peer): VoiceConnector {
    const { url, token, trusted } = this.connectorTarget();
    const instance = this.options.instanceId();
    // Never the id of WhatsApp: on an incoming call the caller chose it.
    const sessionId = randomUUID();
    const target = new URL(url);
    target.searchParams.set('instance', instance);
    target.searchParams.set('callId', sessionId);
    target.searchParams.set('direction', direction);
    const headers = token ? { authorization: `Bearer ${token}` } : {};
    return new VoiceConnector({
      session: {
        instance,
        instanceName: this.options.instanceName?.(),
        sessionId,
        direction,
        ...(this.settings.connector.sharePeer && { peer }),
      },
      open: () => (this.options.openBridge ?? openConnectorSocket)(target.toString(), headers, trusted),
      timeoutMs: this.options.bridgeConnectTimeoutMs ?? 5_000,
      token,
    });
  }

  private async requireManager(): Promise<VoipCallManager> {
    this.requireEnabled();
    await this.ready;
    if (!this.manager) {
      throw new BadRequestException(this.loadFailure ?? 'VoIP is not connected: the instance has no WhatsApp session');
    }
    return this.manager;
  }

  /**
   * Answers a ringing call. The connector goes first: if it does not take the call, nobody picks up and the call
   * keeps ringing on the phone.
   */
  private async answer(
    incoming: VoipIncomingCall,
    options: VoipCallOptions & { greeting?: Buffer },
    reservation: Reservation,
    stillWanted = () => true,
  ): Promise<VoipCallView> {
    const entry = this.newEntry(incoming.id, 'incoming', incoming.from);
    const ringing = () =>
      !entry.view.endedAt && !entry.call && this.manager?.ringing.get(incoming.id) === incoming && stillWanted();
    if (entry.answering) {
      reservation.release();
      reservation.refund();
      throw new BadRequestException(`Call ${incoming.id} is already being answered`);
    }
    entry.answering = true;
    entry.notSaved = false;
    const manager = this.manager;
    let connector: VoiceConnector | undefined;
    let answered = false;
    try {
      if (options.bridge) connector = await this.connectIncoming(entry, incoming, ringing);
      await this.saveCalls().catch((error) => {
        entry.notSaved = true;
        throw error;
      });
      if (!ringing()) throw new NotFoundException(`Call ${incoming.id} is not ringing`);
      if (connector && !connector.available) throw new ConnectorUnavailableError('The voice connector left the call');
      answered = true;
      const call = await this.finishBeforeClosing(incoming.accept());
      if (entry.view.endedAt) {
        // The caller gave up while the engine was answering.
        await settled(this.hangupQuietly(entry, call), ENGINE_TIMEOUT_MS);
        throw new NotFoundException(`Call ${incoming.id} is not ringing`);
      }
      return this.track(call, 'incoming', { ...options, connector }, reservation).view;
    } catch (error) {
      connector?.close('call not answered');
      if (entry.connector === connector) entry.connector = undefined;
      reservation.release();
      if (!answered || this.manager !== manager) {
        reservation.refund();
        await this.saveCalls().catch(() => undefined);
      }
      // Once it has tried, the engine forgets the call without saying so: nothing else would close it.
      if (answered && !entry.view.endedAt && !entry.call) {
        entry.view.error = `not answered: ${error?.message ?? error}`;
        this.finish(entry, 'failed', { by: 'local', reason: 'the engine could not answer' });
      }
      throw error;
    } finally {
      entry.answering = false;
    }
  }

  private async connectIncoming(
    entry: CallEntry,
    incoming: VoipIncomingCall,
    ringing: () => boolean,
  ): Promise<VoiceConnector> {
    const { sharePeer } = this.settings.connector;
    const number = sharePeer ? await this.options.confirmedNumber?.(incoming.from).catch(() => undefined) : undefined;
    // The call may have ended during the lookups.
    if (!ringing()) throw new NotFoundException(`Call ${incoming.id} is not ringing`);
    const connector = this.newConnector('incoming', { number, name: incoming.name?.slice(0, 100) });
    // Set before it is connected, so the session ends if the call does.
    entry.connector = connector;
    entry.view.bridge = connector.view;
    try {
      await connector.connect();
    } catch (error) {
      entry.connector = undefined;
      // The end of the call closed it: the connector did nothing wrong.
      if (entry.view.endedAt) throw new NotFoundException(`Call ${incoming.id} is not ringing`);
      this.connectorFailed(entry, error.message);
      throw error;
    }
    return connector;
  }

  private listen(manager: VoipCallManager, generation: number) {
    const current = () => generation === this.generation;
    manager.on('incoming', (incoming) => {
      if (current()) this.onIncoming(incoming);
    });
    manager.on('missed', (callId, reason, info) => {
      if (!current()) return;
      const entry = this.entries.get(callId);
      if (this.isEndOfDeclined(entry, info?.timestamp)) return;
      const endReason = { by: 'missed', reason } as const;
      // Somebody is talking on it: it ends when they hang up.
      if (entry?.call && !entry.view.endedAt) return this.emit('voip.missed', { callId, reason, from: info?.from });
      // The engine no longer has it, whoever the notice says it is from: in a group it can be another person.
      if (entry && !entry.view.endedAt) this.finish(entry, 'missed', endReason);
      else this.keepNotice(callId, { ...info, status: 'missed', endReason });
      this.emit('voip.missed', { callId, reason, from: info?.from });
    });
    manager.on('endedElsewhere', (callId, outcome, info) => {
      if (!current()) return;
      const entry = this.entries.get(callId);
      if (this.isEndOfDeclined(entry, info?.timestamp)) {
        // Somebody picked it up on another phone before the rejection got there.
        if (outcome === 'accepted') this.emit('voip.endedElsewhere', { callId, outcome });
        return;
      }
      const endReason = { by: 'elsewhere', reason: outcome } as const;
      if (entry?.call && !entry.view.endedAt) return this.emit('voip.endedElsewhere', { callId, outcome });
      if (entry && !entry.view.endedAt) this.finish(entry, 'answeredElsewhere', endReason);
      else this.keepNotice(callId, { ...info, status: 'answeredElsewhere', endReason });
      this.emit('voip.endedElsewhere', { callId, outcome });
    });
    manager.on('error', (error) => {
      if (current()) this.options.logger.error(`VoIP: ${error?.message ?? error}`);
    });
  }

  /**
   * True once, and only around the time of the rejection: whoever calls can repeat the id, and then it is another call.
   * Without a time it is taken for another one, as a notice too many loses nothing. `timestamp` is in seconds.
   */
  private isEndOfDeclined(entry?: CallEntry, timestamp?: number): boolean {
    if (!entry?.declined) return false;
    const isNear = Math.abs(timestamp * 1000 - Date.parse(entry.view.endedAt)) < NOTICE_MARGIN_MS;
    if (!isNear) return false;
    entry.declined = false;
    return true;
  }

  /** The engine says nothing of the end of a call that rang before it was there: only the history can know that call. */
  private onRawEnd({ attrs, content }: BinaryNode) {
    const end = Array.isArray(content) && content.find(({ tag }) => tag === 'terminate')?.attrs;
    const callId = end && end['call-id'];
    const entry = this.entries.get(callId);
    if (!isValidCallId(callId) || (entry && !entry.view.endedAt)) return;
    const [, outcome] = /^(accepted|rejected)_elsewhere$/.exec(end.reason) ?? [];
    const ended = outcome
      ? ({ status: 'answeredElsewhere', endReason: { by: 'elsewhere', reason: outcome } } as const)
      : ({ status: 'missed', endReason: { by: 'missed', reason: end.reason ?? 'remote' } } as const);
    this.calls.saveNotice({ callId, ...ended, from: attrs.from, timestamp: Number(attrs.t) }, 'end');
  }

  /** The instance declined an incoming call by its settings, without the engine: it says nothing of it. */
  onRejected(callId: string) {
    if (!this.options.enabled || this.closed) return;
    const entry = this.entries.get(callId);
    if (entry) {
      // It can have ended before WhatsApp took the rejection, or somebody can be talking on it.
      if (entry.view.endedAt) return;
      entry.declined = !entry.call;
      if (!entry.call) this.finish(entry, 'rejected', { by: 'local' });
      return;
    }
    // The engine can be slower to tell of the call than WhatsApp to take its rejection.
    this.rejected.add(callId);
    setTimeout(() => this.rejected.delete(callId), REJECTED_MS).unref();
  }

  private onIncoming(incoming: VoipIncomingCall) {
    if (!isValidCallId(incoming.id)) {
      this.options.logger.warn('VoIP: ignoring an incoming call with an unexpected id');
      return;
    }
    // The caller chooses the id: with the one of a call that ended, it is another call.
    if (this.entries.get(incoming.id)?.view.endedAt) this.entries.delete(incoming.id);
    const entry = this.newEntry(incoming.id, 'incoming', incoming.from);
    this.keep(entry);
    this.emit('voip.incoming', {
      callId: incoming.id,
      from: incoming.from,
      caller: incoming.caller,
      callerPn: incoming.callerPn,
      name: incoming.name,
      isVideo: incoming.isVideo,
      isGroup: incoming.isGroup,
      autoAnswer: this.settings.autoAnswer && !incoming.isGroup,
    });
    entry.declined = this.rejected.has(incoming.id);
    if (this.rejected.delete(incoming.id)) return this.finish(entry, 'rejected', { by: 'local' });
    if (
      !this.settings.autoAnswer ||
      incoming.isGroup ||
      typeof incoming.from !== 'string' ||
      incoming.from.endsWith('@g.us')
    )
      return;
    const policy = this.settings;
    entry.answerTimer = setTimeout(async () => {
      const from = incoming.from;
      const who = await this.identify(from);
      let permitted = true;
      if (policy.autoAnswerMode === 'list') {
        permitted = policy.autoAnswerNumbers
          ? !!who.number && policy.autoAnswerNumbers.includes(who.number)
          : !!(await this.options.allowAutoAnswer?.(from).catch(() => false));
      }
      // A linked phone may have picked up during either the delay or the identity lookup.
      const stillWanted = () => this.settings === policy && policy.autoAnswer;
      if (!stillWanted() || entry.view.endedAt || entry.call || entry.answering) return;
      if (this.manager?.ringing.get(incoming.id) !== incoming) return;
      if (!permitted) return this.warnNotInList(incoming.id, who.number, !!policy.autoAnswerNumbers);
      await this.autoAnswer(entry, incoming, who, stillWanted);
    }, policy.autoAnswerDelayMs);
    entry.answerTimer.unref?.();
  }

  /** Without it, whoever wrote the number in another way only sees a call that keeps ringing. */
  private warnNotInList(callId: string, number: string | undefined, hasNumbers: boolean) {
    const caller = number ? `the number ending in ${number.slice(-4)}` : 'its number, which WhatsApp does not tell,';
    const setting = hasNumbers ? 'autoAnswerNumbers' : 'VOIP_AUTO_ANSWER_NUMBER';
    this.options.logger.warn(`VoIP: call ${callId} is not answered: ${caller} is not in ${setting}`);
  }

  private async autoAnswer(entry: CallEntry, incoming: VoipIncomingCall, who: Identity, stillWanted: () => boolean) {
    const { record, greeting, bridge } = this.settings;
    const manager = this.manager;
    let reservation: Reservation;
    try {
      reservation = this.quota.reserve(this.limits, who.caller);
    } catch (error) {
      entry.view.error = `not answered: ${error.message}`;
      this.options.logger.warn(`VoIP: call ${incoming.id} ${entry.view.error}`);
      this.emit('voip.error', { callId: incoming.id, error: entry.view.error });
      return;
    }
    const attempt = this.reserveAnswer(incoming.from, who);
    if (!attempt) {
      reservation.release();
      reservation.refund();
      return;
    }
    try {
      await this.saveAttempts().catch((error) => {
        reservation.refund();
        this.attempts = this.attempts.filter((other) => other !== attempt);
        throw error;
      });
      await this.answer(incoming, { record, greeting, bridge }, reservation, stillWanted);
    } catch {
      reservation.release();
      this.options.logger.warn('VoIP auto-answer failed');
      // Nobody tried to pick up, and it is not the fault of the caller, who can try again. One who hangs up meanwhile
      // does use up the attempt. Once the engine has tried, the call has ended.
      const ours = entry.notSaved || this.manager !== manager;
      if (!entry.view.endedAt || ours) {
        this.attempts = this.attempts.filter((other) => other !== attempt);
        await this.saveAttempts().catch(() => undefined);
      }
    }
  }

  private async saveAttempts(): Promise<void> {
    await this.options.settingsStore?.saveAttempts(this.options.instanceId(), [...this.attempts]);
  }

  /** Who is calling: the number, if WhatsApp confirmed it, and every address the caller may be counted under. */
  private async identify(from: string): Promise<Identity> {
    const number = await this.options.confirmedNumber?.(from).catch(() => undefined);
    if (!number) return { caller: { id: this.callerId(from) } };
    const lid = from.endsWith('@lid') ? from : await this.options.confirmedLid?.(from).catch(() => undefined);
    const id = this.callerId(`${number}@s.whatsapp.net`);
    return { number, caller: { id, ...(lid && { also: this.callerId(lid) }) } };
  }

  /** Tells callers apart without keeping their number. All the devices of a person are the same caller. */
  private callerId(address: string): string {
    const person = address.replace(/:[0-9]+@/, '@');
    return createHash('sha256').update(`${this.options.instanceId()}:${person}`).digest('hex');
  }

  /** Three answers per caller and hour. */
  private reserveAnswer(from: string, { number, caller }: Identity): AnswerAttempt | undefined {
    if (!number && !/^[0-9]+(:[0-9]+)?@(lid|s[.]whatsapp[.]net)$/.test(from)) return undefined;
    const time = Date.now();
    while (this.attempts.length && time - this.attempts[0].time >= 3600000) this.attempts.shift();
    const previous = ofCaller(this.attempts, caller, (attempt) => [attempt.origin, attempt.also]);
    if (previous.length >= 3) return undefined;
    const attempt = { origin: caller.id, ...(caller.also && { also: caller.also }), time };
    this.attempts.push(attempt);
    return attempt;
  }

  private newEntry(callId: string, direction: 'outgoing' | 'incoming', peer: string): CallEntry {
    const existing = this.entries.get(callId);
    if (existing) return existing;
    const entry: CallEntry = {
      id: randomUUID(),
      view: {
        callId,
        direction,
        peer,
        status: direction === 'incoming' ? 'ringing' : 'offering',
        createdAt: new Date().toISOString(),
        played: { clips: 0 },
        relay: { sentPackets: 0, sentBytes: 0, shedAll: 0 },
      },
      record: false,
      maxSeconds: this.options.maxCallSeconds,
      transfersAsked: 0,
      activated: false,
    };
    this.entries.set(callId, entry);
    this.prune();
    return entry;
  }

  private track(
    call: VoipCall,
    direction: 'outgoing' | 'incoming',
    options: VoipCallOptions & { greeting?: Buffer; connector?: VoiceConnector; transferOf?: CallEntry['transferOf'] },
    reservation: Reservation,
  ): CallEntry {
    const entry = this.newEntry(call.id, direction, call.peer);
    entry.call = call;
    // Before anything else: it may already have been answered.
    if (options.transferOf) this.linkLeg(options.transferOf, entry);
    entry.greeting = options.greeting;
    entry.record = options.record ?? false;
    entry.release = reservation.release;
    if (options.connector) this.followConnector(entry, options.connector);
    entry.maxSeconds = Math.min(options.maxDurationSeconds ?? Infinity, this.limits.maxCallSeconds);
    entry.endsAt = performance.now() + entry.maxSeconds * 1000;
    entry.view.status = call.status;
    this.keep(entry);
    call.on('stateChange', (_from, to) => this.onState(entry, to));
    call.on('error', (error) => {
      entry.view.error = error?.message ?? String(error);
      this.emit('voip.error', { callId: entry.view.callId, error: entry.view.error });
    });
    entry.timer = setTimeout(() => {
      this.options.logger.info(`VoIP: call ${call.id} reached ${entry.maxSeconds}s, hanging up`);
      void this.endCall(entry, call);
    }, entry.maxSeconds * 1000);
    entry.timer.unref?.();
    if (call.status === 'active') this.onActive(entry);
    if (call.status === 'ended') this.onState(entry, call.state);
    return entry;
  }

  /** Hangs up. A call the engine cannot end is closed here anyway, or it would keep its place in the limits. */
  private async endCall(entry: CallEntry, call: VoipCall) {
    await settled(this.hangupQuietly(entry, call), ENGINE_TIMEOUT_MS);
    if (!entry.view.endedAt) this.onEnded(entry, { by: 'local', reason: 'hangup failed' });
  }

  private async hangupQuietly(entry: CallEntry, call: VoipCall): Promise<void> {
    await call.hangup().catch((error) => this.options.logger.warn(`VoIP hangup of ${entry.view.callId}: ${error}`));
  }

  private onState(entry: CallEntry, to: VoipCallState) {
    if (entry.view.endedAt) {
      // It was closed here because the engine did not hang up, and it has no place in the limits any more.
      if (to.status === 'active') void this.hangupQuietly(entry, entry.call);
      return;
    }
    entry.view.status = to.status;
    if (entry.call) entry.view.peer = entry.call.peer;
    this.options.logger.info(`VoIP: call ${entry.view.callId} is ${to.status}`);
    this.emit('voip.state', { callId: entry.view.callId, status: to.status });
    if (to.status === 'connecting') entry.transferOf?.transfer.within(CONNECT_MS, 'unavailable');
    if (to.status === 'active') this.onActive(entry);
    if (to.status === 'ended') this.onEnded(entry, to.endReason);
  }

  private onActive(entry: CallEntry) {
    if (entry.activated || !entry.call) return;
    entry.activated = true;
    entry.view.activeAt = new Date().toISOString();
    this.keep(entry);
    if (entry.transferOf) return this.joinPeople(entry.transferOf, entry);
    if (entry.record) {
      void this.finishBeforeClosing(this.record(entry));
    }
    // The connector speaks on its calls, so the greeting clip is not played.
    if (entry.connector) this.startConnector(entry, entry.connector);
    else if (entry.greeting) this.playInto(entry, entry.greeting);
  }

  private onEnded(entry: CallEntry, reason?: VoipCallEndReason) {
    clearTimeout(entry.timer);
    try {
      entry.view.stats = entry.call?.stats();
    } catch (error) {
      this.options.logger.warn(`VoIP stats of ${entry.view.callId}: ${error}`);
    }
    entry.player?.stop();
    this.finish(entry, 'ended', reason);
  }

  private finish(entry: CallEntry, status: CallStatusView, reason?: VoipCallView['endReason']) {
    // A late notice (a missed after a reject, say) must not rewrite how the call ended.
    if (entry.view.endedAt) return;
    clearTimeout(entry.timer);
    clearTimeout(entry.answerTimer);
    this.failTransfer(entry.transfer, 'abandoned');
    this.unlink(entry, reason);
    entry.connector?.close('call ended', reason ?? { by: 'local' });
    entry.release?.();
    entry.mix?.end();
    if (entry.mix?.droppedBytes) this.options.logger.warn(`VoIP: recording dropped ${entry.mix.droppedBytes} bytes`);
    entry.mix = undefined;
    this.endRecording(entry);
    entry.greeting = undefined;
    entry.view.status = status;
    entry.view.endReason = reason;
    entry.view.endedAt ??= new Date().toISOString();
    this.keep(entry);
    this.emit('voip.ended', { ...entry.view });
  }

  /** Records the call and resolves once the file is closed. */
  private async record(entry: CallEntry): Promise<void> {
    try {
      const mixed = entry.connector ? new PassThrough() : undefined;
      if (mixed) entry.mix = new BridgeRecording(mixed);
      else entry.recorded = entry.call.receiver.subscribe();
      const file = await this.recordings.newFile(this.options.instanceId(), assertCallId(entry.view.callId));
      const writer = new WavFileWriter(file);
      const saved = new Promise<void>((resolve) => writer.once('close', () => resolve()));
      entry.recordingFile = file;
      this.keep(entry);
      entry.writer = writer;
      entry.view.recording = { available: false, bytes: 0, durationMs: 0 };
      writer.on('finish', () => {
        entry.view.recording = { available: true, bytes: writer.bytes, durationMs: pcmDurationMs(writer.bytes) };
        this.options.logger.info(`VoIP: recording of ${entry.view.callId} saved (${writer.bytes} bytes)`);
      });
      writer.on('error', (error) => {
        this.recordingFailed(entry, error);
      });
      if (mixed) {
        writer.once('error', () => mixed.destroy());
        mixed.pipe(writer);
      } else {
        entry.recorded.pipe(writer);
        if (entry.view.endedAt) this.endRecording(entry);
      }
      await saved;
      if (!entry.view.recording.available) {
        const files = await this.recordings.list(this.options.instanceId(), entry.view.callId);
        const bytes = (files.find(({ path }) => path === file)?.bytes ?? 0) - WAV_HEADER_BYTES;
        if (bytes > 0) {
          entry.view.recording = { available: true, partial: true, bytes, durationMs: pcmDurationMs(bytes) };
        }
      }
    } catch (error) {
      entry.mix?.end();
      entry.mix = undefined;
      this.recordingFailed(entry, error);
    }
  }

  /** The API only shows the code: the message of the disk has the path on the server. */
  private recordingFailed(entry: CallEntry, error: NodeJS.ErrnoException) {
    entry.view.error = `recording failed: ${error?.code ?? error?.message}`;
    this.keep(entry);
    this.options.logger.error(`VoIP: recording of ${entry.view.callId} failed: ${error?.message ?? error}`);
  }

  /** Closes the file with everything heard so far. The engine may never end the voice of a call that broke. */
  private endRecording({ recorded, writer }: CallEntry) {
    if (!recorded || !writer || writer.writableEnded) return;
    recorded.unpipe(writer);
    for (let rest = recorded.read(); rest !== null; rest = recorded.read()) writer.write(rest);
    writer.end();
  }

  private player(entry: CallEntry & { call: VoipCall }): VoipAudioPlayer {
    if (!entry.player) {
      entry.player = this.backend.createAudioPlayer();
      // The player only reports errors to a listener; without one a clip that fails is silent.
      entry.player.on?.('error', (error) => {
        entry.view.error = `audio failed: ${error?.message ?? error}`;
        this.options.logger.warn(`VoIP: ${entry.view.error}`);
      });
      entry.call.subscribe(entry.player);
    }
    return entry.player;
  }

  /** From here on the call lives as long as its connector, so nobody is left talking to silence. */
  private followConnector(entry: CallEntry, connector: VoiceConnector) {
    entry.connector = connector;
    entry.view.bridge = connector.view;
    connector.onFailure((message) => this.connectorFailed(entry, message));
    connector.onLeaving(() => this.failTransfer(entry.transfer, 'abandoned'));
    connector.onTransfer((request) => void this.connectorTransfer(entry, connector, request));
    connector.onDialStatus((status) => this.onDialStatus(entry, connector, status));
    connector.onGone(() => {
      if (entry.call.status === 'ended') return;
      this.options.logger.info(`VoIP: ${connector.view.closed}, hanging up ${entry.view.callId}`);
      void this.endCall(entry, entry.call);
    });
  }

  /** Starts playing something new into the call, in place of what it was playing. */
  private newOutput(entry: CallEntry): VoiceOutput {
    const speaker = new PassThrough();
    const resource = this.backend.createPcmResource(speaker);
    this.player(entry as CallEntry & { call: VoipCall }).play(resource);
    return { speaker, resource };
  }

  private startConnector(entry: CallEntry, connector: VoiceConnector) {
    if (!this.backend) return;
    const player = this.player(entry as CallEntry & { call: VoipCall });
    connector.answered({
      callId: entry.view.callId,
      voice: entry.call.receiver.subscribe(),
      play: () => this.newOutput(entry),
      cushionMs: this.options.bridgeCushionMs,
      recording: () => entry.mix,
    });
    player.on?.('buffering', () => connector.ranDry());
    this.options.logger.info(`VoIP: call ${entry.view.callId} is on its voice connector`);
  }

  private connectorFailed(entry: CallEntry, message: string) {
    entry.view.error = `bridge failed: ${message}`;
    this.options.logger.warn(`VoIP: ${entry.view.error}`);
    this.emit('voip.error', { callId: entry.view.callId, error: entry.view.error });
  }

  private playInto(entry: CallEntry, bytes: Buffer) {
    if (!this.backend || !entry.call) return;
    const player = this.player(entry as CallEntry & { call: VoipCall });
    const transcode = this.options.transcode ?? ((clip: Buffer) => transcodeToPcm(clip, this.options.ffmpegPath));
    const pcm = transcode(bytes);
    // The player goes quietly idle when its input fails, so the failure is reported from the input.
    pcm.once('error', (error) => {
      entry.view.error = `audio failed: ${error?.message ?? error}`;
      this.options.logger.warn(`VoIP: ${entry.view.error}`);
    });
    player.play(this.backend.createPcmResource(pcm));
    entry.view.played.clips++;
  }

  private onRelayStats(stats: RelaySendStats) {
    const up = [...this.entries.values()].filter(
      ({ view }) => view.status === 'active' || view.status === 'connecting',
    );
    // The engine does not say which call they are from.
    if (up.length > 1) return up.forEach(({ view }) => (view.relay.partial = true));
    for (const { view } of up) {
      view.relay.sentPackets += stats.sentPackets;
      view.relay.sentBytes += stats.sentBytes;
      view.relay.shedAll += stats.shedAll;
    }
  }

  private entry(callId: string): CallEntry {
    assertCallId(callId);
    const entry = this.entries.get(callId);
    if (!entry) throw new NotFoundException(`Call ${callId} not found`);
    return entry;
  }

  private liveEntry(callId: string): CallEntry & { call: VoipCall } {
    const entry = this.entry(callId);
    if (!entry.call || entry.call.status === 'ended')
      throw new BadRequestException(`Call ${callId} is not in progress`);
    return entry as CallEntry & { call: VoipCall };
  }

  private sessionEntry(sessionId: string): CallEntry {
    const entry = [...this.entries.values()].find(({ view }) => view.bridge && view.bridge.sessionId === sessionId);
    if (!entry) throw new NotFoundException(`There is no call with session ${sessionId}`);
    return entry;
  }

  private async connectorTransfer(entry: CallEntry, connector: VoiceConnector, { id, target }: TransferRequest) {
    const { transfer } = entry;
    if (transfer?.view.transferId === id && (transfer.pending || transfer.completed)) {
      // Any answer would be taken as the end of the one that goes on with that id.
      connector.view.ignoredMessages++;
      return;
    }
    try {
      if (transfer?.view.transferId === id) {
        // What comes late from the first phone would be taken as coming from the second.
        throw new TransferRefusedError(409, 'unavailable', 'the id was already used');
      }
      await this.requestTransfer(entry, { transferId: id, by: 'connector', target });
    } catch (error) {
      connector.transferStatus({ transferId: id, status: 'failed', reason: transferFailure(error) });
    }
  }

  private async requestTransfer(entry: CallEntry, request: TransferRequested): Promise<void> {
    const transfer = this.startTransfer(entry, request);
    const { target } = request;
    const callsHere = target.type === 'whatsapp';
    const { manager } = this;
    const stillOn = () => {
      if (!transfer.pending || this.manager !== manager) {
        throw new TransferRefusedError(400, 'unavailable', 'the call ended');
      }
    };
    let reservation: Reservation | undefined;
    try {
      await this.restoreSettings();
      const caller = await this.requireAllowedTransfer(entry, target);
      stillOn();
      if (!callsHere && !entry.connector) {
        throw new TransferRefusedError(
          503,
          'unavailable',
          'a phone is dialled by the voice connector, and there is none',
        );
      }
      reservation = this.quota.reserveTransfer(this.limits, caller, callsHere);
      await this.saveCalls();
      stillOn();
    } catch (error) {
      reservation?.release();
      reservation?.refund();
      transfer.move('failed', transferFailure(error));
      // Only here: a connector that asks without end is refused before, and would fill the log.
      this.options.logger.warn(`VoIP: transfer of ${entry.view.callId} refused: ${error?.message ?? error}`);
      if (reservation) await this.saveCalls().catch(() => undefined);
      throw error;
    }
    transfer.move('accepted');
    if (callsHere) void this.finishBeforeClosing(this.callPerson(entry, transfer, manager, reservation));
    else this.dialPhone(entry, transfer);
  }

  /** Takes the only transfer that a call can have. Nothing here waits, so two requests at once cannot both take it. */
  private startTransfer(entry: CallEntry, request: TransferRequested): CallTransfer<CallEntry> {
    if (entry.transferOf || entry.transfer?.pending || entry.transfer?.completed) {
      throw new TransferRefusedError(409, 'busy', 'the call is being transferred, or already was');
    }
    const { call, connector } = entry;
    if (entry.view.endedAt || call?.status !== 'active' || call.isGroup || (connector && !connector.available)) {
      throw new TransferRefusedError(400, 'unavailable', 'the call is not active, or it is a group call');
    }
    if (entry.transfersAsked >= MAX_TRANSFERS_PER_CALL) {
      throw new CallRefusedError('maxTransfersPerCall', `transfers asked for in this call: ${entry.transfersAsked}`);
    }
    entry.transfersAsked++;
    const transfer = new CallTransfer<CallEntry>(
      request,
      () => this.reportTransfer(entry, transfer),
      (reason) => this.failTransfer(transfer, reason),
    );
    entry.transfer = transfer;
    return transfer;
  }

  /** Returns who the call is with, for the limit per person. */
  private async requireAllowedTransfer(entry: CallEntry, target: TransferTarget): Promise<Caller> {
    const refuse = (why: string) => {
      throw new CallRefusedError('transferDestinations', `the number ending in ${target.number.slice(-4)} ${why}`);
    };
    if (!isAllowedTransfer(target, this.limits.transferDestinations)) refuse('is not allowed on this instance');
    const { peer } = entry.view;
    const { number, caller } = await this.identify(peer);
    const inPeer = /^([0-9]+)(:[0-9]+)?@s\.whatsapp\.net$/.exec(peer)?.[1];
    const onTheCall = [number, inPeer, this.options.ownNumber?.()];
    if (onTheCall.some((one) => one && isSameNumber('whatsapp', one, target.number))) refuse('is already on the call');
    return caller;
  }

  private reportTransfer(entry: CallEntry, { view, accepted }: CallTransfer<CallEntry>) {
    const { callId } = entry.view;
    entry.view.transfer = view;
    this.keep(entry);
    const { transferId, target, status, reason } = view;
    // The connector chooses its ids, and one could be a phone number.
    const id = view.by === 'connector' ? transferId.replace(/\d[\d_-]{3,}\d/g, (n) => `…${n.slice(-4)}`) : transferId;
    const to = `${target.type} …${target.number.slice(-4)}`;
    this.options.logger.info(`VoIP: transfer ${id} of ${callId} to ${to}: ${status}${reason ? ` (${reason})` : ''}`);
    this.emit('voip.transfer', { callId, ...view });
    // For a phone, the connector stays on the call: `dial_confirmed` tells it, and `completed` would send it away.
    if (accepted && !(status === 'completed' && target.type === 'phone')) entry.connector?.transferStatus(view);
  }

  private failTransfer(transfer: CallTransfer<CallEntry> | undefined, reason: TransferFailure) {
    if (transfer?.move('failed', reason)) this.dropLeg(transfer);
  }

  /** Calls whoever takes the call. The person goes on with whoever was speaking until they answer. */
  private async callPerson(
    entry: CallEntry,
    transfer: CallTransfer<CallEntry>,
    manager: VoipCallManager,
    reservation: Reservation,
  ): Promise<void> {
    const ringMs = RING_SECONDS * 1000;
    transfer.move('in_progress');
    transfer.within(ringMs, 'no_answer');
    let call: VoipCall;
    try {
      call = await manager.place(createJid(transfer.view.target.number));
    } catch (error) {
      reservation.release();
      // The engine may name who it was calling.
      const why = String(error?.message ?? error).replace(/\d{6,}/g, (n) => `…${n.slice(-4)}`);
      this.options.logger.warn(`VoIP: transfer of ${entry.view.callId} not placed: ${why}`);
      this.failTransfer(transfer, 'unavailable');
      // As in `place`: losing the session is not the fault of the person, who has few transfers a day.
      if (this.manager !== manager) {
        reservation.refund();
        await this.saveCalls().catch(() => undefined);
      }
      return;
    }
    const maxDurationSeconds = Math.max(1, (entry.endsAt - performance.now()) / 1000);
    const leg = this.track(call, 'outgoing', { maxDurationSeconds, transferOf: { entry, transfer } }, reservation);
    // While it was being placed there was nothing to hang up, so whatever ended the transfer left it to this.
    if (!transfer.pending && !transfer.completed) await this.endCall(leg, call);
    else if (leg.view.status !== 'connecting') transfer.within(ringMs, 'no_answer');
    else transfer.within(CONNECT_MS, 'unavailable');
  }

  private linkLeg(transferOf: CallEntry['transferOf'], leg: CallEntry) {
    const { entry, transfer } = transferOf;
    transfer.leg = leg;
    transfer.view.legCallId = leg.view.callId;
    leg.transferOf = transferOf;
    leg.view.transferOf = entry.view.callId;
  }

  /** Hangs up on whoever took the call, or was going to. */
  private dropLeg(transfer: CallTransfer<CallEntry>) {
    const { leg } = transfer;
    transfer.leg = undefined;
    if (leg && !leg.view.endedAt) void this.endCall(leg, leg.call);
  }

  /** One of two linked calls ended. The link goes first, or each would hang up the other for ever. */
  private unlink(entry: CallEntry, reason?: { by: string; reason?: string }) {
    if (entry.relay) {
      entry.relay.stop();
      const lateMs = Math.round(entry.relay.lateBytes / BYTES_PER_MS);
      if (lateMs) this.options.logger.warn(`VoIP: ${lateMs} ms of voice came late to ${entry.view.callId}`);
    }
    if (entry.transfer) this.dropLeg(entry.transfer);
    if (entry.transferOf?.transfer.leg !== entry) return;
    const { entry: first, transfer } = entry.transferOf;
    transfer.leg = undefined;
    if (transfer.completed) void this.endCall(first, first.call);
    else this.failTransfer(transfer, legFailure(reason));
  }

  /** Whoever takes the call has answered: the connector leaves and the two people hear each other. */
  private joinPeople({ entry, transfer }: CallEntry['transferOf'], leg: CallEntry) {
    const { connector } = entry;
    // They answered while they were being hung up on. The call may be on another transfer by now.
    if (!transfer.pending) return void this.endCall(leg, leg.call);
    if (entry.call.status !== 'active' || (connector && !connector.available)) {
      return this.failTransfer(transfer, 'abandoned');
    }
    transfer.move('completed');
    // From here on, nothing that the connector does can touch the call.
    entry.connector = undefined;
    connector?.close('transferred', { by: 'local', reason: 'transferred' });
    entry.mix?.clearAgent();
    entry.relay = new VoiceRelay(
      () => this.newOutput(entry),
      (voice) => entry.mix?.push('agent', voice),
    );
    leg.relay = new VoiceRelay(
      () => this.newOutput(leg),
      (voice) => entry.mix?.push('caller', voice),
    );
    entry.call.receiver.subscribe().on('data', (voice: Buffer) => leg.relay.push(voice));
    leg.call.receiver.subscribe().on('data', (voice: Buffer) => entry.relay.push(voice));
  }

  private dialPhone(entry: CallEntry, transfer: CallTransfer<CallEntry>) {
    const { transferId, target } = transfer.view;
    const maxSeconds = Math.max(1, Math.floor((entry.endsAt - performance.now()) / 1000));
    transfer.within(DIAL_REPLY_MS, 'unavailable');
    entry.connector.dial(transferId, target.number, RING_SECONDS, maxSeconds);
  }

  /** The connector dials, but what happened is decided here: only one of the two can be right about a late answer. */
  private onDialStatus(entry: CallEntry, connector: VoiceConnector, { id, status, reason }: DialStatus) {
    const { transfer } = entry;
    const known = transfer?.accepted && transfer.view.transferId === id && transfer.view.target.type === 'phone';
    if (known && transfer.completed) {
      // The phone hung up before the connector knew that it had the call: nobody is left on that side.
      if (status === 'failed') void this.endCall(entry, entry.call);
      return;
    }
    if (!known || !transfer.pending) {
      if (status === 'failed') return;
      connector.transferStatus({
        transferId: id,
        status: 'failed',
        reason: (known && transfer.view.reason) || 'unavailable',
      });
      return;
    }
    if (status === 'failed') return this.failTransfer(transfer, reason);
    if (transfer.view.status === 'accepted') {
      transfer.move('in_progress');
      transfer.within(DIAL_RESULT_MS, 'no_answer');
    }
    if (status === 'answered') {
      connector.confirmDial(id);
      transfer.move('completed');
    }
  }

  /** Forgets the oldest finished calls past MAX_FINISHED_CALLS. */
  private prune() {
    const finished = [...this.entries.values()]
      .filter((entry) => entry.view.endedAt)
      .sort((a, b) => a.view.endedAt.localeCompare(b.view.endedAt));
    for (const entry of finished.slice(0, Math.max(0, finished.length - MAX_FINISHED_CALLS))) {
      this.entries.delete(entry.view.callId);
    }
  }
}
