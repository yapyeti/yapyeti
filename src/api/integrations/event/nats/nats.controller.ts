// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { PrismaRepository } from '@api/repository/repository.service';
import { WAMonitoringService } from '@api/services/monitor.service';
import { configService, Log, Nats } from '@config/env.config';
import { Logger } from '@config/logger.config';
import { eventLogMetadata } from '@utils/omitApiKey';
import { connect, Events, NatsConnection, StringCodec } from 'nats';

import { EmitData, EventController, EventControllerInterface } from '../event.controller';

/** How much is kept for a server that is away. The client would keep all of it, and throw it away when it connects. */
const MAX_WAITING_BYTES = 16 * 1024 * 1024;
const FIRST_CONNECT_NOTICE_MS = 10_000;

export class NatsController extends EventController implements EventControllerInterface {
  public natsClient: NatsConnection | null = null;
  private readonly logger = new Logger('NatsController');
  private readonly sc = StringCodec();
  private isAway = false;
  private waiting: Array<{ instanceName: string; subject: string; payload: Uint8Array }> = [];
  private readonly waitingOf = new Map<string, number>();
  private waitingBytes = 0;
  private lost = 0;

  constructor(prismaRepository: PrismaRepository, waMonitor: WAMonitoringService) {
    super(prismaRepository, waMonitor, configService.get<Nats>('NATS')?.ENABLED, 'nats');
  }

  public async init(): Promise<void> {
    if (!this.status) {
      return;
    }

    try {
      const uri = configService.get<Nats>('NATS').URI;

      // Nobody waits for this: the API starts also without NATS, and the events go out from the moment it answers.
      const notice = setTimeout(
        () => this.logger.error('NATS does not answer. Its events are lost until it does'),
        FIRST_CONNECT_NOTICE_MS,
      );
      this.natsClient = await connect({
        servers: uri,
        waitOnFirstConnect: true,
        maxReconnectAttempts: -1,
        ignoreAuthErrorAbort: true,
      }).finally(() => clearTimeout(notice));

      this.logger.info('NATS initialized');
      void this.watch(this.natsClient);

      if (configService.get<Nats>('NATS')?.GLOBAL_ENABLED) {
        await this.initGlobalSubscriptions();
      }
    } catch (error) {
      this.logger.error('Failed to connect to NATS:');
      this.logger.error(error);
      throw error;
    }
  }

  private async watch(client: NatsConnection) {
    for await (const { type } of client.status()) {
      if (type === Events.Disconnect) {
        // It repeats with each attempt that fails.
        if (!this.isAway) this.logger.error('NATS disconnected. Trying to connect again');
        this.isAway = true;
      } else if (type === Events.Reconnect) {
        this.isAway = false;
        for (const { subject, payload } of this.waiting) {
          try {
            client.publish(subject, payload);
          } catch {
            // The server does not take one of this size.
            this.lost += 1;
          }
        }
        this.logger.info(`NATS connected again${this.lost ? `. Events lost meanwhile: ${this.lost}` : ''}`);
        this.waiting = [];
        this.waitingOf.clear();
        this.waitingBytes = 0;
        this.lost = 0;
      }
    }
  }

  private addWaiting(instanceName: string, bytes: number) {
    this.waitingBytes += bytes;
    this.waitingOf.set(instanceName, (this.waitingOf.get(instanceName) ?? 0) + bytes);
  }

  /** Makes room with the last events of the instance that has the most. False if that is the one that asks. */
  private makeRoom(instanceName: string, bytes: number): boolean {
    while (this.waitingBytes + bytes > MAX_WAITING_BYTES) {
      if (!this.lost) this.logger.error('Too many events wait for NATS: some are lost until it is back');
      this.lost += 1;
      const own = (this.waitingOf.get(instanceName) ?? 0) + bytes;
      const [largest, most] = [...this.waitingOf].reduce((a, b) => (b[1] > a[1] ? b : a), [instanceName, own]);
      if (largest === instanceName || most <= own) return false;

      const [dropped] = this.waiting.splice(this.waiting.map((event) => event.instanceName).lastIndexOf(largest), 1);
      this.addWaiting(largest, -dropped.payload.length);
    }
    return true;
  }

