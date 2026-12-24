import { BadRequestException } from '@exceptions';
import { resolvePublicHost } from '@utils/outboundAddress';
import { allowsInternalNetwork } from '@utils/publicHttpAgents';
import { isIP, type LookupFunction, type Socket } from 'net';
import { Agent, buildConnector, WebSocket } from 'undici';

import { VoipBridgeSocket } from './voip.types';

/** Where the audio of a call goes. */
export interface ConnectorTarget {
  url: string;
  token?: string;
  /** Set or allowed by the operator of the server, so it may be on the internal network. */
  trusted: boolean;
}

/** What an instance says about its own connector. */
export interface ConnectorSettings {
  /** An empty string goes back to the connector of the server. */
  url?: string;
  /** An empty string clears it. */
  token?: string;
  /** Tell the connector who the other person is. */
  sharePeer?: boolean;
}

/** Larger messages close the socket. Those over the audio limit but under this one are only dropped. */
const MAX_SOCKET_MESSAGE_BYTES = 1024 * 1024;

/** How long a connector has to finish closing. After that the connection is cut, or it could stay open for ever. */
const CLOSE_TIMEOUT_MS = 2_000;

const DEFAULT_PORTS: Record<string, string> = { 'ws:': '80', 'wss:': '443' };

/** The text of an error, also of the HTTP exceptions of this API, which are thrown as plain objects. */
export function errorText(error: any): string {
  const message = Array.isArray(error?.message) ? error.message.join('; ') : error?.message;
  return String(message || (typeof error === 'string' ? error : '') || 'unknown error');
}

/** `allowed` has entries such as `voice-bridge` (any port) or `voice-bridge:8095`. */
export function isAllowedConnectorHost(url: string, allowed: string[]): boolean {
  if (!URL.canParse(url)) return false;
  const { protocol, hostname, port } = new URL(url);
  const withPort = `${hostname}:${port || DEFAULT_PORTS[protocol]}`;
  return allowed.some((entry) => entry.toLowerCase() === hostname || entry.toLowerCase() === withPort);
}

/** The reason why an instance cannot use this URL, if any. Its address is checked apart: see `assertReachable`. */
export function connectorUrlProblem({ url, trusted }: ConnectorTarget): string | undefined {
  if (!URL.canParse(url)) return 'connector.url must be a ws:// or wss:// URL';
  const { protocol, username, password } = new URL(url);
  if (protocol !== 'ws:' && protocol !== 'wss:') return 'connector.url must be a ws:// or wss:// URL';
  if (username || password) return 'connector.url cannot carry credentials: use connector.token';
  if (protocol === 'ws:' && !trusted && !allowsInternalNetwork()) {
    return 'connector.url must be wss://, unless its host is in VOIP_CONNECTOR_ALLOWED_HOSTS';
  }
  return undefined;
}

/** Refuses a connector on the internal network that the operator did not allow. */
export async function assertReachable({ url, trusted }: ConnectorTarget): Promise<void> {
  if (!trusted) await resolvePublicHost(new URL(url).hostname);
}

// The address is resolved and checked in the same step that connects to it, so it cannot change in between.
const publicLookup: LookupFunction = (hostname, options, callback) => {
  resolvePublicHost(hostname).then(
    (address) => {
      const family = isIP(address);
      if (options.all) return (callback as any)(null, [{ address, family }]);
      return callback(null, address, family);
    },
    (error) => callback(new Error(errorText(error)), '', 0),
  );
};

/** Opens the socket. Throws before connecting if the address is not allowed. */
export async function openConnectorSocket(
  url: string,
  headers: Record<string, string>,
  trusted: boolean,
): Promise<VoipBridgeSocket> {
  // An IP address in the URL never goes through the lookup.
  await assertReachable({ url, trusted });
  const lookup = trusted || allowsInternalNetwork() ? undefined : publicLookup;
  // Few servers take a WebSocket over HTTP/2, and many proxies choose HTTP/2 as soon as it is offered.
  const connectTcp = buildConnector({ allowH2: false, ...(lookup && { lookup }) });
  let tcp: Socket | undefined;
  let cut = false;
  const dispatcher = new Agent({
    allowH2: false,
    webSocket: { maxPayloadSize: MAX_SOCKET_MESSAGE_BYTES },
    connect: (options, callback) =>
      connectTcp(options, (...[error, connected]: Parameters<buildConnector.Callback>) => {
        if (error) return callback(error, null);
        tcp = connected;
        if (cut) tcp.destroy();
        callback(null, connected);
      }),
  });
  const cutConnection = () => {
    cut = true;
    tcp?.destroy();
    void dispatcher.destroy().catch(() => undefined);
  };

  const socket = new WebSocket(url, { headers, dispatcher });
  socket.binaryType = 'arraybuffer';
  socket.addEventListener('close', cutConnection);
  const close = socket.close.bind(socket);
  socket.close = (code, reason) => {
    setTimeout(cutConnection, CLOSE_TIMEOUT_MS).unref();
    close(code, reason);
  };
  return socket as unknown as VoipBridgeSocket;
}

export function assertConnectorUrl(target: ConnectorTarget): void {
  const problem = connectorUrlProblem(target);
  if (problem) throw new BadRequestException(problem);
}

export function mergeConnector(
  current: ConnectorSettings,
  input: ConnectorSettings,
  allowedHosts: string[],
): ConnectorSettings {
  const { url, token, sharePeer } = { ...current, ...input };
  if (url) assertConnectorUrl({ url, trusted: isAllowedConnectorHost(url, allowedHosts) });
  else if (input.token) throw new BadRequestException('connector.token needs connector.url');
  // A token only goes to the address it was given for: another one could belong to somebody else.
  const keepsToken = !!url && !!token && (input.token !== undefined || url === current.url);
  return { ...(url && { url }), ...(keepsToken && { token }), ...(sharePeer && { sharePeer }) };
}

/** What the API shows of a connector: never the token. */
export function connectorView({ url, token, sharePeer }: ConnectorSettings, serverHasOne: boolean) {
  if (!url) return { source: serverHasOne ? 'server' : 'none', sharePeer: !!sharePeer };
  // The query may carry a key of the provider.
  const { protocol, host, pathname } = new URL(url);
  return { source: 'instance', url: `${protocol}//${host}${pathname}`, tokenSet: !!token, sharePeer: !!sharePeer };
}
