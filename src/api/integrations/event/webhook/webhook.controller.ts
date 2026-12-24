// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { isDatabaseUnavailable, shortErrorReason } from '@api/integrations/channel/whatsapp/helpers/dbError.helper';
import { EventDto } from '@api/integrations/event/event.dto';
import { PrismaRepository } from '@api/repository/repository.service';
import { WAMonitoringService } from '@api/services/monitor.service';
import { wa } from '@api/types/wa.types';
import { configService, Log, Webhook } from '@config/env.config';
import { Logger } from '@config/logger.config';
import { PRODUCT } from '@config/product.config';
import { discardBody } from '@utils/outboundHttp';
import { isInternalAddressError, isInternalUrl, publicHttpAgents } from '@utils/publicHttpAgents';
import axios, { AxiosInstance, CreateAxiosDefaults } from 'axios';
import * as jwt from 'jsonwebtoken';
import { setTimeout as wait } from 'timers/promises';

import { EmitData, EventController, EventControllerInterface } from '../event.controller';
import { chatOf, type PendingWebhook, pendingWebhooks } from './pending-webhooks';

/** Between two attempts to read the settings of an instance while the database is down. */
const DATABASE_RETRY_MS = 1000;
const URL_CHECK_MS = 2000;
const MAX_REDIRECTING = 1000;
const INTERNAL_URL =
  'The url is of an internal network: nothing is sent there unless the server has OUTBOUND_ALLOW_PRIVATE_NETWORK=true';
/** Reads that wait for the database, one for all the events of an instance. */
const waitingSettings = new WeakMap<WebhookController, Map<string, Promise<wa.LocalWebHook>>>();

function logOrigin(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return 'invalid URL';
  }
}

export class WebhookController extends EventController implements EventControllerInterface {
  private readonly logger = new Logger('WebhookController');
  private readonly redirecting = new Set<string>();

  constructor(prismaRepository: PrismaRepository, waMonitor: WAMonitoringService) {
    super(prismaRepository, waMonitor, true, 'webhook');
  }

  override async set(instanceName: string, data: EventDto): Promise<wa.LocalWebHook & { warnings?: string[] }> {
    this.completeEvents(data);

    const saved = await this.prisma.webhook.upsert({
      where: {
        instanceId: this.monitor.waInstances[instanceName].instanceId,
      },
      update: {
        enabled: data.webhook?.enabled,
        events: data.webhook?.events,
        url: data.webhook?.url,
        headers: data.webhook?.headers,
        webhookBase64: data.webhook.base64,
        webhookByEvents: data.webhook.byEvents,
      },
      create: {
        enabled: data.webhook?.enabled,
        events: data.webhook?.events,
        instanceId: this.monitor.waInstances[instanceName].instanceId,
        url: data.webhook?.url,
        headers: data.webhook?.headers,
        webhookBase64: data.webhook.base64,
        webhookByEvents: data.webhook.byEvents,
      },
    });
    // The channel keeps its own copy, to know if the files go inside.
    await this.monitor.waInstances[instanceName].loadWebhook?.();
    if (!saved.enabled || !(await this.neverArrives(saved.url))) return saved;
    return { ...saved, warnings: [INTERNAL_URL] };
  }

  private neverArrives(url: string): Promise<boolean> {
    // A name that takes long to look up does not hold the answer.
    return Promise.race([isInternalUrl(url), wait(URL_CHECK_MS, false, { ref: false })]);
  }

