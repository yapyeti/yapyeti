// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import type { AxiosRequestConfig } from 'axios';
import type { WAVersion } from 'baileys';

import type { CacheService } from '../api/services/cache.service';

type VersionCache = Pick<CacheService, 'get' | 'set' | 'hGet' | 'hSet'>;
type VersionSource = 'cache' | 'sw' | 'fallback' | 'last_good' | 'pin' | 'embedded';

type VersionResult = {
  version: WAVersion;
  isLatest: boolean;
  isManual?: boolean;
  error?: unknown;
  source: VersionSource;
};

type FallbackEntry = { version: WAVersion; isLatest: false; error: unknown; isEmbedded: boolean };

/** What is known of one way out: directly, or through one proxy. What fails in one says nothing of the others. */
type Route = {
  proxy?: string;
  inFlight?: Promise<VersionResult>;
  negative?: { retryAt: number; result: VersionResult };
  /** Of a proxy only: the direct one is in the shared cache. */
  fallback?: { expiresAt: number; entry: FallbackEntry };
};

type ResolverOptions = {
  fetchSw: (options: AxiosRequestConfig<{}>, proxy?: string) => Promise<unknown>;
  fetchFallback: (proxy?: string) => Promise<{ version: unknown; isLatest: boolean }>;
  getCache: () => VersionCache;
  embeddedVersion: WAVersion;
  manualVersion?: string;
  negativeTtlSeconds?: number;
  now?: () => number;
  logger: { info: (message: string) => void };
};

const CACHE_KEY = 'whatsapp_web_version';
const FALLBACK_CACHE_KEY = 'baileys_fallback_version';
const RETAINED_CACHE_KEY = 'whatsapp_web_last_good';
const CACHE_TTL_SECONDS = 3600;
/** One that says nothing would hold each attempt to connect until the deadline. */
const PROXY_NEGATIVE_TTL_SECONDS = 300;

function isVersion(version: unknown): version is WAVersion {
  return (
    Array.isArray(version) && version.length === 3 && version.every((part) => Number.isSafeInteger(part) && part >= 0)
  );
}

