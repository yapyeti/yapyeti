// The webhooks of the bench. Each instance posts to its own path, so an event in the wrong one is a mix of customers:
//   POST /ok/<instance>    answers at once
//   POST /slow/<instance>  answers after 5 seconds
//   POST /dead/<instance>  never answers, until /release
//   GET  /stats            delay of the deliveries and events seen in the wrong path, since the last /reset
//   POST /release          answers everything pending; the dead ones answer until the next /reset
//   POST /reset
import http from 'node:http';
import { pathToFileURL } from 'node:url';

const SLOW_MS = 5_000;

export function createSink() {
  let deliveries = [];
  let misplaced = 0;
  let isReleased = false;
  const pending = new Set();

  const percentile = (values, p) => values.sort((a, b) => a - b)[Math.max(0, Math.ceil(values.length * p) - 1)];

  function record(kind, instance, body) {
    if (body.instance !== instance) misplaced++;
    // The load writes the time of each send in the text.
    const sentAt = Number(/\bt=(\d{13})\b/.exec(JSON.stringify(body.data ?? ''))?.[1]);
    const id = body.data?.key?.id;
    // A repeated event must not make up for a lost one.
    if (sentAt && !deliveries.some((delivery) => id && delivery.id === id)) deliveries.push({ kind, id, delay: Date.now() - sentAt });
  }

  const summary = () =>
    Object.fromEntries(
      ['ok', 'slow', 'dead'].map((kind) => {
        const delays = deliveries.filter((delivery) => delivery.kind === kind).map(({ delay }) => delay);
        return [kind, { count: delays.length, p95: percentile(delays, 0.95) ?? null }];
      }),
    );

  function release() {
    isReleased = true;
    for (const res of pending) res.end();
    pending.clear();
  }

  return http.createServer(async (req, res) => {
    let text = '';
    for await (const chunk of req) text += chunk;
    const [, kind, instance] = req.url.split('/');
    if (kind === 'stats') return res.end(JSON.stringify({ ...summary(), misplaced, pending: pending.size }));
    if (kind === 'release') return release(), res.end('{}');
    if (kind === 'reset') {
      deliveries = [];
      misplaced = 0;
      isReleased = false;
      return res.end('{}');
    }
    if (!['ok', 'slow', 'dead'].includes(kind)) return res.writeHead(404).end();

    record(kind, decodeURIComponent(instance ?? ''), JSON.parse(text || '{}'));
    if (kind === 'ok' || isReleased) return res.end();
    if (kind === 'slow') return void setTimeout(() => res.end(), SLOW_MS);
    pending.add(res);
    res.on('close', () => pending.delete(res));
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  createSink().listen(8080, '0.0.0.0');
}
