// Asks YapYeti for the same thing with and without the client, and measures both. overhead.js calls it: k6 cannot load a
// package of Node.
//   POST /ask?at_once=10   waits until there are 10, and then makes the 10 requests at once
//   GET  /result           the times of the last stage, and starts another one
import { createServer } from 'node:http';
import { performance } from 'node:perf_hooks';

import { YapYeti } from '../dist/index.js';

const { YAPYETI_URL: url, YAPYETI_KEY: apiKey, YAPYETI_INSTANCE: instance = 'support', PORT = '3300' } = process.env;
const yapyeti = new YapYeti({ url, apiKey });
const address = `${url}/instance/connectionState/${encodeURIComponent(instance)}`;

async function direct() {
  const answer = await fetch(address, { headers: { apikey: apiKey } });
  if (!answer.ok) throw new Error(`YapYeti answered ${answer.status}`);
  return answer.json();
}
/** `control` is the direct request again: what it differs from the first is what this machine cannot measure. */
const kinds = { direct, client: () => yapyeti.instances.connectionState(instance), control: direct };
const names = Object.keys(kinds);

const noTimes = () => Object.fromEntries(names.map((kind) => [kind, []]));
let times = noTimes();
let waiting = [];
let batches = 0;

/** The time that a part of them did not reach. */
const quantile = (list, part) => list.toSorted((a, b) => a - b)[Math.floor(list.length * part)];

async function measure(kind) {
  const start = performance.now();
  const { instance } = await kinds[kind]();
  if (!instance.state) throw new Error('The answer is not the one of an instance');
  return performance.now() - start;
}

/**
 * All the requests of a batch are of one kind: together, what one of them works would also delay the others, and the
 * difference would not show. The kinds alternate every few milliseconds, and each time another one goes first.
 */
async function ask(responses) {
  const round = Math.floor(batches / names.length);
  const kind = names[(batches++ + round) % names.length];
  const done = await Promise.allSettled(responses.map(() => measure(kind)));
  times[kind].push(
    quantile(
      done.map(({ value }) => value ?? Infinity),
      0.5,
    ),
  );
  done.forEach(({ reason }, i) => responses[i].writeHead(reason ? 500 : 200).end(String(reason ?? '')));
}

/**
 * The kinds are compared by their fast quarter: the slow batches are the ones that waited for something else that the
 * machine was doing. The milliseconds are of the one in the middle.
 */
function result() {
  const fast = (kind) => quantile(times[kind], 0.25);
  const stage = {
    batches: times.direct.length,
    direct: quantile(times.direct, 0.5),
    client: quantile(times.client, 0.5),
    ratio: fast('client') / fast('direct'),
    control: fast('control') / fast('direct'),
  };
  times = noTimes();
  return stage;
}

createServer((request, response) => {
  const { pathname, searchParams } = new URL(request.url, 'http://bench');
  if (pathname === '/ask') {
    waiting.push(response);
    if (waiting.length >= Number(searchParams.get('at_once'))) ask(waiting.splice(0));
    return;
  }
  // The stage has ended: the last ones are too few for a batch.
  for (const one of waiting.splice(0)) one.end();
  response.end(JSON.stringify(result()));
}).listen(Number(PORT), '127.0.0.1', () => console.log(`Measuring ${new URL(url).origin}`));
