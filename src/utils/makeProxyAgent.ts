// Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import { isIP, type Socket } from 'node:net';
import { connect as connectTls } from 'node:tls';

import { configService, type Proxy as ProxyConfig } from '@config/env.config';
import {
  allowsInternalNetwork,
  bareHost,
  InternalAddressError,
  isInternalAddress,
  publicLookup,
} from '@utils/publicHttpAgents';
import { socksConnector, socksDispatcher } from 'fetch-socks';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { SocksProxyAgent } from 'socks-proxy-agent';
import { Agent, buildConnector, type Dispatcher, Pool, ProxyAgent } from 'undici';

type Proxy = {
  host: string;
  password?: string;
  port: string;
  protocol: string;
  username?: string;
};

/** To open a tunnel, when the configuration has no other: the one that the SOCKS library has. */
const CONNECT_TIMEOUT_MS = 30_000;
/** The answer of a proxy to CONNECT. Node and undici have the same limit for the headers of any answer. */
const MAX_CONNECT_ANSWER = 16 * 1024;
/**
 * The answers to CONNECT that whoever asked can see. Any other becomes an error: Baileys takes the status for one of
 * WhatsApp, and a 401, a 403 or a 429 of the proxy would stop the account, or delete its session.
 */
const SHOWN_CONNECT_ANSWERS = [200, 407, 502, 503, 504];

/** Runs `open`, and gives the socket that it creates at once: the agent keeps it to itself until the tunnel is open. */
function withSocket<T>(open: () => T): { result: T; socket?: Socket } {
  let socket: Socket | undefined;
  const seen = (message: unknown) => (socket ??= (message as { socket: Socket }).socket);
  subscribe('net.client.socket', seen);
  try {
    const result = open();
    return { result, socket };
  } finally {
    unsubscribe('net.client.socket', seen);
  }
}

/** Without the spaces and line breaks that are pasted with the settings. An address never had them. */
export function cleanProxy<T extends Partial<Proxy>>(proxy: T): T {
  const clean = (value: unknown) => (value == null ? value : String(value).replace(/[\t\r\n]/g, ''));
  const trimmed = (value: unknown) => (value == null ? value : String(value).trim());
  return {
    ...proxy,
    host: trimmed(proxy.host),
    port: trimmed(proxy.port),
    protocol: trimmed(proxy.protocol),
    username: clean(proxy.username),
    password: clean(proxy.password),
  };
}

/** The address of a proxy from its settings. Every field is validated before the address is built. */
export function proxyAddress(proxy: Proxy): string {
  const { host, password, port, protocol, username } = cleanProxy(proxy);
  if (!/^(https?|socks[45]?)$/i.test(protocol)) throw new Error('Invalid proxy protocol');
  if (!/^\d{1,5}$/.test(String(port)) || Number(port) < 1 || Number(port) > 65535)
    throw new Error('Invalid proxy port');
  if (/[\s/\\?#@]/.test(host)) throw new Error('Invalid proxy host');

  const url = new URL(`${protocol}://${host}:${port}`);
  if (username && password) {
    // Whoever uses the address decodes them. What is already escaped stays as it is.
    const escaped = (value: string) => {
      try {
        decodeURIComponent(value);
        return value;
      } catch {
        return encodeURIComponent(value);
      }
    };
    url.username = escaped(username);
    url.password = escaped(password);
  }
  return url.href;
}

class LimitedHttpsProxyAgent extends HttpsProxyAgent<string> {
  constructor(
    url: URL,
    private readonly timeoutMs: number,
  ) {
    super(url);
  }

  override connect(...[request, options]: Parameters<HttpsProxyAgent<string>['connect']>) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('Proxy CONNECT timed out')), this.timeoutMs).unref();
    const connectOpts = this.connectOpts;
    this.connectOpts = { ...connectOpts, signal: controller.signal };
    try {
      let status: number;
      request.once('proxyConnect', (answer: { statusCode: number }) => (status = answer.statusCode));
      const { result, socket } = withSocket(() => super.connect(request, options));
      const tunnel = result.then((opened) => {
        if (SHOWN_CONNECT_ANSWERS.includes(status)) return opened;
        opened.destroy();
        throw new Error(`The proxy answered ${status} to the connection`);
      });
      let isOver = false;
      let check: () => void;
      const tooLong = new Promise<never>((_resolve, reject) => {
        // Checked once the agent has read what came: a whole answer can bring more bytes after its headers.
        check = () =>
          void setImmediate(() => {
            if (isOver || socket.bytesRead <= MAX_CONNECT_ANSWER) return;
            socket.destroy();
            reject(new Error('The answer of the proxy to CONNECT is too long'));
          });
        socket?.on('readable', check);
      });
      return Promise.race([tunnel, tooLong]).finally(() => {
        isOver = true;
        clearTimeout(timer);
        socket?.off('readable', check);
      });
    } finally {
      // The agent reads connectOpts synchronously when it creates each socket.
      this.connectOpts = connectOpts;
    }
  }
}

