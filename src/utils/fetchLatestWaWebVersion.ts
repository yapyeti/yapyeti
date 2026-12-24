// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import axios from 'axios';
import { DEFAULT_CONNECTION_CONFIG, fetchLatestBaileysVersion } from 'baileys';

import { CacheService } from '../api/services/cache.service';
import { CacheEngine } from '../cache/cacheengine';
import { Baileys, configService, type Proxy } from '../config/env.config';
import { Logger } from '../config/logger.config';
import { answeredInTime } from './answeredInTime';
import { makeProxyAgent } from './makeProxyAgent';
import { createWaWebVersionResolver } from './waWebVersionResolver';

const MODULE_NAME = 'whatsapp-version';
const baileysConfig = configService.get<Baileys>('BAILEYS');
const PROXIED_ANSWER_MS = 30_000;
const MAX_TIMER_MS = 2 ** 31 - 1;

/** A proxy that opens the tunnel can still say nothing. The tunnel has its own limit, which can be longer. */
function proxiedAnswerMs() {
  const tunnelMs = configService.get<Proxy>('PROXY').CONNECT_TIMEOUT_MS;
  return Math.min(Math.max(PROXIED_ANSWER_MS, tunnelMs + 10_000), MAX_TIMER_MS);
}

export const fetchLatestWaWebVersion = createWaWebVersionResolver({
  async fetchSw(options, proxy) {
    const { data } = await axios.get('https://web.whatsapp.com/sw.js', {
      ...options,
      ...(proxy && {
        httpsAgent: makeProxyAgent(proxy),
        // HTTPS_PROXY would be asked for through this one.
        proxy: false,
        signal: AbortSignal.timeout(proxiedAnswerMs()),
      }),
      responseType: 'json',
    });
    return data;
  },
  async fetchFallback(proxy) {
    if (!proxy) return fetchLatestBaileysVersion();
    const agent = makeProxyAgent(proxy);
    try {
      return await answeredInTime(fetchLatestBaileysVersion({ agent } as any), proxiedAnswerMs());
    } catch {
      return { version: DEFAULT_CONNECTION_CONFIG.version, isLatest: false };
    } finally {
      agent.destroy();
    }
  },
  getCache: () => new CacheService(new CacheEngine(configService, MODULE_NAME).getEngine()),
  embeddedVersion: DEFAULT_CONNECTION_CONFIG.version,
  manualVersion: baileysConfig.VERSION,
  negativeTtlSeconds: baileysConfig.VERSION_NEGATIVE_TTL_SECONDS,
  logger: new Logger(MODULE_NAME),
});