  /**
   * The settings when the event happened: an instance that is being removed has none later. If they cannot be read
   * because the database is down, the event waits for it.
   */
  private async settingsOf(instanceName: string): Promise<wa.LocalWebHook> {
    try {
      return (await this.get(instanceName)) as wa.LocalWebHook;
    } catch (error) {
      if (!isDatabaseUnavailable(error)) throw error;
    }

    const waiting = waitingSettings.get(this) ?? new Map<string, Promise<wa.LocalWebHook>>();
    waitingSettings.set(this, waiting);
    if (!waiting.has(instanceName)) {
      const read = async () => {
        for (;;) {
          await new Promise((resolve) => setTimeout(resolve, DATABASE_RETRY_MS));
          try {
            return (await this.get(instanceName)) as wa.LocalWebHook;
          } catch (error) {
            if (!isDatabaseUnavailable(error)) throw error;
          }
        }
      };
      waiting.set(
        instanceName,
        read().finally(() => waiting.delete(instanceName)),
      );
    }
    return waiting.get(instanceName);
  }

  /** It ends when the event was delivered, or given up, and never fails. */
  public async emit(eventData: EmitData): Promise<void> {
    const { instanceName, integration, event, data, local } = eventData;
    if (integration && !integration.includes('webhook')) {
      return;
    }

    const isGlobal = configService.get<Webhook>('WEBHOOK').GLOBAL?.ENABLED;
    if (!local && !isGlobal) return;

    const instanceId = this.monitor.waInstances[instanceName]?.instanceId;
    const settings = this.settingsOf(instanceName);
    const chat = chatOf(instanceName, data) ?? event;

    const deliver = (target: string, send: (instance: wa.LocalWebHook, pending: PendingWebhook) => Promise<void>) =>
      pendingWebhooks.add({ target, instanceName, chat, data }, async (pending) => {
        try {
          await send(await pending.orDropped(settings), pending);
        } catch (error) {
          if (pending.signal.aborted) return;
          this.logger.error({ local: `${eventData.origin}.sendData-Webhook`, event, reason: shortErrorReason(error) });
        }
      });

    await Promise.all([
      local && deliver('local', (instance, pending) => this.sendLocal(eventData, instanceId, instance, pending)),
      isGlobal && deliver('global', (instance, pending) => this.sendGlobal(eventData, instance, pending)),
    ]);
  }

  private eventNames(event: string) {
    const we = event.replace(/[.-]/gm, '_').toUpperCase();
    return { we, transformedWe: we.replace(/_/gm, '-').toLowerCase() };
  }

  private bodyOf({ event, instanceName, data, dateTime, sender, serverUrl, apiKey, extra }: EmitData, url?: string) {
    const { URL } = configService.get<Webhook>('WEBHOOK').GLOBAL;
    return {
      ...(extra ?? {}),
      event,
      instance: instanceName,
      data,
      destination: url || `${URL}/${this.eventNames(event).transformedWe}`,
      date_time: dateTime,
      sender,
      server_url: serverUrl,
      apikey: apiKey,
    };
  }

  private async sendLocal(
    eventData: EmitData,
    instanceId: string,
    instance: wa.LocalWebHook,
    pending: PendingWebhook,
  ): Promise<void> {
    const { instanceName, origin, event, serverUrl } = eventData;
    const { we, transformedWe } = this.eventNames(event);
    if (!instance?.enabled || !Array.isArray(instance.events) || !instance.events.includes(we)) return;

    const baseURL = instance.webhookByEvents ? `${instance.url}/${transformedWe}` : instance.url;
    this.logDelivery(`${origin}.sendData-Webhook`, baseURL, eventData);
    if (!/^(https?:\/\/)/.test(instance.url)) return;

    const webhookData = this.bodyOf(eventData, instance.url);
    if (!(await pending.turn())) return;

    try {
      const { jwt_key: jwtKey, ...webhookHeaders } = (instance.headers as Record<string, string>) || {};
      const authorization = () => `Bearer ${this.generateJwtToken(jwtKey)}`;
      if (jwtKey !== undefined) webhookHeaders['Authorization'] = authorization();

      const httpService = axios.create({
        ...publicHttpAgents(),
        ...this.requestOptions(instance.url),
        baseURL,
        // Custom headers for better webhook tracking and debugging
        headers: {
          ...webhookHeaders,
          'Content-Type': 'application/json',
          'X-Instance-ID': instanceId,
          'X-Instance-Name': instanceName,
          'X-Event-Type': event,
          'X-Timestamp': Date.now().toString(),
          'User-Agent': `${PRODUCT.NAME}-Webhook/${PRODUCT.VERSION}`,
        },
      });
      // The token lasts less than all the attempts: each one takes its own.
      if (jwtKey !== undefined)
        httpService.interceptors.request.use((request) => {
          request.headers.set('Authorization', authorization());
          return request;
        });

      await this.retryWebhookRequest(
        httpService,
        webhookData,
        `${origin}.sendData-Webhook`,
        baseURL,
        serverUrl,
        pending,
      );
    } catch (error) {
      this.logFailure(`${origin}.sendData-Webhook`, baseURL, serverUrl, error, pending);
    }
  }

