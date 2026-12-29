// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { isDatabaseUnavailable } from '@api/integrations/channel/whatsapp/helpers/dbError.helper';
import { EventDto } from '@api/integrations/event/event.dto';
import { PrismaRepository } from '@api/repository/repository.service';
import { WAMonitoringService } from '@api/services/monitor.service';
import { wa } from '@api/types/wa.types';

export type EmitData = {
  instanceName: string;
  origin: string;
  event: string;
  data: any;
  serverUrl: string;
  dateTime: string;
  sender: string;
  apiKey?: string;
  local?: boolean;
  integration?: string[];
  extra?: Record<string, any>;
};

export interface EventControllerInterface {
  set(instanceName: string, data: any): Promise<any>;
  get(instanceName: string): Promise<any>;
  emit({
    instanceName,
    origin,
    event,
    data,
    serverUrl,
    dateTime,
    sender,
    apiKey,
    local,
    extra,
  }: EmitData): Promise<void>;
}

export class EventController {
  public prismaRepository: PrismaRepository;
  protected waMonitor: WAMonitoringService;
  private integrationStatus: boolean;
  private integrationName: string;
  /** Last configuration read of each instance, by id. */
  private readonly lastRead = new Map<string, wa.LocalEvent | null>();

  constructor(
    prismaRepository: PrismaRepository,
    waMonitor: WAMonitoringService,
    integrationStatus: boolean,
    integrationName: string,
  ) {
    this.prisma = prismaRepository;
    this.monitor = waMonitor;
    this.status = integrationStatus;
    this.name = integrationName;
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

  public set name(name: string) {
    this.integrationName = name;
  }

  public get name() {
    return this.integrationName;
  }

  public set status(status: boolean) {
    this.integrationStatus = status;
  }

  public get status() {
    return this.integrationStatus;
  }

  /** Turned off, no events. Turned on without naming any, all of them. */
  protected completeEvents(data: EventDto) {
    const settings = data[this.name];
    // Written out: '@exceptions' loads the routes, which load this file.
    if (!settings) throw { status: 400, error: 'Bad Request', message: [`"${this.name}" is required`] };

    if (!settings.enabled) settings.events = [];
    else if (!settings.events?.length) settings.events = EventController.events;
    else settings.events = EventController.normalizeEvents(settings.events);
  }

  public async set(instanceName: string, data: EventDto): Promise<wa.LocalEvent> {
    if (!this.status) {
      return;
    }

    this.completeEvents(data);

    return this.prisma[this.name].upsert({
      where: {
        instanceId: this.monitor.waInstances[instanceName].instanceId,
      },
      update: {
        enabled: data[this.name]?.enabled,
        events: data[this.name].events,
      },
      create: {
        enabled: data[this.name]?.enabled,
        events: data[this.name].events,
        instanceId: this.monitor.waInstances[instanceName].instanceId,
      },
    });
  }

  public async get(instanceName: string): Promise<wa.LocalEvent> {
    if (!this.status) {
      return;
    }

    if (undefined === this.monitor.waInstances[instanceName]) {
      return null;
    }

    const { instanceId } = this.monitor.waInstances[instanceName];
    try {
      const data = (await this.prisma[this.name].findUnique({ where: { instanceId } })) ?? null;
      this.lastRead.set(instanceId, data);
      return data;
    } catch (error) {
      // Nobody can change it while the database is down, and without it the event would be lost.
      if (isDatabaseUnavailable(error) && this.lastRead.has(instanceId)) return this.lastRead.get(instanceId);
      throw error;
    }
  }

  public static readonly events = [
    'APPLICATION_STARTUP',
    'QRCODE_UPDATED',
    'MESSAGES_SET',
    'MESSAGES_UPSERT',
    'MESSAGES_EDITED',
    'MESSAGES_UPDATE',
    'MESSAGES_DELETE',
    'SEND_MESSAGE',
    'SEND_MESSAGE_UPDATE',
    'CONTACTS_SET',
    'CONTACTS_UPSERT',
    'CONTACTS_UPDATE',
    'PRESENCE_UPDATE',
    'CHATS_SET',
    'CHATS_UPSERT',
    'CHATS_UPDATE',
    'CHATS_DELETE',
    'GROUPS_UPSERT',
    'GROUPS_UPDATE',
    'GROUP_PARTICIPANTS_UPDATE',
    'GROUP_JOIN_REQUEST',
    'ACCOUNT_LIMITS_UPDATE',
    'CONNECTION_UPDATE',
    'LABELS_EDIT',
    'LABELS_ASSOCIATION',
    'CALL',
    'TYPEBOT_START',
    'TYPEBOT_CHANGE_STATUS',
    'MESSAGING_HISTORY_SET',
    'REMOVE_INSTANCE',
    'LOGOUT_INSTANCE',
    'INSTANCE_CREATE',
    'INSTANCE_DELETE',
    'STATUS_INSTANCE',
  ];

  // Old event names still accepted on input; they are stored under the current name.
  public static readonly legacyEvents: Record<string, string> = { GROUP_UPDATE: 'GROUPS_UPDATE' };

  public static readonly acceptedEvents = [...EventController.events, ...Object.keys(EventController.legacyEvents)];

  public static normalizeEvents(events: string[]): string[] {
    return [...new Set(events.map((event) => EventController.legacyEvents[event] ?? event))];
  }
}
