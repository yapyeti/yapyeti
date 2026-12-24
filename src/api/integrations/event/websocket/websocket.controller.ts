// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { PrismaRepository } from '@api/repository/repository.service';
import { WAMonitoringService } from '@api/services/monitor.service';
import { Auth, configService, Cors, Log, Websocket } from '@config/env.config';
import { Logger } from '@config/logger.config';
import { eventLogMetadata } from '@utils/omitApiKey';
import { Server } from 'http';
import { Server as SocketIO, type Socket } from 'socket.io';

import { EmitData, EventController, EventControllerInterface } from '../event.controller';

const GLOBAL_ROOM = 'global-key';
const instanceRoom = (instanceId: string) => `instance:${instanceId}`;

export class WebsocketController extends EventController implements EventControllerInterface {
  private io: SocketIO;
  private corsConfig: Array<any>;
  private readonly logger = new Logger('WebsocketController');

  constructor(prismaRepository: PrismaRepository, waMonitor: WAMonitoringService) {
    super(prismaRepository, waMonitor, configService.get<Websocket>('WEBSOCKET')?.ENABLED, 'websocket');

    this.cors = configService.get<Cors>('CORS').ORIGIN;
  }

  public init(httpServer: Server): void {
    if (!this.status) {
      return;
    }

    this.socket = new SocketIO(httpServer, {
      cors: { origin: this.cors },
      // The ones of an instance are not taken away: see `openNamespace`.
      cleanupEmptyChildNamespaces: true,
      // The key may also come in the "auth" payload, which only exists later, so here only a wrong key is rejected.
      allowRequest: async (req, callback) => {
        try {
          const apiKey = new URL(req.url || '', 'http://localhost').searchParams.get('apikey') || req.headers.apikey;
          if (!apiKey || (await this.accessRooms(apiKey))) return callback(null, true);

          this.logger.error('Connection rejected: invalid apiKey');
          callback('Invalid apiKey', false);
        } catch (error) {
          this.logger.error('Authentication error:');
          this.logger.error(error);
          callback('Authentication error', false);
        }
      },
    });

    // Every namespace is closed, also the ones created later, by the first event or the first client of an instance.
    this.socket.use((socket, next) => this.authorize(socket, next));
    this.socket.on('new_namespace', (namespace) => namespace.use((socket, next) => this.authorize(socket, next)));
    this.socket.of((namespace, _auth, next) => void this.openNamespace(namespace).then(() => next(null, true)));

    this.socket.on('connection', (socket) => {
      this.logger.info('User connected');

      socket.on('disconnect', () => {
        this.logger.info('User disconnected');
      });
    });

    if (configService.get<Websocket>('WEBSOCKET').ALLOWED_HOSTS) {
      this.logger.info('WEBSOCKET_ALLOWED_HOSTS does not open the WebSocket any more: every client needs an apikey');
    }

    this.logger.info('Socket.io initialized');
  }

  /** Rooms whose events the key may read, or null when the key is not valid. */
  private async accessRooms(apiKey: unknown): Promise<string[] | null> {
    if (typeof apiKey !== 'string' || !apiKey) return null;
    if (apiKey === configService.get<Auth>('AUTHENTICATION').API_KEY.KEY) return [GLOBAL_ROOM];

    const instances = await this.prismaRepository.instance.findMany({ where: { token: apiKey }, select: { id: true } });
    return instances.length > 0 ? instances.map(({ id }) => instanceRoom(id)) : null;
  }

  /** While the server starts, the instance may only be in the database. */
  private async instanceIdOf(namespace: string): Promise<string | undefined> {
    const name = namespace.slice(1);
    const loaded = this.monitor.waInstances[name]?.instanceId;
    if (loaded || !name) return loaded;

    try {
      const found = await this.prismaRepository.instance.findUnique({
        where: { name },
        select: { id: true, name: true },
      });
      // MySQL takes "Shop" and "shop" for the same: each way of writing it would open an address that nobody uses.
      return found?.name === name ? found.id : undefined;
    } catch (error) {
      this.logger.error(error);
    }
  }

  /**
   * The one of an instance stays open, so its clients do not have to wait for an event. Any other is open only until
   * its client is refused.
   */
  private async openNamespace(namespace: string): Promise<void> {
    if (await this.instanceIdOf(namespace)) this.socket.of(namespace);
  }

  private async authorize(socket: Socket, next: (error?: Error) => void) {
    try {
      const { query, headers, auth } = socket.handshake;
      const rooms = await this.accessRooms(query.apikey || headers.apikey || auth?.apikey);
      if (!rooms) return next(new Error('Invalid apiKey'));

      if (socket.nsp.name !== '/') {
        const instanceId = await this.instanceIdOf(socket.nsp.name);
        const isGlobal = rooms.includes(GLOBAL_ROOM);
        if (!isGlobal && !rooms.includes(instanceRoom(instanceId))) return next(new Error('Invalid apiKey'));
        // It does not try again.
        if (!instanceId) return next(new Error('Invalid namespace'));
      }

      await socket.join(rooms);
      next();
    } catch (error) {
      this.logger.error('Authentication error:');
      this.logger.error(error);
      next(new Error('Authentication error'));
    }
  }

  private set cors(cors: Array<any>) {
    this.corsConfig = cors;
  }

  private get cors(): string | Array<any> {
    return this.corsConfig?.includes('*') ? '*' : this.corsConfig;
  }

  private set socket(socket: SocketIO) {
    this.io = socket;
  }

  public get socket(): SocketIO {
    return this.io;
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
    if (integration && !integration.includes('websocket')) {
      return;
    }

    if (!this.status) {
      return;
    }

    const configEv = event.replace(/[.-]/gm, '_').toUpperCase();
    const logEnabled = configService.get<Log>('LOG').LEVEL.includes('WEBSOCKET');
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

    const rooms = [GLOBAL_ROOM, instanceRoom(this.monitor.waInstances[instanceName]?.instanceId)];

    if (configService.get<Websocket>('WEBSOCKET')?.GLOBAL_EVENTS) {
      this.socket.to(rooms).emit(event, message);

      if (logEnabled) {
        this.logger.log({ local: `${origin}.sendData-WebsocketGlobal`, ...eventLogMetadata(message) });
      }
    }

    try {
      const instance = await this.get(instanceName);

      if (!instance?.enabled) {
        return;
      }

      if (Array.isArray(instance?.events) && instance?.events.includes(configEv)) {
        this.socket.of(`/${instanceName}`).to(rooms).emit(event, message);

        if (logEnabled) {
          this.logger.log({ local: `${origin}.sendData-Websocket`, ...eventLogMetadata(message) });
        }
      }
    } catch (err) {
      if (logEnabled) {
        this.logger.log(err);
      }
    }
  }
}