  private async sendGlobal(eventData: EmitData, instance: wa.LocalWebHook, pending: PendingWebhook): Promise<void> {
    const { origin, event, serverUrl } = eventData;
    const { we, transformedWe } = this.eventNames(event);
    const { GLOBAL, EVENTS } = configService.get<Webhook>('WEBHOOK');
    if (!EVENTS[we]) return;

    const globalURL = GLOBAL.WEBHOOK_BY_EVENTS ? `${GLOBAL.URL}/${transformedWe}` : GLOBAL.URL;
    this.logDelivery(`${origin}.sendData-Webhook-Global`, globalURL, eventData);
    if (!/^(https?:\/\/)/.test(globalURL)) return;

    const webhookData = this.bodyOf(eventData, instance?.url);
    if (!(await pending.turn())) return;

    try {
      await this.retryWebhookRequest(
        axios.create({ ...this.requestOptions(GLOBAL.URL), baseURL: globalURL }),
        webhookData,
        `${origin}.sendData-Webhook-Global`,
        globalURL,
        serverUrl,
        pending,
      );
    } catch (error) {
      this.logFailure(`${origin}.sendData-Webhook-Global`, globalURL, serverUrl, error, pending);
    }
  }

  /** The status answers whether the event arrived. What comes after it is not read: it can be of any size. */
  private requestOptions(url: string): CreateAxiosDefaults {
    return {
      timeout: configService.get<Webhook>('WEBHOOK').REQUEST?.TIMEOUT_MS ?? 30000,
      responseType: 'stream',
      decompress: false,
      // 301, 302 and 303 become an empty GET. Whoever answers may have kept the event before, or not.
      beforeRedirect: ({ method }) => {
        if (method !== 'POST') this.warnOfRedirect(url);
      },
    };
  }

  /** Once for each address, not for each event. */
  private warnOfRedirect(url: string) {
    if (this.redirecting.has(url)) return;
    if (this.redirecting.size >= MAX_REDIRECTING) this.redirecting.clear();
    this.redirecting.add(url);
    this.logger.warn({
      message: 'O endereço do webhook redireciona e o evento pode não chegar. Escreva o endereço final',
      url: logOrigin(url),
    });
  }

  private logDelivery(local: string, url: string, { event, instanceName }: EmitData) {
    if (!configService.get<Log>('LOG').LEVEL.includes('WEBHOOKS')) return;
    this.logger.log({ local, url: logOrigin(url), event, instance: instanceName });
  }

  private logFailure(local: string, url: string, serverUrl: string, error: any, { signal }: PendingWebhook) {
    // Whoever dropped it has already said so.
    if (signal.aborted) return;
    this.logger.error({
      local,
      message: `Todas as tentativas falharam`,
      hostName: error?.hostname,
      syscall: error?.syscall,
      code: error?.code,
      error: error?.errno,
      name: error?.name,
      url: logOrigin(url),
      server_url: logOrigin(serverUrl),
    });
  }

