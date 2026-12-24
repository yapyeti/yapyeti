// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { shortErrorReason } from '@api/integrations/channel/whatsapp/helpers/dbError.helper';
import { KafkaController } from '@api/integrations/event/kafka/kafka.controller';
import { NatsController } from '@api/integrations/event/nats/nats.controller';
import { PusherController } from '@api/integrations/event/pusher/pusher.controller';
import { RabbitmqController } from '@api/integrations/event/rabbitmq/rabbitmq.controller';
import { SqsController } from '@api/integrations/event/sqs/sqs.controller';
import { WebhookController } from '@api/integrations/event/webhook/webhook.controller';
import { WebsocketController } from '@api/integrations/event/websocket/websocket.controller';
import { PrismaRepository } from '@api/repository/repository.service';
import { WAMonitoringService } from '@api/services/monitor.service';
import { Logger } from '@config/logger.config';
import { Server } from 'http';

export class EventManager {
  private readonly logger = new Logger('EventManager');
  private prismaRepository: PrismaRepository;
  private waMonitor: WAMonitoringService;
  private websocketController: WebsocketController;
  private webhookController: WebhookController;
  private rabbitmqController: RabbitmqController;
  private natsController: NatsController;
  private sqsController: SqsController;
  private pusherController: PusherController;
  private kafkaController: KafkaController;

  constructor(prismaRepository: PrismaRepository, waMonitor: WAMonitoringService) {
    this.prisma = prismaRepository;
    this.monitor = waMonitor;

    this.websocket = new WebsocketController(prismaRepository, waMonitor);
    this.webhook = new WebhookController(prismaRepository, waMonitor);
    this.rabbitmq = new RabbitmqController(prismaRepository, waMonitor);
    this.nats = new NatsController(prismaRepository, waMonitor);
    this.sqs = new SqsController(prismaRepository, waMonitor);
    this.pusher = new PusherController(prismaRepository, waMonitor);
    this.kafka = new KafkaController(prismaRepository, waMonitor);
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

  public set websocket(websocket: WebsocketController) {
    this.websocketController = websocket;
  }

  public get websocket() {
    return this.websocketController;
  }

  public set webhook(webhook: WebhookController) {
    this.webhookController = webhook;
  }

  public get webhook() {
    return this.webhookController;
  }

  public set rabbitmq(rabbitmq: RabbitmqController) {
    this.rabbitmqController = rabbitmq;
  }

  public get rabbitmq() {
    return this.rabbitmqController;
  }

  public set nats(nats: NatsController) {
    this.natsController = nats;
  }

  public get nats() {
    return this.natsController;
  }

  public set sqs(sqs: SqsController) {
    this.sqsController = sqs;
  }

  public get sqs() {
    return this.sqsController;
  }

  public set pusher(pusher: PusherController) {
    this.pusherController = pusher;
  }
  public get pusher() {
    return this.pusherController;
  }

  public set kafka(kafka: KafkaController) {
    this.kafkaController = kafka;
  }
  public get kafka() {
    return this.kafkaController;
  }

  public init(httpServer: Server): void {
    this.websocket.init(httpServer);
    this.rabbitmq.init();
    this.nats.init();
    this.sqs.init();
    this.pusher.init();
    this.kafka.init();
  }

  public async emit(eventData: {
    instanceName: string;
    origin: string;
    event: string;
    data: object;
    serverUrl: string;
    dateTime: string;
    sender: string;
    apiKey?: string;
    local?: boolean;
    integration?: string[];
    extra?: Record<string, any>;
  }): Promise<void> {
    // Each one on its own: one that fails, or waits for its server, does not keep the event from the others.
    const transports = {
      websocket: this.websocket,
      rabbitmq: this.rabbitmq,
      nats: this.nats,
      sqs: this.sqs,
      webhook: this.webhook,
      pusher: this.pusher,
      kafka: this.kafka,
    };
    await Promise.all(
      Object.entries(transports).map(async ([name, transport]) => {
        try {
          await transport.emit(eventData);
        } catch (error) {
          this.logger.error(`Event ${eventData.event} not sent through ${name}: ${shortErrorReason(error)}`);
        }
      }),
    );
  }

  /**
   * The settings that come when an instance is created. Naming a channel turns it on, unless it says `enabled: false`:
   * then it is stored if it is complete, and left out if it is not.
   */
  public async setInstance(instanceName: string, data: any): Promise<any> {
    const isOn = (settings: { enabled?: boolean }) => settings.enabled !== false;

    if (data.websocket) {
      await this.websocket.set(instanceName, {
        websocket: {
          enabled: isOn(data.websocket),
          events: data.websocket?.events,
        },
      });
    }

    if (data.rabbitmq) {
      await this.rabbitmq.set(instanceName, {
        rabbitmq: {
          enabled: isOn(data.rabbitmq),
          events: data.rabbitmq?.events,
        },
      });
    }

    if (data.nats) {
      await this.nats.set(instanceName, {
        nats: {
          enabled: isOn(data.nats),
          events: data.nats?.events,
        },
      });
    }

    if (data.sqs) {
      await this.sqs.set(instanceName, {
        sqs: {
          enabled: isOn(data.sqs),
          events: data.sqs?.events,
        },
      });
    }

    if (data.webhook && (isOn(data.webhook) || data.webhook.url)) {
      await this.webhook.set(instanceName, {
        webhook: {
          enabled: isOn(data.webhook),
          events: data.webhook?.events,
          url: data.webhook?.url,
          headers: data.webhook?.headers,
          base64: data.webhook?.base64,
          byEvents: data.webhook?.byEvents,
        },
      });
    }

    const { appId, key, secret, cluster } = data.pusher ?? {};
    if (data.pusher && (isOn(data.pusher) || (appId && key && secret && cluster))) {
      await this.pusher.set(instanceName, {
        pusher: {
          enabled: isOn(data.pusher),
          events: data.pusher?.events,
          appId: data.pusher?.appId,
          key: data.pusher?.key,
          secret: data.pusher?.secret,
          cluster: data.pusher?.cluster,
          useTLS: data.pusher?.useTLS,
        },
      });
    }

    if (data.kafka) {
      await this.kafka.set(instanceName, {
        kafka: {
          enabled: isOn(data.kafka),
          events: data.kafka?.events,
        },
      });
    }
  }
}