class TimedSocksProxyAgent extends SocksProxyAgent {
  override async connect(...[request, options]: Parameters<SocksProxyAgent['connect']>) {
    const socket = await super.connect(request, { ...options, secureEndpoint: false });
    // The native handshake timeout also enables an idle timeout on the tunnel.
    socket.setTimeout(0);
    if (!options.secureEndpoint) return socket;

    const { host, ...tlsOptions } = options;
    const servername = options.servername === undefined && host && !isIP(host) ? host : options.servername;
    const tlsSocket = connectTls({ ...tlsOptions, port: undefined, path: undefined, servername, socket });
    tlsSocket.once('error', () => {
      request.destroy();
      socket.destroy();
    });
    return tlsSocket;
  }
}

class TimedProxyPool extends Pool {
  constructor(
    origin: URL,
    options: Pool.Options,
    private readonly timeoutMs: number,
  ) {
    super(origin, options);
  }

  override connect<T = null>(options: Dispatcher.ConnectOptions<T>): Promise<Dispatcher.ConnectData<T>>;
  override connect<T = null>(
    options: Dispatcher.ConnectOptions<T>,
    callback: (error: Error | null, data: Dispatcher.ConnectData<T>) => void,
  ): void;
  override connect<T = null>(
    options: Dispatcher.ConnectOptions<T>,
    callback?: (error: Error | null, data: Dispatcher.ConnectData<T>) => void,
  ) {
    const deadline = AbortSignal.timeout(this.timeoutMs);
    const signal = options.signal instanceof AbortSignal ? AbortSignal.any([options.signal, deadline]) : deadline;
    const timedOptions = { ...options, signal };
    // Pool inherits Dispatcher.connect at runtime, but its declaration fixes opaque to null.
    const connect = (super.connect as Dispatcher['connect']).bind(this);
    if (callback) return connect(timedOptions, callback);
    return connect(timedOptions);
  }
}

/** The proxy of whoever runs the server is often in the internal network. */
function isOwnProxy({ hostname, port }: URL): boolean {
  const { HOST, PORT } = configService.get<ProxyConfig>('PROXY');
  const address = (host: string, at: string) => {
    const url = `http://${host}:${at || 80}`;
    return URL.canParse(url) ? new URL(url).host : undefined;
  };
  return !!HOST && address(hostname, port) === address(HOST.trim(), PORT?.trim());
}

/** The rule for the address of a proxy when it is saved, also when it connects. */
function onlyPublic<T extends HttpsProxyAgent<string> | SocksProxyAgent>(agent: T, url: URL): T {
  if (allowsInternalNetwork() || isOwnProxy(url)) return agent;

  // An address is never looked up.
  const host = bareHost(url.hostname);
  if (isInternalAddress(host)) agent.connect = () => Promise.reject(new InternalAddressError(host));
  else if (agent instanceof HttpsProxyAgent) agent.connectOpts = { ...agent.connectOpts, lookup: publicLookup };
  else Object.assign(agent, { socketOptions: { lookup: publicLookup } });
  return agent;
}

