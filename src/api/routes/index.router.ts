// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { authGuard } from '@api/guards/auth.guard';
import { instanceExistsGuard, instanceLoggedGuard } from '@api/guards/instance.guard';
import Telemetry from '@api/guards/telemetry.guard';
import { ChannelRouter } from '@api/integrations/channel/channel.router';
import { ChatbotRouter } from '@api/integrations/chatbot/chatbot.router';
import { EventRouter } from '@api/integrations/event/event.router';
import { StorageRouter } from '@api/integrations/storage/storage.router';
import { docsRouter } from '@api/openapi/docs.router';
import { recordMounts } from '@api/openapi/route-list';
import { waMonitor } from '@api/server.module';
import { configService, Database, Facebook } from '@config/env.config';
import { PRODUCT } from '@config/product.config';
import { fetchLatestWaWebVersion } from '@utils/fetchLatestWaWebVersion';
import { isMetricsAddressAllowed, isMetricsUser } from '@utils/metricsAccess';
import { NextFunction, Request, Response, Router } from 'express';
import fs from 'fs';
import mimeTypes from 'mime-types';
import path from 'path';

import { BusinessRouter } from './business.router';
import { CallRouter } from './call.router';
import { ChatRouter } from './chat.router';
import { CommunityRouter } from './community.router';
import { GroupRouter } from './group.router';
import { InstanceRouter } from './instance.router';
import { LabelRouter } from './label.router';
import { NewsletterRouter } from './newsletter.router';
import { ProxyRouter } from './proxy.router';
import { MessageRouter } from './sendMessage.router';
import { SettingsRouter } from './settings.router';
import { TemplateRouter } from './template.router';
import { hasPanel, ViewsRouter } from './view.router';
import { VoipRouter } from './voip.router';

enum HttpStatus {
  OK = 200,
  CREATED = 201,
  NOT_FOUND = 404,
  FORBIDDEN = 403,
  BAD_REQUEST = 400,
  UNAUTHORIZED = 401,
  INTERNAL_SERVER_ERROR = 500,
}

const router: Router = Router();
const stopRecording = recordMounts();
const serverConfig = configService.get('SERVER');
const databaseConfig = configService.get<Database>('DATABASE');
// The credential first: without one, the answer is the same whether the instance exists or not.
const guards = [authGuard['apikey'], instanceExistsGuard, instanceLoggedGuard];

const telemetry = new Telemetry();

const isPanelInstalled = hasPanel();
const isPanelServed = isPanelInstalled && !serverConfig.DISABLE_MANAGER;

// Behind a reverse proxy the connection comes from the proxy: restrict /metrics there or list its address.
const metricsIPWhitelist = (req: Request, res: Response, next: NextFunction) => {
  if (!isMetricsAddressAllowed(configService.get('METRICS').ALLOWED_IPS, req.socket.remoteAddress)) {
    return res.status(403).send('Forbidden: IP not allowed');
  }

  next();
};

// Middleware for metrics Basic Authentication
const metricsBasicAuth = (req: Request, res: Response, next: NextFunction) => {
  const metricsConfig = configService.get('METRICS');
  const metricsUser = metricsConfig.USER;
  const metricsPass = metricsConfig.PASSWORD;

  if (!metricsUser || !metricsPass) {
    return res.status(500).send('Metrics authentication not configured');
  }

  const auth = req.get('Authorization');
  if (!auth || !auth.startsWith('Basic ')) {
    res.set('WWW-Authenticate', `Basic realm="${PRODUCT.NAME} Metrics"`);
    return res.status(401).send('Authentication required');
  }

  if (!isMetricsUser(auth, metricsUser, metricsPass)) {
    return res.status(401).send('Invalid credentials');
  }

  next();
};

