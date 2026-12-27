// Loaded in the API when the guides are run without Docker. The containers that a guide starts are programs of this
// computer, and this gives them the names that they would have. Any other name is refused: nothing leaves this computer.
import dns from 'node:dns';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';

/** The port of this computer for each address of the guides: `{ "receiver:3000": 28104 }`. */
const ports = JSON.parse(process.env.GUIDES_PORTS);
const names = Object.keys(ports).map((address) => address.split(':')[0]);
const servers = ['DATABASE_CONNECTION_URI', 'CACHE_REDIS_URI'].map((name) => new URL(process.env[name]).hostname);
const isHere = (host) => !host || ['localhost', '127.0.0.1', '::1', ...servers].includes(host);

const { connect } = net.Socket.prototype;
net.Socket.prototype.connect = function connectHere(...args) {
  const [first] = args;
  const options = Array.isArray(first) ? first[0] : first;
  if (options && typeof options === 'object' && !options.path && !isHere(options.host)) {
    const port = ports[`${options.host}:${options.port}`];
    // Nobody listens in the port 1: the program sees that the other one does not answer.
    Object.assign(options, { host: '127.0.0.1', port: port ?? 1 });
  }
  return connect.apply(this, args);
};

const { lookup } = dns;
const { lookup: lookupLater } = dns.promises;
const refused = (host) =>
  Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND', hostname: host });
const known = (host) => (names.includes(host) ? '127.0.0.1' : host);
const mayLook = (host) => names.includes(host) || isHere(host) || net.isIP(host);
dns.lookup = (host, ...rest) => {
  if (mayLook(host)) return lookup(known(host), ...rest);
  process.nextTick(rest.at(-1), refused(host));
};
dns.promises.lookup = async (host, ...rest) => {
  if (mayLook(host)) return lookupLater(known(host), ...rest);
  throw refused(host);
};
syncBuiltinESMExports();