export function createWaWebVersionResolver({
  fetchSw,
  fetchFallback,
  getCache,
  embeddedVersion,
  manualVersion,
  negativeTtlSeconds = 0,
  now = Date.now,
  logger,
}: ResolverOptions) {
  const pin = manualVersion?.split('.').map(Number);
  let lastGood: WAVersion | undefined;
  let lastLogged: string | undefined;
  const direct: Route = {};
  const proxied = new Map<string, Route>();

  function routeOf(proxy?: string): Route {
    if (!proxy) return direct;
    // A list gives another proxy each time.
    for (const [key, { inFlight, negative, fallback }] of proxied) {
      const isKept = inFlight || now() < negative?.retryAt || now() < fallback?.expiresAt;
      if (!isKept) proxied.delete(key);
    }
    if (!proxied.has(proxy)) proxied.set(proxy, { proxy });
    return proxied.get(proxy);
  }

  async function storedFallback(cache: VersionCache, route: Route) {
    if (!route.proxy) return cache.get(FALLBACK_CACHE_KEY);
    return now() < route.fallback?.expiresAt ? route.fallback.entry : undefined;
  }

  async function storeFallback(cache: VersionCache, route: Route, { error, ...found }: FallbackEntry) {
    // The whole error of a request has its sockets, which the local cache cannot copy, and then nothing is stored.
    const { message, code } = (error ?? {}) as { message?: string; code?: string };
    const entry = { ...found, error: { message, code } };
    if (route.proxy) route.fallback = { expiresAt: now() + CACHE_TTL_SECONDS * 1000, entry };
    else await cache.set(FALLBACK_CACHE_KEY, entry, CACHE_TTL_SECONDS);
  }

  async function remember(cache: VersionCache, version: WAVersion) {
    lastGood = version;
    // Keep the last good version after the separate freshness entry expires.
    await cache.hSet(RETAINED_CACHE_KEY, 'version', version);
  }

  async function resolveFallback(cache: VersionCache, route: Route, error: unknown): Promise<VersionResult> {
    const cached = await storedFallback(cache, route);
    if (isVersion(cached?.version)) {
      const version = cached.version;
      // Older entries lack the marker and used the bundled version on request failure.
      const isEmbedded = cached.isEmbedded ?? version.every((part, index) => part === embeddedVersion[index]);
      if (!isEmbedded) {
        return { version, isLatest: false, error, source: 'cache' };
      }
      return useLastGood(cache, version, error);
    }

    const { version: fetchedVersion, isLatest } = await fetchFallback(route.proxy);
    const validVersion = isVersion(fetchedVersion);
    const version = validVersion ? fetchedVersion : embeddedVersion;
    const isEmbedded = !isLatest || !validVersion;
    await storeFallback(cache, route, { version, isLatest: false, error, isEmbedded });

    if (!isEmbedded) {
      await remember(cache, version);
      return { version, isLatest: false, error, source: 'fallback' };
    }

    return useLastGood(cache, version, error);
  }

  async function useLastGood(cache: VersionCache, version: WAVersion, error: unknown): Promise<VersionResult> {
    const retained = lastGood ?? (await cache.hGet(RETAINED_CACHE_KEY, 'version'));
    if (isVersion(retained)) {
      return { version: retained, isLatest: false, error, source: 'last_good' };
    }

    return { version, isLatest: false, error, source: 'embedded' };
  }

  async function refresh(options: AxiosRequestConfig<{}>, cache: VersionCache, route: Route): Promise<VersionResult> {
    const cached = await cache.get(CACHE_KEY);
    if (cached?.isLatest === true && isVersion(cached.version)) {
      lastGood = cached.version;
      return { version: lastGood, isLatest: true, source: 'cache' };
    }

    if (route.negative && now() < route.negative.retryAt) {
      return route.negative.result;
    }

    let error: unknown = { message: 'Could not find client revision in the fetched content' };
    let version: number[] | undefined;
    try {
      const data = await fetchSw(options, route.proxy);
      const match = typeof data === 'string' && data.match(/\\?"client_revision\\?":\s*(\d+)/);
      version = match ? [2, 3000, Number(match[1])] : undefined;
    } catch (fetchError) {
      // It is logged and stored, and the whole error of a request has its proxy, with the password.
      error = route.proxy ? { message: fetchError?.message, code: fetchError?.code } : fetchError;
    }

    if (isVersion(version) && version[2] > 0) {
      route.negative = undefined;
      await remember(cache, version);
      await cache.set(CACHE_KEY, { version, isLatest: true }, CACHE_TTL_SECONDS);
      return { version, isLatest: true, source: 'sw' };
    }

    const result = await resolveFallback(cache, route, error);
    const waitSeconds = Math.max(negativeTtlSeconds, route.proxy ? PROXY_NEGATIVE_TTL_SECONDS : 0);
    if (waitSeconds > 0) {
      route.negative = {
        retryAt: now() + waitSeconds * 1000,
        result: result.source === 'fallback' ? { ...result, source: 'cache' } : result,
      };
    }
    return result;
  }

  const isPinned = pin?.length === 3 && !pin.some(isNaN);

  /** The version in use, or the one that would be used without a connection. It never goes to the network. */
  async function known(): Promise<WAVersion> {
    if (isPinned) return pin as WAVersion;
    if (lastGood) return lastGood;

    const retained = await getCache().hGet(RETAINED_CACHE_KEY, 'version');
    return isVersion(retained) ? retained : embeddedVersion;
  }

  /** With the address of a proxy, everything is asked for through it. */
  async function resolve(
    options: AxiosRequestConfig<{}>,
    cache?: VersionCache,
    proxy?: string,
  ): Promise<VersionResult> {
    let result: VersionResult;
    if (isPinned) {
      result = { version: pin as WAVersion, isLatest: false, isManual: true, source: 'pin' };
    } else {
      const route = routeOf(proxy);
      route.inFlight ??= refresh(options, cache ?? getCache(), route).finally(() => {
        route.inFlight = undefined;
      });
      result = await route.inFlight;
    }

    // Every connection resolves the version; log only what changed.
    const line = `Web version: ${result.version.join('.')} (source=${result.source})`;
    if (line !== lastLogged) {
      lastLogged = line;
      logger.info(line);
    }
    return result;
  }

  return Object.assign(resolve, { known });
}
