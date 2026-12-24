// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
// Import this first from sentry instrument!
import '@utils/instrumentSentry';

// Now import other modules
import { ProviderFiles } from '@api/provider/sessions';
import { PrismaRepository } from '@api/repository/repository.service';
import { HttpStatus, router } from '@api/routes/index.router';
import { eventManager, waMonitor } from '@api/server.module';
import {
  Auth,
  configService,
  Cors,
  HttpServer,
  ProviderSession,
  Sentry as SentryConfig,
  Webhook,
} from '@config/env.config';
import { errorForLog, onUnexpectedError } from '@config/error.config';
import { globalKeyProblem } from '@config/global-key';
import { Logger } from '@config/logger.config';
import { ROOT_DIR } from '@config/path.config';
import { announce } from '@config/product.config';
import { onStopSignal } from '@config/shutdown.config';
import * as Sentry from '@sentry/node';
import { corsOrigin } from '@utils/corsOrigin';
import { errorNotice, sendToErrorsWebhook } from '@utils/errorsWebhook';
import { readBody } from '@utils/requestBody';
import { ServerUP } from '@utils/server-up';
import compression from 'compression';
import cors from 'cors';
import express, { NextFunction, Request, Response } from 'express';
import { join } from 'path';

async function initWA() {
  await waMonitor.loadInstance();
}

async function bootstrap() {
  const logger = new Logger('SERVER');

  announce();

  const keyProblem = globalKeyProblem(configService.get<Auth>('AUTHENTICATION').API_KEY.KEY);
  if (keyProblem) {
    logger.error(`${keyProblem}. Set a private value and start again: openssl rand -hex 32`);
    process.exit(1);
  }

  const app = express();

  let providerFiles: ProviderFiles = null;
  if (configService.get<ProviderSession>('PROVIDER').ENABLED) {
    providerFiles = new ProviderFiles(configService);
    await providerFiles.onModuleInit();
    logger.info('Provider:Files - ON');
  }

  const prismaRepository = new PrismaRepository(configService);
  await prismaRepository.onModuleInit();

  app.use(
    cors({
      origin: corsOrigin(configService.get<Cors>('CORS').ORIGIN, configService.get<HttpServer>('SERVER').URL),
      methods: [...configService.get<Cors>('CORS').METHODS],
      credentials: configService.get<Cors>('CORS').CREDENTIALS,
    }),
    readBody,
    compression(),
  );

  app.set('view engine', 'hbs');
  app.set('views', join(ROOT_DIR, 'views'));
  app.use(express.static(join(ROOT_DIR, 'public')));

  app.use('/', router);

  app.use(
    (err: Error, req: Request, res: Response, next: NextFunction) => {
      if (err) {
        const webhook = configService.get<Webhook>('WEBHOOK');

        if (webhook.EVENTS.ERRORS_WEBHOOK && webhook.EVENTS.ERRORS_WEBHOOK != '' && webhook.EVENTS.ERRORS) {
          const notice = errorNotice(err, configService.get<HttpServer>('SERVER').URL);
          logger.error(errorForLog(err));

          void sendToErrorsWebhook(webhook.EVENTS.ERRORS_WEBHOOK, notice);
        }

        if (err['retryAfter']) res.setHeader('Retry-After', String(err['retryAfter']));

        return res.status(err['status'] || 500).json({
          status: err['status'] || 500,
          error: err['error'] || 'Internal Server Error',
          response: {
            message: err['message'] || 'Internal Server Error',
          },
        });
      }

      next();
    },
    (req: Request, res: Response, next: NextFunction) => {
      const { method, url } = req;

      res.status(HttpStatus.NOT_FOUND).json({
        status: HttpStatus.NOT_FOUND,
        error: 'Not Found',
        response: {
          message: [`Cannot ${method.toUpperCase()} ${url}`],
        },
      });

      next();
    },
  );

  const httpServer = configService.get<HttpServer>('SERVER');

  ServerUP.app = app;
  let server = ServerUP[httpServer.TYPE];

  if (server === null) {
    logger.warn('SSL cert load failed — falling back to HTTP.');
    logger.info("Ensure 'SSL_CONF_PRIVKEY' and 'SSL_CONF_FULLCHAIN' env vars point to valid certificate files.");

    httpServer.TYPE = 'http';
    server = ServerUP[httpServer.TYPE];
  }

  // Outlive the idle timeout of pooled clients and proxies, so they close idle sockets first and never reuse one
  // as Node closes it (ECONNRESET). headersTimeout must stay above keepAliveTimeout.
  server.keepAliveTimeout = httpServer.KEEPALIVE_TIMEOUT;
  server.headersTimeout = httpServer.KEEPALIVE_TIMEOUT + 1000;

  eventManager.init(server);

  const sentryConfig = configService.get<SentryConfig>('SENTRY');
  if (sentryConfig.DSN) {
    logger.info('Sentry - ON');

    // Add this after all routes,
    // but before any and other error-handling middlewares are defined
    Sentry.setupExpressErrorHandler(app);
  }

  server.listen(httpServer.PORT, () => logger.log(httpServer.TYPE.toUpperCase() + ' - ON: ' + httpServer.PORT));

  // There is no licensing server, so a stop signal just ends the process cleanly.
  onStopSignal(
    server,
    () => waMonitor.endCalls(),
    () => waMonitor.stopReceiving(),
  );

  initWA().catch((error) => {
    logger.error('Error loading instances: ' + error);
  });

  void waMonitor.keepRecordings();

  onUnexpectedError();
}

bootstrap();
