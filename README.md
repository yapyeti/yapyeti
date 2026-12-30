<!-- Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0. -->

# YapYeti

REST API for WhatsApp, based on Evolution API 2.4.0 by Evolution Foundation. You link one or more WhatsApp accounts and
send, receive and call over HTTP.

[yapyeti.dev](https://yapyeti.dev) · [Documentation](docs/README.md) · [Changes](CHANGELOG.md) ·
[Report a vulnerability](SECURITY.md)

- **Accounts** through WhatsApp Web, with a QR code, or through the official API of Meta.
- **Messages, groups, communities and channels**, with [send limits](docs/send-limits.md) for each WhatsApp Web account.
- **Events** by webhook, WebSocket, RabbitMQ, Kafka, Amazon SQS, NATS or Pusher.
- **Bots and help desks**: Chatwoot, Typebot, OpenAI, Dify, Flowise, n8n and others.
- **Voice calls**, which can go to [your own voice agent or PBX](docs/voice/README.md).
- **Two pages for people**, which you install apart: [a phone](docs/voice/browser-phone.md) to call and answer, and
  [a panel](docs/web-panel.md) to read the chats and answer.
- **For your code and for an AI**: [a client for TypeScript](sdk/typescript/README.md) and
  [an MCP server](tools/mcp-server/README.md).

**Source available**, not open source in the strict sense: Apache 2.0 with [additional conditions](#license).

**Before you link a number.** WhatsApp Web accounts work through [Baileys](https://github.com/WhiskeySockets/Baileys), a
library that is not from WhatsApp. WhatsApp can restrict or ban an account that uses it, and nothing here prevents that. The
official API is the way that Meta supports, and it charges for messages.

**Coming from Evolution API?** Do not follow the installation below: read [Move from Evolution API](docs/from-evolution-api.md)
first. Two servers must never use the same session.

## Install it without building

You need OpenSSL, curl and Docker with Compose 2.24.4 or later, on an x86-64 computer. Docker downloads a published
image: nothing is compiled. On ARM64, such as a Raspberry Pi, [build it](#install-it-with-docker). It is for PostgreSQL, which the file below starts for you.

```bash
openssl version &&
mkdir yapyeti &&
cd yapyeti &&
curl -fsSL -o docker-compose.yaml https://github.com/yapyeti/yapyeti/releases/latest/download/docker-compose.yaml &&
curl -fsSL -o .env https://github.com/yapyeti/yapyeti/releases/latest/download/env.example &&
chmod 600 .env &&
sed -i.bak \
  -e "s/^AUTHENTICATION_API_KEY=$/AUTHENTICATION_API_KEY=$(openssl rand -hex 32)/" \
  -e "s/^POSTGRES_PASSWORD=$/POSTGRES_PASSWORD=$(openssl rand -hex 32)/" .env &&
rm .env.bak &&
docker compose up -d --wait &&
curl http://localhost:8080
```

The answer says `Welcome to YapYeti, it is working!`. The first command that fails stops the rest: if it was a download, run
`cd ..`, delete the `yapyeti` folder and run the block again; later, run only `docker compose up -d --wait`. Then go to [Send your first message](#send-your-first-message). **Calls
are not in the image**: see [Calls](docs/docker.md#calls). To update, to go back, or if you already built your own, see
[Docker](docs/docker.md). If an Evolution API already runs on this computer, do not run this: both use port 8080 and the network
`evolution-net`.

## Install it with Docker

This one builds the image from the code, on your computer. You need Git, OpenSSL and Docker with Compose 2.24.4 or later. Install Docker as [its guide](https://docs.docker.com/engine/install/)
says. On Linux, if it answers `permission denied`, add your user to the `docker` group and log in again. On Windows, do everything
inside WSL. The image is built on your computer: the first time takes about 15 minutes on four cores and about 4 GB of free memory for Docker.

If an Evolution API already runs on this computer, stop here: both use port 8080 and the network `evolution-net`.

1. Download it, and write a key and a database password of your own in `.env`:

   ```bash
   openssl version &&
   git clone https://github.com/yapyeti/yapyeti.git &&
   cd yapyeti &&
   install -m 600 .env.example .env &&
   sed -i.bak \
     -e "s/^AUTHENTICATION_API_KEY=$/AUTHENTICATION_API_KEY=$(openssl rand -hex 32)/" \
     -e "s/^POSTGRES_PASSWORD=$/POSTGRES_PASSWORD=$(openssl rand -hex 32)/" .env &&
   rm .env.bak
   ```

   The first command that fails stops the rest. **Solve the error before you go on.** If it says that `yapyeti` already exists,
   nothing in that folder has changed. If it is a YapYeti of yours, do not install it again: `cd yapyeti` and go on with step 2.
   If it is something else, run the block in another folder.

   `AUTHENTICATION_API_KEY` is the **global key**: whoever has it controls every account of the server. If you write
   `POSTGRES_PASSWORD` by hand, use only letters and digits, because it goes inside an address.

2. Build it and start it. The command ends when the API is ready:

   ```bash
   docker compose up -d --build --wait
   curl http://localhost:8080
   ```

   The answer says `Welcome to YapYeti, it is working!`. If it does not, see [If it does not start](#if-it-does-not-start).

## Send your first message

Run these in the same folder. The first line reads the key from `.env` into `$KEY`, which is gone when you close the terminal.

1. Create an **instance**, which is one WhatsApp account. Here it is called `support`:

   ```bash
   KEY=$(grep '^AUTHENTICATION_API_KEY=' .env | cut -d= -f2-)
   curl -X POST http://localhost:8080/instance/create \
     -H "apikey: $KEY" -H 'content-type: application/json' \
     -d '{"instanceName": "support", "qrcode": true}'
   ```

   The `hash` of the answer is the **key of the instance**. It only opens the routes of that account: give this one to your
   programs, and keep the global key for you.

   When you link the phone, its earlier chats and messages are downloaded and saved in your database. If you do not want that,
   write `DATABASE_SAVE_DATA_HISTORIC=false` in `.env` now, and apply it with `docker compose up -d --wait`. See
   [the history](docs/history.md).

2. Save the QR code as an image:

   ```bash
   curl -s http://localhost:8080/instance/connect/support -H "apikey: $KEY" \
     | sed -n 's/.*"base64":"data:image\/png;base64,\([^"]*\)".*/\1/p' | base64 -d > qr.png
   ```

   Open `qr.png` and scan it with the phone: WhatsApp, **Linked devices**, **Link a device**. It changes every 45 seconds. If
   the phone refuses it, or the file is empty, run the command again. [The panel](docs/web-panel.md) shows it on a page,
   but it is installed apart.

   If the file is still empty, run the same `curl` without the `| sed` part and read the answer. With `waitingForCode`, the code
   has not arrived yet: run the command again in a few seconds. With `"status":424`, the connection with WhatsApp closed: do what
   `message` says before you try again. If not, the key may be empty, because it is a new terminal, the instance may not exist,
   or it is already linked (`open`).

   **If the server is another computer**, run `scp user@your-server:yapyeti/qr.png .` on yours to get the image, and
   `ssh -L 8080:127.0.0.1:8080 user@your-server` to open its `/docs`, below.

3. Check that it is linked. `state` has to be `open`:

   ```bash
   curl http://localhost:8080/instance/connectionState/support -H "apikey: $KEY"
   ```

4. Send. Change the number for one that you can look at, with its country code and only digits:

   ```bash
   curl -X POST http://localhost:8080/message/sendText/support \
     -H "apikey: $KEY" -H 'content-type: application/json' \
     -d '{"number": "15550100001", "text": "Hello from YapYeti"}'
   ```

   `"status":"PENDING"` in the answer says that it left. Look at that phone.

Every route, with its examples and a button to try it, is at [http://localhost:8080/docs](http://localhost:8080/docs).

**New WhatsApp Web accounts start with limits**: 10 messages a minute, 200 a day, and 3 a day to people who have not written to
you. The official API and the other channels have none.
Past them the answer is `429` and nothing is sent. [Send limits](docs/send-limits.md) explains how to change them. Creating
groups and adding people to them have no limit here.

## Receive messages

[Receive events on your server](docs/guides/receive-events.md) goes step by step, with a small program to try it. In short, give the
instance the address of your server. **Change `https://example.com/whatsapp` for yours**:

```bash
curl -X POST http://localhost:8080/webhook/set/support \
  -H "apikey: $KEY" -H 'content-type: application/json' \
  -d '{"webhook": {"enabled": true, "url": "https://example.com/whatsapp", "events": ["MESSAGES_UPSERT", "CONNECTION_UPDATE"]}}'
```

Each event arrives as a `POST` with JSON. What they bring is under **Webhooks** in `/docs`, and
[Webhook delivery](docs/webhook-delivery.md) says how they are repeated. By default **each event carries the key of the
instance** in `apikey`: send them only to servers that you trust. With the official API that key is the access token of
Meta: see [The key inside](docs/webhook-delivery.md#the-key-inside).

**If your server is on this computer or on your own network**, nothing arrives until you do these two things. The answer of
`webhook/set` says so in `warnings`.

1. Write `OUTBOUND_ALLOW_PRIVATE_NETWORK=true` in `.env`. It also lets whoever has a key make the server open other
   internal addresses, such as the one of a file to send: do not use it if you give keys to people you do not trust.
2. In Docker, `localhost` is the container itself. Create `docker-compose.override.yaml` with the lines below, and use
   `http://host.docker.internal:3000/whatsapp`, with your port. Your server has to listen on `0.0.0.0`, not only on
   `127.0.0.1`. **That also opens the port to everyone who reaches your computer**: in your firewall, block it from the internet
   and allow it only from the networks of Docker.

   There is only one `docker-compose.override.yaml`. If you already have it, add the lines under your `services:` and `api:`; do
   not replace the file, nor write those two words again:

   ```yaml
   services:
     api:
       extra_hosts:
         - "host.docker.internal:host-gateway"
   ```

Then apply both with `docker compose up -d`.

## Open it to others

Only this computer reaches port 8080, and PostgreSQL and Redis publish no port. To open the API:

1. Write your public address in `SERVER_URL`, in `.env`. If you use the official API, the Evolution channel or EvoHub, write also
   `WA_BUSINESS_APP_SECRET`, `EVOLUTION_WEBHOOK_SECRET` or `EVOLUTION_HUB_WEBHOOK_SECRET`. Without its secret, whoever knows the
   id of the number can post false messages to that channel.
2. Apply it with `docker compose up -d`. `docker compose restart` does not read `.env` again.
3. Only then, put a reverse proxy with HTTPS in front of `http://127.0.0.1:8080`. Give it a waiting time of more than 60 seconds,
   and let it pass requests of up to 136 MB: nginx passes 1 MB unless you write `client_max_body_size 136m;`. If you use the
   WebSocket, it also has to pass the headers `Upgrade` and `Connection`.

`/docs` is then public too: see [how to turn it off](docs/api.md#turn-it-off).

Leave `SERVER_PORT` at `8080` with Docker: the published port and the health check are fixed in `docker-compose.yaml`. To use
another port on your computer, create `docker-compose.override.yaml`, or add to the one you have:

```yaml
services:
  api:
    ports: !override
      - "127.0.0.1:9090:8080"
```

Then use 9090 instead of 8080 in every command of this page, in your proxy and in `SERVER_URL`.

## If it does not start

```bash
docker compose ps
docker compose logs --tail 50 api
```

| What you see | What to do |
|---|---|
| `write your own in .env` | `AUTHENTICATION_API_KEY` or `POSTGRES_PASSWORD` is empty |
| `is a public key from the example files` | Write a key of your own |
| `port is already allocated` or `address already in use` | Another program uses port 8080: see [above](#open-it-to-others) |
| `Migration failed`, with `P1000` | The password in `.env` is not the one that the database was created with. PostgreSQL only reads it the first time. See below |
| The build stops at `npm ci` with `ETIMEDOUT`, `ECONNREFUSED`, `ECONNRESET`, `ENOTFOUND` or `EAI_AGAIN` | The packages could not be downloaded. Check that Docker has internet, and that your firewall or proxy lets it reach `registry.npmjs.org`. Then run the command again |
| The build stops without an error, or says `Killed` | There is not enough memory. Add swap, or build on a larger computer |

**`P1000`:** put back the `.env` that you had. If it is lost, this gives the database the password of the `.env` that you have now,
and deletes nothing:

```bash
docker compose stop api
docker compose up -d --wait evolution-postgres
docker compose exec -T evolution-postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v name="$POSTGRES_USER" -v new="$POSTGRES_PASSWORD"' <<'SQL'
ALTER USER :"name" PASSWORD :'new';
SQL
docker compose up -d --wait
```

To start again from nothing, `docker compose down -v`. It **deletes the accounts, the messages and the recordings**.

## Without Docker

You need Node.js 24, ffmpeg, PostgreSQL or MySQL 8, and Redis, which is recommended. `docker-compose.dev.yaml` starts
PostgreSQL and Redis on this computer only. That file is for trying and developing. **Redis has the only copy of the encryption
keys of your linked numbers**: copy it together with the database. If you use a Redis of your own, it has to keep its data on disk,
with `appendonly yes` and `maxmemory-policy noeviction`:

```bash
git clone https://github.com/yapyeti/yapyeti.git &&
cd yapyeti &&
install -m 600 .env.example .env &&
npm ci &&
docker compose -f docker-compose.dev.yaml up -d --wait
```

The first command that fails stops the rest. If it is one of the last two, you are already in `yapyeti`: solve the error and run
only those two again.

Write in `.env` a key of your own in `AUTHENTICATION_API_KEY`, and add the addresses of those two:

```bash
DATABASE_CONNECTION_URI='postgresql://evolution:evolution@localhost:5432/evolution_db?schema=evolution_api'
CACHE_REDIS_URI=redis://localhost:6379/6
```

```bash
npm run db:generate &&
npm run db:deploy &&
npm run build &&
npm run start:prod
```

- `npm run db:deploy` needs a Unix shell. On Windows use WSL, or `npm run db:deploy:win`, which is **not verified**.
- Without Docker the port is open **on all the networks of the computer**: close it in your firewall.
- While ffmpeg converts an audio, it keeps a copy in the temporary folder, which has to be writable.
- To change the code, use `npm run dev:server` instead of the last two. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Other databases

**PostgreSQL of your own.** Write its address in `DATABASE_CONNECTION_URI`. `docker compose` starts its own too, and still
asks for `POSTGRES_PASSWORD`.

**MySQL.** Only MySQL 8: MariaDB is not supported. In `.env`, write `DATABASE_PROVIDER=mysql` and
`DATABASE_CONNECTION_URI=mysql://user:password@host:3306/evolution_db`, and start it with `docker compose up -d --build`. The
image is built for one database, so build it again whenever you change `DATABASE_PROVIDER`. If you build it by hand, without
compose, add the database to the command: `docker build --build-arg DATABASE_PROVIDER=mysql .`.

If you add `initSql` to the address of MySQL and it has spaces, add `prepareCacheLength=0` too, or the spaces arrive as `+` and
MySQL refuses the command.

**PgBouncer.** Set `DATABASE_PROVIDER=psql_bouncer` and write its address in `DATABASE_CONNECTION_URI`, with
`?pgbouncer=true&schema=evolution_api`. The migrations that run at start use that same address, and in transaction mode
PgBouncer can make them fail: give it a pool in session mode.

## What it connects to

A new installation opens no connection on its own, and sends no usage data to anyone. These are the ones that you open:

| When | Where |
|---|---|
| Connecting an instance | WhatsApp, and GitHub for the current WhatsApp Web version when WhatsApp does not give it |
| Sending a text with a link | The address of that link, for its preview |
| Sending a file by its address | That address |
| Using the official API, or reading your own catalog | `graph.facebook.com`, and the addresses that Meta gives for each file |
| Using an OpenAI bot or its transcription of audios | `api.openai.com` |
| Turning on an integration or a webhook | The addresses you set |
| Setting a proxy | The proxy, and `icanhazip.com` to check that it works |
| Setting a Wavoip token | `devices.wavoip.com`, which receives the account of the instance to handle its calls |
| Using EvoHub | `api.evohub.ai` |
| Turning on `TELEMETRY_ENABLED` | The server that you write in `TELEMETRY_URL`: the pattern of each route, the type of each message, the version and the time |

### With a proxy

A WhatsApp Web instance with a proxy, its own (`POST /proxy/set/{instance}`) or the one of the server (`PROXY_HOST`), uses it for
the connection, the version of WhatsApp Web and the files that it sends to WhatsApp and gets from it. If the proxy does not let
the files through, they are not downloaded, the log says why, and the instance stays connected.

**An instance that is already connected does not change by itself.** After `POST /proxy/set/{instance}`, its open connection and
the files that it sends go on as before until it connects again. To use the new proxy now, call `POST /instance/restart/{instance}`.

The proxy looks up the names of the addresses that it is asked for, so a proxy in your own network must not reach internal services.

These go straight from your server, without the proxy:

| What | Who sees the address of your server |
|---|---|
| The sound of [voice calls](docs/voice/README.md#what-it-does-not-do), by UDP | WhatsApp |
| A video, an audio, a document, the picture of a product or the file of a status that you send by its address | The server of that address, not WhatsApp |
| The list of proxies, if `PROXY_HOST` is the address of one | The server of the list |
| Wavoip | Wavoip |

## Documentation

[docs/README.md](docs/README.md) has a guide for each thing that you may want to do. These are some:

| To | Read |
|---|---|
| Receive events on your server | [docs/guides/receive-events.md](docs/guides/receive-events.md) |
| Answer calls with an AI | [docs/guides/answer-calls-with-an-ai.md](docs/guides/answer-calls-with-an-ai.md) |
| Use it from your code: TypeScript, Python or any other language | [docs/guides/use-it-from-your-code.md](docs/guides/use-it-from-your-code.md) |
| Come from Evolution API | [docs/from-evolution-api.md](docs/from-evolution-api.md) |
| Put it in production | [docs/production.md](docs/production.md) |
| Make copies, update it, watch it and free disk | [docs/operations.md](docs/operations.md) |
| Find out why something does not work | [docs/troubleshooting.md](docs/troubleshooting.md) |

Bugs and ideas go in the [issues](https://github.com/yapyeti/yapyeti/issues), and [CONTRIBUTING.md](CONTRIBUTING.md) says how
to change the code. A security problem is **not** an issue: write to **security@yapyeti.dev** or follow
[SECURITY.md](SECURITY.md).

## License

Apache License 2.0 with additional conditions, which come from Evolution API. In short, and [LICENSE](LICENSE) is what counts:

- **This system uses Evolution API**, and whoever runs it has to be able to know. If you use YapYeti in a project, also a
  closed one, show that notice to your administrators, in your documentation or your settings page. YapYeti gives it in
  `GET /`, in `/docs` and in its log.
- The logo and the copyright notices of the web panel of Evolution API cannot be changed. YapYeti comes without that panel.
- Who does not meet these conditions may need a commercial license from the producer of Evolution API.

YapYeti is not affiliated with Evolution Foundation. "Evolution API" is their trademark: see [TRADEMARKS.md](TRADEMARKS.md).
The other notices are in [NOTICE](NOTICE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Thanks to [CodeChat](https://github.com/code-chat-br/whatsapp-api), where Evolution API began, and to
[Baileys](https://github.com/WhiskeySockets/Baileys).