function selectProxyAgent(proxyUrl: string): HttpsProxyAgent<string> | SocksProxyAgent {
  const url = new URL(proxyUrl);
  const timeout = configService.get<ProxyConfig>('PROXY').CONNECT_TIMEOUT_MS;

  // NOTE: The following constants are not used in the function but are defined for clarity.
  // When a proxy URL is used to build the URL object, the protocol returned by procotol's property contains a `:` at
  // the end so, we add the protocol constants without the `:` to avoid confusion.
  const PROXY_HTTP_PROTOCOL = 'http:';
  const PROXY_SOCKS_PROTOCOL = 'socks:';
  const PROXY_SOCKS5_PROTOCOL = 'socks5:';

  switch (url.protocol) {
    case PROXY_HTTP_PROTOCOL:
      return onlyPublic(new LimitedHttpsProxyAgent(url, timeout || CONNECT_TIMEOUT_MS), url);
    case PROXY_SOCKS_PROTOCOL:
    case PROXY_SOCKS5_PROTOCOL: {
      let urlSocks = '';

      if (url.username && url.password) {
        urlSocks = `socks://${url.username}:${url.password}@${url.hostname}:${url.port}`;
      } else {
        urlSocks = `socks://${url.hostname}:${url.port}`;
      }

      const agent = timeout ? new TimedSocksProxyAgent(urlSocks, { timeout }) : new SocksProxyAgent(urlSocks);
      return onlyPublic<HttpsProxyAgent<string> | SocksProxyAgent>(agent, url);
    }
    default:
      throw new Error(`Unsupported proxy protocol: ${url.protocol}`);
  }
}

export function makeProxyAgent(proxy: Proxy | string): HttpsProxyAgent<string> | SocksProxyAgent {
  if (typeof proxy === 'string') {
    return selectProxyAgent(proxy);
  }

  return selectProxyAgent(proxyAddress(proxy));
}

export function makeProxyAgentUndici(proxy: Proxy | string): ProxyAgent {
  const timeout = configService.get<ProxyConfig>('PROXY').CONNECT_TIMEOUT_MS;
  let proxyUrl: string;
  let protocol: string;

  if (typeof proxy === 'string') {
    const url = new URL(proxy);
    protocol = url.protocol.replace(':', '');
    proxyUrl = proxy;
  } else {
    protocol = (proxy.protocol?.trim() || 'http').replace(':', '');

    if (protocol === 'socks') {
      protocol = 'socks5';
    }

    proxyUrl = proxyAddress({ ...proxy, protocol });
  }

  protocol = protocol.toLowerCase();

  const PROXY_HTTP_PROTOCOL = 'http';
  const PROXY_HTTPS_PROTOCOL = 'https';
  const PROXY_SOCKS4_PROTOCOL = 'socks4';
  const PROXY_SOCKS5_PROTOCOL = 'socks5';

  switch (protocol) {
    case PROXY_HTTP_PROTOCOL:
    case PROXY_HTTPS_PROTOCOL:
      // undici stopped tunnelling plain HTTP by default, and that would send those requests in clear to the proxy.
      return new ProxyAgent({
        uri: proxyUrl,
        proxyTunnel: true,
        clientFactory: (origin, options) => new TimedProxyPool(origin, options, timeout || CONNECT_TIMEOUT_MS),
      });

    case PROXY_SOCKS4_PROTOCOL:
    case PROXY_SOCKS5_PROTOCOL: {
      let type: 4 | 5 = 5;

      if (PROXY_SOCKS4_PROTOCOL === protocol) type = 4;

      const url = new URL(proxyUrl);

      const socksProxy = {
        type: type,
        host: url.hostname,
        port: Number(url.port),
        userId: decodeURIComponent(url.username) || undefined,
        password: decodeURIComponent(url.password) || undefined,
      };
      if (!timeout) return socksDispatcher(socksProxy);

      const connectSocks = socksConnector(socksProxy, { timeout });
      const connectEndpoint = buildConnector({});
      return new Agent({
        connect: (options, callback) => {
          if (options.protocol !== 'https:') return connectSocks(options, callback);

          // Keep the destination TLS handshake on its original timeout.
          connectSocks({ ...options, protocol: 'http:', port: options.port || '443' }, (...[error, socket]) => {
            if (error !== null) return callback(error, null);
            connectEndpoint({ ...options, httpSocket: socket }, callback);
          });
        },
      });
    }

    default:
      throw new Error(`Unsupported proxy protocol: ${protocol}`);
  }
}
