# YapYeti for TypeScript

A client for [YapYeti](https://yapyeti.dev), the REST API for WhatsApp based on Evolution API. Every route of the API is a
method with types. It has no dependencies, and works in Node.js 22.12 or later.

You need a YapYeti that is running: [install it](../../README.md#install-it-with-docker) first.

## Install

It is not published in npm yet, so you make the package yourself. In the folder of YapYeti, with Node.js 24:

```bash
npm ci
cd sdk/typescript
npm pack
```

That leaves `yapyeti-sdk-0.1.0.tgz`. Copy it to the folder of your project, and there:

```bash
npm install ./yapyeti-sdk-0.1.0.tgz
```

It loads with `import` and with `require`. TypeScript only accepts the second with `"module": "node20"` or `"nodenext"`.

## Your first message

The programs read the address and the keys from the environment, so that no key is written in the code:

```bash
export YAPYETI_URL=http://localhost:8080
export YAPYETI_GLOBAL_KEY='the AUTHENTICATION_API_KEY of your server'
```

An **instance** is one WhatsApp account. This creates one with the name `support`, and waits until you link the phone:

```js
// create.mjs
import { writeFile } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { YapYeti } from '@yapyeti/sdk';

const server = new YapYeti({ url: process.env.YAPYETI_URL, apiKey: process.env.YAPYETI_GLOBAL_KEY });

const { hash } = await server.instances.create({ instanceName: 'support', qrcode: true });
console.log(`YAPYETI_KEY=${hash}`);

while ((await server.instances.connectionState('support')).instance?.state !== 'open') {
  // The code changes every 45 seconds.
  const { base64 } = await server.instances.connect('support');
  if (base64) await writeFile('qr.png', base64.replace(/^.*,/, ''), 'base64');
  console.log('Scan qr.png in WhatsApp: Linked devices, Link a device');
  await wait(5000);
}
console.log('Linked');
```

Run it with `node create.mjs`. What it prints is the **key of the instance**, which only opens that account. Use it in your
programs, and leave the global key for what needs it:

```bash
export YAPYETI_KEY='the key of the instance'
```

```js
// send.mjs
import { YapYeti } from '@yapyeti/sdk';

const yapyeti = new YapYeti({ url: process.env.YAPYETI_URL, apiKey: process.env.YAPYETI_KEY });

const sent = await yapyeti.messages.sendText('support', { number: '15550100001', text: 'Hello from YapYeti' });
console.log(`Sent: ${sent.key?.id}`);
```

Change the number for one that you can look at. A new account can write to three people a day who have not written to it:
[Send limits](../../docs/send-limits.md) explains it. WhatsApp has limits of its own, and `yapyeti.settings.getAccountLimits`
tells what it says about them: see [When WhatsApp limits an account](../../docs/account-limits.md).

To send a file, give its public address or its content in base64: `messages.sendMedia('support', { number, mediatype: 'image',
media: 'https://example.com/photo.jpg' })`.

## Receive messages

The server sends each event to a URL of yours. `WEBHOOK_URL` is that URL, and `WEBHOOK_KEY` a long text that only the two know:

```bash
export WEBHOOK_URL='https://your-program.example.com'
export WEBHOOK_KEY="$(openssl rand -hex 32)"
```

```js
// receive.mjs
import { createServer } from 'node:http';
import { readWebhook, YapYeti, YapYetiWebhookError } from '@yapyeti/sdk';

const { WEBHOOK_URL: url, WEBHOOK_KEY: jwtKey } = process.env;
if (!url || !jwtKey) throw new Error('WEBHOOK_URL or WEBHOOK_KEY is missing');

createServer(async (request, response) => {
  try {
    const event = await readWebhook(request, { jwtKey });
    if (event.event === 'messages.upsert' && !event.data.key?.fromMe) {
      console.log(`${event.data.pushName}: ${event.data.message?.conversation}`);
    }
    response.writeHead(200).end();
  } catch (error) {
    // With 503, the server sends it again later. With the status of the error, it does not.
    response.writeHead(error instanceof YapYetiWebhookError ? error.status : 503).end();
  }
}).listen(process.env.PORT ?? 3000);

const yapyeti = new YapYeti({ url: process.env.YAPYETI_URL, apiKey: process.env.YAPYETI_KEY });
const { warnings } = await yapyeti.events.setWebhook('support', {
  webhook: { enabled: true, url, headers: { jwt_key: jwtKey }, events: ['MESSAGES_UPSERT'] },
});
console.log('Waiting for messages', warnings ?? '');
```

If your program is on your own network, or on the same computer, nothing arrives until the server has
`OUTBOUND_ALLOW_PRIVATE_NETWORK=true`: [Receive messages](../../README.md#receive-messages) tells what else that opens.

`readWebhook` also takes the request of Express or Fastify, and the `Request` of the frameworks that use it.

**Take care of the address and of what arrives.**

- **The address of the webhook is secret**, and so is `WEBHOOK_KEY`. Use HTTPS, and do not write them in a log or in a public page.
- **Do not store the whole body of the request.** It has the key of the instance inside. Store the event that `readWebhook` gives:
  the key is in `event.apikey`, and it does not come out when you print the event, copy it or turn it into JSON. With
  `AUTHENTICATION_EXPOSE_IN_FETCH_INSTANCES=false` in the server, the events go without it.
- **Give each instance its own `WEBHOOK_KEY`** if the instances do not trust each other. `readWebhook` checks the token that comes
  with each event, which lasts ten minutes: it tells that whoever sends knows that key. It does not cover the content, nor which
  instance it is.
- **If somebody saw a request**, change `WEBHOOK_KEY`. The key of an instance cannot be changed: delete the instance and create it
  again, which also deletes its messages.
- **The global webhook of the server** (`WEBHOOK_GLOBAL_URL`) goes without a token. `readUncheckedWebhook` reads its events, and
  checks nothing: close that URL in another way.

An event can arrive twice: `data.key.id` tells whether you already have that message.
With `GROUP_JOIN_REQUEST` in `events` you also get `group.join.request`, when somebody asks to join a group, and
`yapyeti.groups.updateJoinRequests` admits or rejects them: see [Requests to join a group](../../docs/join-requests.md).
[Webhook delivery](../../docs/webhook-delivery.md) has the rest.

It reads events of up to 64 MB, because files can come inside, and that takes several times as much memory. If yours only bring
texts, lower it: `readWebhook(request, { jwtKey, maxBytes: 5_000_000 })`. If a framework reads the body before, its own limit counts.

## Place a call

The server needs `VOIP_ENABLED=true`. Nobody can be called until the owner allows some numbers, once and with the global key:

```js
// call.mjs
import { YapYeti } from '@yapyeti/sdk';

const url = process.env.YAPYETI_URL;
const server = new YapYeti({ url, apiKey: process.env.YAPYETI_GLOBAL_KEY });
const yapyeti = new YapYeti({ url, apiKey: process.env.YAPYETI_KEY });

// The numbers that begin with 1555.
await server.calls.settings('support', { limits: { allowedDestinations: ['1555*'] } });

const { callId, status } = await yapyeti.calls.place('support', { number: '15550100001' });
console.log(`Call ${callId}: ${status}`);
```

With only this, the person hears nothing: [Voice calls](../../docs/voice/README.md) says how to play audio or connect the call to a
voice agent.

## Errors

```js
// errors.mjs
import { YapYeti, YapYetiApiError, YapYetiError } from '@yapyeti/sdk';

const yapyeti = new YapYeti({ url: process.env.YAPYETI_URL, apiKey: process.env.YAPYETI_KEY });

try {
  await yapyeti.messages.sendText('another-account', { number: '15550100001', text: 'Hello' });
} catch (error) {
  if (error instanceof YapYetiApiError) console.log(error.status, error.reasons);
  if (error instanceof YapYetiError && error.outcomeUnknown) console.log('It may have left: look before you repeat it');
}
```

| Error | When | What it has |
|---|---|---|
| `YapYetiApiError` | The server said no | `status`, `reasons`, `body`, and `retryAfter` in seconds if the server asks you to wait |
| `YapYetiConnectionError` | There is no answer that can be used | `reason`: `timeout`, `aborted`, `network`, `redirect`, `not-json` or `too-large`. `code`, such as `ECONNREFUSED` |
| `YapYetiWebhookError` | What arrived is not an event of your server | `status`, to answer with it |
| `YapYetiError` | An option or a name is wrong. The others are also one of these | `message` |

**Look at `outcomeUnknown` before you repeat something.** With `true`, the message may have left, or the phone may be ringing.
With `false`, nothing says so, which is not a proof: a program that repeats a send by itself has to look for the message first.

## What it does by itself

- **It never repeats a send or a call that may have been done.** It repeats what reads, up to two times, if the connection
  fails or the server answers `429`, `502`, `503` or `504`. Anything else, only if the server says that it was not ready and
  did nothing: a `503` with `nothingSent: true` and `Retry-After`.
- **A call ends in 90 seconds at most**, with its repeats. The server can hold a message for almost a minute until its turn comes,
  and hanging up cancels it.
- **The key does not show** in the errors, nor when you print the client. The client writes nothing in the log.
- **It does not follow redirects**: the key would go with them. Write the final address.
- **It refuses `http://`**, except for this computer: the key would travel without encryption. Between containers of the same network, use
  `allowHttp: true`.

| Option of `new YapYeti` | By default | |
|---|---|---|
| `timeoutMs` | `90000` | The longest that a call can take |
| `maxRetries` | `2` | Repeats of what only reads, or was not started. With `0`, none |
| `maxAnswerBytes` | 64 MB | The largest answer that is read. A long recording or a large file needs more |
| `allowHttp` | `false` | Accept `http://` to another computer |
| `fetch` | The one of the system | Another one, to go through a proxy or to add headers. It has to obey `signal` |

`timeoutMs`, `maxAnswerBytes` and `signal`, which cancels, also go in each call, at the end:
`yapyeti.chats.findChats('support', {}, { timeoutMs: 5000, signal })`.

## The types

They are made from the description of the API that your server has in `/docs`, and so are the texts that your editor shows. The
types of what you send come from what the server checks. **The ones of the answers come from one recorded answer**: another one can lack
a field or have it empty, so all of them can be `undefined` or `null`, and a field that was not in the recorded one is `unknown`.

After changing the API, `npm run sdk:generate` writes them again. A test fails until you do.

## License

Source available: Apache 2.0 with [additional conditions](../../LICENSE), the ones of YapYeti. One of them is to tell the
administrators of your system that it uses Evolution API.
