// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
/**
 * Whether a CORS request may proceed. CORS governs browsers only: a request without an Origin header comes from a
 * server, a bot or a health check, never from a cross-site page, so it is always allowed.
 */
export const isCorsOriginAllowed = (allowed: string[], requestOrigin: string | undefined): boolean => {
  if (!requestOrigin) return true;
  if (allowed.includes('*')) return true;
  return allowed.includes(requestOrigin);
};

/** The origin of `SERVER_URL`: the pages of this server call it from there, also behind a proxy. */
const originOf = (serverUrl?: string): string[] => {
  const origin = URL.canParse(serverUrl ?? '') ? new URL(serverUrl).origin : 'null';
  return origin === 'null' ? [] : [origin];
};

/** Who may call from a browser. The headers that say the address of the server are not read: anyone can write them. */
export const corsOrigin =
  (allowed: string[], serverUrl?: string) =>
  (requestOrigin: string | undefined, callback: (error: any, isAllowed?: boolean) => void) => {
    if (isCorsOriginAllowed([...allowed, ...originOf(serverUrl)], requestOrigin)) return callback(null, true);
    // Written out: '@exceptions' loads the routes.
    callback({ status: 403, error: 'Forbidden', message: ['Not allowed by CORS'] });
  };