  private publish(instanceName: string, subject: string, message: object): boolean {
    const payload = this.sc.encode(JSON.stringify(message));
    if (this.isAway) {
      if (!this.makeRoom(instanceName, payload.length)) return false;
      this.addWaiting(instanceName, payload.length);
      this.waiting.push({ instanceName, subject, payload });
      return true;
    }
    this.natsClient.publish(subject, payload);
    return true;
  }

  public async emit({
    instanceName,
    origin,
    event,
    data,
    serverUrl,
    dateTime,
    sender,
    apiKey,
    integration,
    extra,
  }: EmitData): Promise<void> {
    if (integration && !integration.includes('nats')) {
      return;
    }

    if (!this.status || !this.natsClient) {
      return;
    }

    const instanceNats = await this.get(instanceName);
    const natsLocal = instanceNats?.events;
    const natsGlobal = configService.get<Nats>('NATS').GLOBAL_ENABLED;
    const natsEvents = configService.get<Nats>('NATS').EVENTS;
    const prefixKey = configService.get<Nats>('NATS').PREFIX_KEY;
    const we = event.replace(/[.-]/gm, '_').toUpperCase();
    const logEnabled = configService.get<Log>('LOG').LEVEL.includes('WEBHOOKS');

    const message = {
      ...(extra ?? {}),
      event,
      instance: instanceName,
      data,
      server_url: serverUrl,
      date_time: dateTime,
      sender,
      apikey: apiKey,
    };

    // Instância específica
    if (instanceNats?.enabled) {
      if (Array.isArray(natsLocal) && natsLocal.includes(we)) {
        const subject = `${instanceName}.${event.toLowerCase()}`;

        try {
          const isSent = this.publish(instanceName, subject, message);

          if (isSent && logEnabled) {
            const logData = {
              local: `${origin}.sendData-NATS`,
              ...eventLogMetadata(message),
            };
            this.logger.log(logData);
          }
        } catch (error) {
          this.logger.error(`Failed to publish to NATS (instance): ${error}`);
        }
      }
    }

    // Global
    if (natsGlobal && natsEvents[we]) {
      try {
        const subject = prefixKey ? `${prefixKey}.${event.toLowerCase()}` : event.toLowerCase();

        const isSent = this.publish(instanceName, subject, message);

        if (isSent && logEnabled) {
          const logData = {
            local: `${origin}.sendData-NATS-Global`,
            ...eventLogMetadata(message),
          };
          this.logger.log(logData);
        }
      } catch (error) {
        this.logger.error(`Failed to publish to NATS (global): ${error}`);
      }
    }
  }

  private async initGlobalSubscriptions(): Promise<void> {
    this.logger.info('Initializing global subscriptions');

    const events = configService.get<Nats>('NATS').EVENTS;
    const prefixKey = configService.get<Nats>('NATS').PREFIX_KEY;

    if (!events) {
      this.logger.warn('No events to initialize on NATS');
      return;
    }

    const eventKeys = Object.keys(events);

    for (const event of eventKeys) {
      if (events[event] === false) continue;

      const subject = prefixKey ? `${prefixKey}.${event.toLowerCase()}` : event.toLowerCase();

      // Criar uma subscription para cada evento
      try {
        const subscription = this.natsClient.subscribe(subject);
        this.logger.info(`Subscribed to: ${subject}`);

        // Processar mensagens (exemplo básico)
        (async () => {
          for await (const msg of subscription) {
            try {
              const data = JSON.parse(this.sc.decode(msg.data));
              // Aqui você pode adicionar a lógica de processamento
              this.logger.debug(`Received message on ${subject}:`);
              this.logger.debug(eventLogMetadata(data));
            } catch (error) {
              this.logger.error(`Error processing message on ${subject}:`);
              this.logger.error(error);
            }
          }
        })();
      } catch (error) {
        this.logger.error(`Failed to subscribe to ${subject}:`);
        this.logger.error(error);
      }
    }
  }
}