  private async retryWebhookRequest(
    httpService: AxiosInstance,
    webhookData: any,
    origin: string,
    baseURL: string,
    serverUrl: string,
    pending: PendingWebhook,
  ): Promise<void> {
    const { signal } = pending;
    const webhookConfig = configService.get<Webhook>('WEBHOOK');
    const maxRetryAttempts = webhookConfig.RETRY?.MAX_ATTEMPTS ?? 10;
    const initialDelay = webhookConfig.RETRY?.INITIAL_DELAY_SECONDS ?? 5;
    const useExponentialBackoff = webhookConfig.RETRY?.USE_EXPONENTIAL_BACKOFF ?? true;
    const maxDelay = webhookConfig.RETRY?.MAX_DELAY_SECONDS ?? 300;
    const jitterFactor = webhookConfig.RETRY?.JITTER_FACTOR ?? 0.2;
    const nonRetryableStatusCodes = webhookConfig.RETRY?.NON_RETRYABLE_STATUS_CODES ?? [400, 401, 403, 404, 422];

    let attempts = 0;

    while (attempts < maxRetryAttempts) {
      try {
        pending.isSending = true;
        const response = await httpService.post('', webhookData, { signal });
        discardBody(response?.data);
        if (attempts > 0) {
          this.logger.log({
            local: `${origin}`,
            message: `Sucesso no envio após ${attempts + 1} tentativas`,
            url: logOrigin(baseURL),
          });
        }
        return;
      } catch (error) {
        attempts++;
        pending.isSending = false;
        discardBody(error?.response?.data);
        if (signal.aborted) throw error;

        if (isInternalAddressError(error)) {
          this.logger.error({
            local: `${origin}`,
            message:
              'O endereço é interno. Cancelando retentativas. Para permitir, defina OUTBOUND_ALLOW_PRIVATE_NETWORK=true',
            url: logOrigin(baseURL),
          });
          throw error;
        }

        const isTimeout = error.code === 'ECONNABORTED';

        if (error?.response?.status && nonRetryableStatusCodes.includes(error.response.status)) {
          this.logger.error({
            local: `${origin}`,
            message: `Erro não recuperável (${error.response.status}). Cancelando retentativas.`,
            statusCode: error?.response?.status,
            url: logOrigin(baseURL),
            server_url: logOrigin(serverUrl),
          });
          throw error;
        }

        this.logger.error({
          local: `${origin}`,
          message: `Tentativa ${attempts}/${maxRetryAttempts} falhou: ${isTimeout ? 'Timeout da requisição' : 'Falha no envio'}`,
          hostName: error?.hostname,
          syscall: error?.syscall,
          code: error?.code,
          isTimeout,
          statusCode: error?.response?.status,
          error: error?.errno,
          name: error?.name,
          url: logOrigin(baseURL),
          server_url: logOrigin(serverUrl),
        });

        if (attempts === maxRetryAttempts) {
          throw error;
        }

        let nextDelay = initialDelay;
        if (useExponentialBackoff) {
          nextDelay = Math.min(initialDelay * Math.pow(2, attempts - 1), maxDelay);

          const jitter = nextDelay * jitterFactor * (Math.random() * 2 - 1);
          nextDelay = Math.max(initialDelay, nextDelay + jitter);
        }

        this.logger.log({
          local: `${origin}`,
          message: `Aguardando ${nextDelay.toFixed(1)} segundos antes da próxima tentativa`,
          url: logOrigin(baseURL),
        });

        await wait(nextDelay * 1000, undefined, { signal });
      }
    }
  }

  private generateJwtToken(authToken: string): string {
    try {
      const payload = {
        iat: Math.floor(Date.now() / 1000),
        exp: Math.floor(Date.now() / 1000) + 600, // 10 min expiration
        app: 'evolution',
        action: 'webhook',
      };

      const token = jwt.sign(payload, authToken, { algorithm: 'HS256' });
      return token;
    } catch (error) {
      this.logger.error({
        local: 'WebhookController.generateJwtToken',
        message: `JWT generation failed`,
      });
      throw error;
    }
  }
}
