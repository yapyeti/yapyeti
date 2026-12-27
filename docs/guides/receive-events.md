# Receive events on your server

At the end, each message that arrives on WhatsApp reaches a program of yours, which checks that YapYeti sent it. You try it first
on the computer of YapYeti, and then you take it to your server.

You need:

- YapYeti running with Docker, and an instance called `support` [linked to WhatsApp](link-a-number.md).
- A **second phone** with WhatsApp, to write to it.
- A terminal in the folder of YapYeti. Use the same one until the end.

The answers of this page show only the fields to look at. `...` is a value that will be another one.

## Try it on this computer

1. Save this as `receive.mjs`, in the folder of YapYeti:

   ```js
   // receive.mjs
   import { createServer } from 'node:http';
   import { json } from 'node:stream/consumers';

   const { SECRET, HOST = '127.0.0.1', PORT = 3000 } = process.env;
   if (!SECRET) throw new Error('SECRET is missing');

   createServer(async (request, response) => {
     // Only YapYeti knows the secret. Anybody else gets nothing.
     if (request.headers['x-secret'] !== SECRET) return response.writeHead(401).end();

     const body = await json(request).catch(() => undefined);
     // It was cut on the way: with this answer, YapYeti sends it again.
     if (!body) return response.writeHead(503).end();
     // Answer at once, and work afterwards: YapYeti waits for this answer.
     response.writeHead(200).end();

     const { event, data } = body;
     if (event !== 'messages.upsert') return console.log(event);
     console.log({ from: data.pushName, text: data.message?.conversation ?? data.messageType });
   }).listen(PORT, HOST, () => console.log('Waiting for events'));
   ```

2. Make a secret, and start the program next to YapYeti. It opens no port on your computer:

   ```bash
   SECRET=$(openssl rand -hex 32)
   docker run -d --name receiver --network yapyeti-connectors -e HOST=0.0.0.0 -e SECRET="$SECRET" \
     -v "$PWD/receive.mjs:/receive.mjs:ro" node:24-alpine node /receive.mjs
   ```

   ```bash
   docker logs receiver
   ```

   ```text
   Waiting for events
   ```

3. YapYeti does not send events to a private network until you allow it. Change this line in `.env`:

   ```env
   OUTBOUND_ALLOW_PRIVATE_NETWORK=true
   ```

   **It opens more than this**: whoever has the key of an instance can make the server open other addresses of your network. Put
   `false` back when you finish the trial.

   Apply it. YapYeti starts again:

   ```bash
   docker compose up -d --wait
   KEY=$(grep '^AUTHENTICATION_API_KEY=' .env | tail -1 | cut -d= -f2- | tr -d "\"'")
   ```

   The account links itself again, which takes some seconds. Until then it says `close` or `connecting`: ask again until it says `open`:

   ```bash
   curl http://localhost:8080/instance/connectionState/support -H "apikey: $KEY"
   ```

   ```json
   {"instance": {"state": "open"}}
   ```

4. Give YapYeti the address of the program. What you write in `headers` goes with each event:

   ```bash
   curl -X POST http://localhost:8080/webhook/set/support \
     -H "apikey: $KEY" -H 'content-type: application/json' \
     -d '{"webhook": {"enabled": true, "url": "http://receiver:3000/", "headers": {"x-secret": "'"$SECRET"'"}, "events": ["MESSAGES_UPSERT", "CONNECTION_UPDATE"]}}'
   ```

   ```json
   {"url": "http://receiver:3000/", "enabled": true, "events": ["MESSAGES_UPSERT", "CONNECTION_UPDATE"]}
   ```

   If the answer has `warnings`, step 3 is not applied yet.

5. From the second phone, write to the number of `support`: *Is my order ready?* Then look at what the program got:

   ```bash
   docker logs receiver
   ```

   ```text
   { from: '...', text: 'Is my order ready?' }
   ```

   There can be lines that say `connection.update`: the program is also told each time that the connection of the account changes.

## Take it to your server

Do this when it works. Your server needs a public address with HTTPS.

1. Make another secret, and leave it in a file that only you can read:

   ```bash
   SECRET=$(openssl rand -hex 32)
   install -m 600 /dev/null receiver.env
   printf 'SECRET=%s\n' "$SECRET" > receiver.env
   ```

2. Copy it with the program, `scp receive.mjs receiver.env user@your-server:`, and start it there, with Node.js 24 and behind your
   HTTPS proxy: `node --env-file=receiver.env receive.mjs`. It listens only on `127.0.0.1`, port 3000, which is where the proxy has to
   send. With another secret it answers `401`, and the events are lost.
3. Do step 4 again in this terminal, with `https://` and your address. Write the final one: an address that redirects loses the event.

**When the trial is over**, also if you do not go on, put `OUTBOUND_ALLOW_PRIVATE_NETWORK=false` back in `.env`, apply it with
`docker compose up -d --wait`, and take the program out:

```bash
docker rm -f receiver
rm -f receiver.env
```

**What your program has to take care of:**

- **Answer 2xx, and fast.** Work afterwards. Without an answer in the time of `WEBHOOK_REQUEST_TIMEOUT_MS`, YapYeti sends the event
  again, and `400`, `401`, `403`, `404` and `422` lose it: while you are not ready, answer `503`.
- **The same event can come twice.** Keep `data.key.id`, and leave out the ones that you already have.
- **Each event has the key of the instance inside**, in `apikey`. Do not write the whole body in a log.
  [The key inside](../webhook-delivery.md#the-key-inside) says how to take it out.
- **Your own messages come too**, the ones written on the phone, with `data.key.fromMe` as `true`. A program that answers without
  looking at it can talk to itself.

[Webhook delivery](../webhook-delivery.md) has the order, the repeats and the limits. `/docs` has every event under **Webhooks**, and
the other ways to receive them: WebSocket, RabbitMQ, Kafka, Amazon SQS, NATS and Pusher. In TypeScript, the
[client](../../sdk/typescript/README.md#receive-messages) does the checking for you.

## If it does not work

| What you see | Why, and what to do |
|---|---|
| `warnings` says that the address `is of an internal network` | `OUTBOUND_ALLOW_PRIVATE_NETWORK=true` is not in `.env`, or `docker compose up -d --wait` was not run after it |
| `is not one of enum values` | An event is written wrong: capital letters and `_`, as in `MESSAGES_UPSERT` |
| `docker logs receiver` only says `Waiting for events` | Look at the log of YapYeti, `docker compose logs --since 5m api`: it says why an event could not be sent. Compare the address with the one of step 4 |
| `The container name "/receiver" is already in use` | It is from another try: `docker rm -f receiver`, and step 2 again |
| `network yapyeti-connectors not found` | YapYeti has to be running first: it creates that network |

YapYeti without Docker: start the program with `SECRET="$SECRET" node receive.mjs` in another terminal, and use
`http://localhost:3000/` in step 4.

[Problems and what to do](../troubleshooting.md) has the rest.