// Expose Prometheus metrics when enabled by env flag
const metricsConfig = configService.get('METRICS');
if (metricsConfig.ENABLED) {
  const metricsMiddleware = [];

  // Add IP whitelist if configured
  if (metricsConfig.ALLOWED_IPS) {
    metricsMiddleware.push(metricsIPWhitelist);
  }

  // Add Basic Auth if required
  if (metricsConfig.AUTH_REQUIRED) {
    metricsMiddleware.push(metricsBasicAuth);
  }

  router.get('/metrics', ...metricsMiddleware, async (req, res) => {
    res.set('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
    res.set('Cache-Control', 'no-cache, no-store, must-revalidate');

    const escapeLabel = (value: unknown) =>
      String(value ?? '')
        .replace(/\\/g, '\\\\')
        .replace(/\n/g, '\\n')
        .replace(/"/g, '\\"');

    const lines: string[] = [];

    const clientName = databaseConfig.CONNECTION.CLIENT_NAME || 'unknown';
    const serverUrl = serverConfig.URL || '';

    // environment info
    lines.push('# HELP evolution_environment_info Environment information');
    lines.push('# TYPE evolution_environment_info gauge');
    lines.push(
      `evolution_environment_info{version="${escapeLabel(PRODUCT.VERSION)}",clientName="${escapeLabel(
        clientName,
      )}",serverUrl="${escapeLabel(serverUrl)}"} 1`,
    );

    const instances = (waMonitor && waMonitor.waInstances) || {};
    const instanceEntries = Object.entries(instances);

    // total instances
    lines.push('# HELP evolution_instances_total Total number of instances');
    lines.push('# TYPE evolution_instances_total gauge');
    lines.push(`evolution_instances_total ${instanceEntries.length}`);

    // per-instance status
    lines.push('# HELP evolution_instance_up 1 if instance state is open, else 0');
    lines.push('# TYPE evolution_instance_up gauge');
    lines.push('# HELP evolution_instance_state Instance state as a labelled metric');
    lines.push('# TYPE evolution_instance_state gauge');

    for (const [name, instance] of instanceEntries) {
      const state = instance?.connectionStatus?.state || 'unknown';
      const integration = instance?.integration || '';
      const up = state === 'open' ? 1 : 0;

      lines.push(
        `evolution_instance_up{instance="${escapeLabel(name)}",integration="${escapeLabel(integration)}"} ${up}`,
      );
      lines.push(
        `evolution_instance_state{instance="${escapeLabel(name)}",integration="${escapeLabel(
          integration,
        )}",state="${escapeLabel(state)}"} 1`,
      );
    }

    res.send(lines.join('\n') + '\n');
  });
}

if (isPanelServed) router.use('/manager', new ViewsRouter().router);
if (!serverConfig.DISABLE_DOCS) router.use(docsRouter(router));

if (isPanelInstalled) {
  router.get('/assets/*splat', (req, res) => {
    // Express 5 (path-to-regexp v8): wildcard nomeado captura segmentos como array
    const splat = req.params.splat as unknown as string | string[] | undefined;
    const fileName = Array.isArray(splat) ? splat.join('/') : (splat ?? '');

    // Security: Reject paths containing traversal patterns
    if (!fileName || fileName.includes('..') || fileName.includes('\\') || path.isAbsolute(fileName)) {
      return res.status(403).send('Forbidden');
    }

    const basePath = path.join(process.cwd(), 'manager', 'dist');
    const assetsPath = path.join(basePath, 'assets');
    const filePath = path.join(assetsPath, fileName);

    // Security: Ensure the resolved path is within the assets directory
    const resolvedPath = path.resolve(filePath);
    const resolvedAssetsPath = path.resolve(assetsPath);

    if (!resolvedPath.startsWith(resolvedAssetsPath + path.sep) && resolvedPath !== resolvedAssetsPath) {
      return res.status(403).send('Forbidden');
    }

    if (fs.existsSync(resolvedPath)) {
      res.set('Content-Type', mimeTypes.lookup(resolvedPath) || 'text/css');
      res.send(fs.readFileSync(resolvedPath));
    } else {
      res.status(404).send('File not found');
    }
  });
}

router
  .use((req, res, next) => telemetry.collectTelemetry(req, res, next))

  .get('/', async (req, res) => {
    const here = `${req.protocol}://${req.get('host')}`;
    res.status(HttpStatus.OK).json({
      status: HttpStatus.OK,
      message: `Welcome to ${PRODUCT.NAME}, it is working!`,
      notice: PRODUCT.NOTICE,
      version: PRODUCT.VERSION,
      compatibleWith: PRODUCT.COMPATIBLE_WITH,
      clientName: databaseConfig.CONNECTION.CLIENT_NAME,
      manager: isPanelServed ? `${here}/manager` : undefined,
      documentation: serverConfig.DISABLE_DOCS ? undefined : `${here}/docs`,
      whatsappWebVersion: (await fetchLatestWaWebVersion.known()).join('.'),
    });
  })
  .post('/verify-creds', authGuard.globalApikey, async (req, res) => {
    const facebookConfig = configService.get<Facebook>('FACEBOOK');
    return res.status(HttpStatus.OK).json({
      status: HttpStatus.OK,
      message: 'Credentials are valid',
      facebookAppId: facebookConfig.APP_ID,
      facebookConfigId: facebookConfig.CONFIG_ID,
      facebookUserToken: facebookConfig.USER_TOKEN,
    });
  })
  .use('/instance', new InstanceRouter(configService, ...guards).router)
  .use('/message', new MessageRouter(...guards).router)
  .use('/call', new CallRouter(...guards).router)
  .use('/voip', new VoipRouter(...guards).router)
  .use('/chat', new ChatRouter(...guards).router)
  .use('/business', new BusinessRouter(...guards).router)
  .use('/group', new GroupRouter(...guards).router)
  .use('/community', new CommunityRouter(...guards).router)
  .use('/newsletter', new NewsletterRouter(...guards).router)
  .use('/template', new TemplateRouter(configService, ...guards).router)
  .use('/settings', new SettingsRouter(...guards).router)
  .use('/proxy', new ProxyRouter(...guards).router)
  .use('/label', new LabelRouter(...guards).router)
  .use('', new ChannelRouter(configService, ...guards).router)
  .use('', new EventRouter(configService, ...guards).router)
  .use('', new ChatbotRouter(...guards).router)
  .use('', new StorageRouter(...guards).router);

stopRecording();

export { HttpStatus, router };
