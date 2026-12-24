// Dials a phone as the connector does, and never hangs up. run.mjs runs it in the container of the connector:
// `node --input-type=module -e <this file> <number> <limit in ms, or nothing>`.
import { setTimeout as sleep } from 'node:timers/promises';

import { WebSocket } from 'ws';

const [number, limitMs] = process.argv.slice(-2);
const headers = {
  authorization: `Basic ${Buffer.from(`evolution:${process.env.ASTERISK_PASSWORD}`).toString('base64')}`,
  'content-type': 'application/json',
};
const channelId = `forgetful-${Date.now()}`;
const body = JSON.stringify({
  endpoint: 'WebSocket/INCOMING/c(slin16)f(json)n',
  context: 'whatsapp-transfer',
  extension: number,
  priority: 1,
  channelId,
  variables: { WHATSAPP_RING_SECONDS: '30', WHATSAPP_MAX_MS: limitMs },
});
await fetch('http://asterisk:8088/ari/channels', { method: 'POST', headers, body });
const variable = `http://asterisk:8088/ari/channels/${channelId}/variable?variable=MEDIA_WEBSOCKET_CONNECTION_ID`;
const { value } = await (await fetch(variable, { headers })).json();
const media = new WebSocket(`ws://asterisk:8088/media/${value}`, 'media', { headers });
media.on('error', () => undefined);
media.once('message', () => media.send(JSON.stringify({ command: 'ANSWER' })));
await sleep(60_000);
process.exit();
