import { timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { RequestError } from './connector.mjs';
import { CrmError } from './contract.mjs';

/**
 * What a person can ask the connector, over HTTP and with a token. The phones go in the body: an address ends in the
 * logs of whatever is in between.
 */

const MAX_BODY = 10_000;

const isSame = (one, other) => {
  const [a, b] = [Buffer.from(one), Buffer.from(other)];
  return a.length === b.length && timingSafeEqual(a, b);
};

async function readBody(request) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes > MAX_BODY) throw new RequestError('The request is too large');
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    if (body && typeof body === 'object' && !Array.isArray(body)) return body;
  } catch {
    // What is not JSON is answered as any other thing that is not an object.
  }
  throw new RequestError('The body must be a JSON object');
}

/** @param {import('./connector.mjs').Connector} connector @param {{ token: string }} settings */
export function createControl(connector, { token }) {
  const routes = {
    'GET /status': () => connector.status(),
    'GET /waiting': () => ({ people: connector.waiting() }),
    'POST /decide': (body) => connector.decide(body),
    'POST /record': (body) => connector.recordUrl(body),
    'POST /erase': (body) => connector.erase(body),
  };

  /** @returns {Promise<[number, object]>} */
  async function answerTo(request) {
    const route = `${request.method} ${request.url}`;
    if (route === 'GET /health') return [200, { ok: connector.isWell() }];
    if (!isSame(request.headers.authorization ?? '', `Bearer ${token}`)) return [401, { error: 'Send the token' }];
    if (!Object.hasOwn(routes, route)) return [404, { error: 'There is nothing here' }];
    return [200, await routes[route](request.method === 'POST' ? await readBody(request) : {})];
  }

  /** @returns {[number, object]} */
  function refusalOf(error) {
    if (error instanceof RequestError) return [400, { error: error.message }];
    if (error instanceof CrmError) return [502, { error: error.message }];
    connector.log(`A request to the connector failed: ${error?.name}`);
    return [500, { error: 'The connector failed. Its log says more' }];
  }

  const server = createServer(async (request, response) => {
    const [status, answer] = await answerTo(request).catch(refusalOf);
    response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    // The names and the addresses are of the CRM, which can repeat the key in them.
    response.end(connector.clean(JSON.stringify(answer)));
  });
  server.requestTimeout = 10_000;
  return server;
}
