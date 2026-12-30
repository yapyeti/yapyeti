<!-- Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0. -->

# 3.2.1

YapYeti now has a published image: **you can install it without building anything**, with one compose file and a `.env`. The server works as in 3.2.0.

**Coming from 3.2.0**, nothing changes if you go on building it yourself. To move to the published image without losing data, follow [Docker](docs/docker.md#move-from-a-build-of-your-own-to-the-image). **If you use calls, read [Calls](docs/docker.md#calls) first: the published image does not carry them**, and you add them on your machine with one more file.

### Added

- **The image `ghcr.io/yapyeti/yapyeti`, for amd64**, with `docker-compose.image.yaml` to install it. It is for PostgreSQL: for MySQL or an ARM64 computer, build it yourself.
- **`docker-compose.calls.yaml`**, which adds WhatsApp calls to the published image on your machine, installing from npm the separate packages that they need.
- The image carries the licence texts of what is inside, and each release the source of what its licences ask for.
- The SDK for TypeScript and the MCP server install as packages from their folders.

### Security

- **[Baileys 7.3.1](https://github.com/WhiskeySockets/Baileys/releases/tag/v7.3.1), with its security fixes.**
- The Docker image takes the security fixes of Alpine Linux when it is built.

### Changed

- **FFmpeg is built in the image without its GPL parts and without network support.** It converts voice notes and audios and takes the thumbnails of videos as before. If you ran `ffmpeg` or `ffprobe` inside the container for something of your own, `ffprobe` is no longer there and `ffmpeg` has no network. If you build the image yourself, the first build of 3.2.1 compiles it: about 10 minutes more on four cores.
- **The Docker image no longer has `npm`, `yarn` nor `corepack`,** and starts the server with `node`. If a compose file or a script of yours runs one of them inside the container, such as `npm run start:prod` as the command, run `node --network-family-autoselection-attempt-timeout=1000 dist/main.js` instead. The `tar` that `npm` carries has known flaws that no release of `npm` fixes yet.
- Without the packages of the calls, an instance with `VOIP_ENABLED=true` says what is missing instead of failing with the name of a module.

# 3.2.0

The panel in the browser has a card for each person and calls, and there is a connector for a CRM. They run apart, and whoever does not install them notices nothing. **The server has something new too**: it says who asks to join a group and what limits WhatsApp puts on an account, and an instance can have the permission to change who it can call. What acts by itself, as the rules to accept people or to stop new chats, is off until you turn it on. The rest works as in 3.1.0, except what is under Changed and Fixed.

**Coming from 3.1.0**, [update it as always](docs/operations.md#update). There are two migrations, which only add to the database, and the new settings are optional. In your programs, look at what `updateJoinRequests` answers now. The two new events do not come to whoever has their events saved until they add them, and the entry of each one says who does get them. If you start the panel without Docker, look at the version of Node.js that it needs. If you come from another version, read also the notes of the ones in between.

### Added

- **A card for each person, in the panel.** From a chat, the team sees who that customer is, puts labels and writes notes, each one with who wrote it and when. The list of chats can be filtered by label, and looks for a name or a number among all of them. If two people change the same note at once, both texts are shown and none is lost. The labels and the notes stay in a file of the panel: neither WhatsApp nor YapYeti has them. See [labels and notes](docs/web-panel.md#labels-and-notes), with where they are kept, how to copy them and how to delete what there is of a person.

  The panel now needs a folder where it can write. With the `docker-compose.yaml` of `tools/web-panel` there is nothing to do: the update makes the volume. If you start it with a file of your own, or without Docker, read [how to update it](docs/web-panel.md#update-it).

- **Calls inside the panel**, with [the phone in the browser](docs/voice/browser-phone.md) that came in 3.1.0. When somebody calls, every open page that is not on a call shows who it is, with their labels, and whoever answers has their card beside. People also call from a chat or from a card, and when the call ends they can write a note. The calls go through that phone, with its limits, and its password never reaches the browser. It is off until you set it: see [calls inside the panel](docs/web-panel.md#calls-inside-the-panel). It is tested with a simulated WhatsApp, and not with a real account.
- **Choose in the panel who the phone can call**: any number, or only the ones of a list. **Nothing opens by itself**: whoever has the global key gives an instance the permission, with `instanceCanChange` in the limits of the voice, and from then on its key can change who can be called and, up to a most, the calls at the same time, in `POST /voip/limits/{instance}`. So could any other program that has that key. See [how to do it](docs/web-panel.md#who-can-be-called).
- **A connector that logs the conversations and calls of WhatsApp in a CRM**, in `tools/crm-connector`: in HubSpot, in Twenty (its cloud or a server of your own), or through a signed notice for n8n, Make, Zapier or your own program. It runs apart, and nothing changes in the server. **It has not been tested with a real HubSpot account, nor the whole way from WhatsApp to a real Twenty**, only with simulated ones, made from the documentation of the first and from the source code of the second. The part that writes in Twenty was also tried alone with a real one, empty and on a server of our own, and not with its cloud. To erase a person of Twenty also deletes what its timeline kept of their notes: the role of the key has to be able to destroy `timelineActivities`. See [docs/crm.md](docs/crm.md).
- **The event `GROUP_JOIN_REQUEST`**, which arrives as `group.join.request`: somebody asks to join a group, stops asking or is rejected, with the person, their phone when it is known, and whether they came by the link. It goes by the webhook, WebSocket, RabbitMQ, NATS, SQS, Kafka and Pusher, in WhatsApp Web instances. **Whoever has their events saved does not get it until they add it.** Whoever saves them again without `events` does, and so do an instance created with a webhook and no `events`, and the programs that use `WEBSOCKET_GLOBAL_EVENTS=true`. For the whole server there is a new variable for each way, off by default, such as `WEBHOOK_EVENTS_GROUP_JOIN_REQUEST`. Not tested with the real WhatsApp. See [Requests to join a group](docs/join-requests.md).
- **Accept with rules the requests to join**, with `POST /group/joinRules`: in each group, a list of phones, the countries they are from, or both. **It is off until you turn it on**, and it needs a limit of people for one day. It accepts one person at a time, a minute apart unless you say otherwise. In doubt it accepts nobody: when WhatsApp does not say the phone, when a member proposed the person, or when an administrator turned them away since the group has a rule, you get a second notice with the reason. If WhatsApp does not answer an order, asks to go slower or refuses something that is not about the person, the rules stop until you turn them on again. This version adds two tables, which its migration creates, and the version before works with them there. Not tested with the real WhatsApp. See [Accept with rules](docs/join-requests.md#accept-with-rules).
- **Know when WhatsApp limits an account**, with `GET /settings/accountLimits`: whether it is restricted, until when, and how many new chats it has left. What WhatsApp does not say is `unknown`, with the reason, and never "no limit". WhatsApp is asked when you want to know it and never on a timer: at most every six hours, or after one if there is a sign of a change. Only in WhatsApp Web instances. Not tested with the real WhatsApp. See [When WhatsApp limits an account](docs/account-limits.md).
- **The event `ACCOUNT_LIMITS_UPDATE`**, which arrives as `account.limits.update` when WhatsApp says something different, by the same ways as the others. That a date has passed does not arrive. **Whoever has their events saved does not get it until they add it**, with the same exceptions as `GROUP_JOIN_REQUEST`. For the whole server there is a new variable for each way, off by default, such as `WEBHOOK_EVENTS_ACCOUNT_LIMITS_UPDATE`.
- **`stopNewChats`, in the send limits of an instance**: while WhatsApp says that the account cannot write to new people, what goes to them answers `429` and the rest goes on. **It is off until you turn it on.** See [how it works](docs/account-limits.md#stop-writing-to-new-people-meanwhile).
- **`updateJoinRequests`, in groups and communities, says who got in and who did not.** Each person has `done` and `reason`, with their `lid` and `phoneNumber`, and `allDone` tells whether it went well for everybody. An answer of WhatsApp that names nobody was an empty list with `201`: now each person comes with `status: "unknown"` and `done: null`.

### Changed

- **`updateJoinRequests` sends the `@lid` of each person and, if it is known, their phone**, as the new WhatsApp Web does, or the phone alone in a group that is known to go by phones. It sent only the address that you gave. `participants[].status` is as it was. `participants[].jid` is the address that you asked with, and the one that WhatsApp answers with comes in `lid` or `phoneNumber`; only somebody that cannot be matched with whom you asked for has the address of WhatsApp. Somebody asked for twice, by phone and by `@lid`, comes once if the API knows that both are the same person. When WhatsApp refuses the whole order, the error has an `advice` next to its `reason`. Without an answer, it ends in 15 seconds and not in 60.
- **The panel and the phone in the browser have the new icon and the logo of YapYeti**, in place of the name in letters, in the header and where one signs in. During a call the panel has its Y.
- **What is written in the phone in the browser is smaller**: the number, the notices and the buttons have the same sizes while one dials, during a call and after it, and to answer and to decline are as large.
- **Without Docker, the panel needs Node.js 22 from 22.24, 24 from 24.24, or any from 26.15.** The ones before go on reading what comes from a connection that the panel has already closed: whoever reaches its port, without a password, can fill the memory. It was so in 3.1.0 too. The image of the panel already has a version that stops.

### Fixed

- **An instance that is not ready yet says so.** For a moment after a start, an instance that was saved could answer `404`, `400` or `500`, or that it had no webhook or settings. Now it answers `503`, with `Retry-After` and `nothingSent: true` in `response.message`: nothing was done, and it can be repeated. Another `503`, without that mark, can come after something was done. While an instance is on its way to its first connection, after a start or after its phone is linked, what sends to somebody answers it too. Bots, the limits of the sends and the secret of a channel can be read or changed meanwhile, as before. The web phone says that WhatsApp is not connected, and not that the connector fails.
- **The client for TypeScript, the MCP server and the panel repeat that request by themselves**, also when it sends. They never repeat a send that may have left.
- **An account that is connected takes less memory.** The secrets of its last 1024 messages could keep up to 64 MB until it disconnected, and now they keep some KB.
- **In the panel, two messages in a row of a new chat are two unread**, and not three for some seconds.

# 3.1.0

The server does the same as in 3.0.2. What is new are programs that run apart, and whoever does not install them notices nothing.

**Coming from 3.0.2**, [update it as always](docs/operations.md#update). There are no new settings, no migration and nothing to change in your programs. If you come from another version, read also the notes of the ones in between.

### Added

- **A client for TypeScript**, in `sdk/typescript`: every route of the API as a method with types, and the check of the events that arrive with `jwt_key`. It is a package apart, which is not published yet, and nothing changes in the server. See [its guide](sdk/typescript/README.md).
- **An MCP server**, in `tools/mcp-server`, with which Claude or another AI uses the WhatsApp of one instance. It only reads until its owner lists the numbers that it can write to or call, with a limit an hour and a day. It runs on the computer of whoever uses it, and nothing changes in the server. See [its guide](tools/mcp-server/README.md), and what it says of messages with hidden orders.
- **A phone in the browser.** People open a page, sign in, and call and answer on the WhatsApp of an instance with their microphone. It is a service apart, in `tools/voip-browser-phone`, and nothing changes for whoever does not install it. With the real WhatsApp, only a short outgoing call is verified. See [docs/voice/browser-phone.md](docs/voice/browser-phone.md).
- **A panel in the browser.** People sign in with a user and a password, see if WhatsApp is connected, read the chats and answer with text, and the key of the instance never reaches the browser. It is a service apart, in `tools/web-panel`, and nothing changes for whoever does not install it. The page is in English and Spanish, with a light and a dark theme. It is a first version: neither the real WhatsApp nor its image of Docker is verified. See [docs/web-panel.md](docs/web-panel.md).

### Fixed

- **`/docs` says what `POST /webhook/meta` and `POST /webhook/evohub` take.** They seemed to take nothing. The routes are the same.

### Documentation

- **A guide for each thing that you want to do**, in [docs/README.md](docs/README.md): link a number, send and receive, receive events on your server, answer calls with an AI, use it from your code, and [put it in production](docs/production.md). Each step says what you should see, and what to do if you do not see it. The tests follow them as they are written, over a simulated WhatsApp.
- **[Problems and what to do](docs/troubleshooting.md)**: look for the message that you see, and it says why it comes and how to fix it.
- **A webhook waits 60 seconds for the answer of your server**, `WEBHOOK_REQUEST_TIMEOUT_MS`. [Webhook delivery](docs/webhook-delivery.md#answer) said 30.
- **How to [test a change](docs/testing/README.md#test-your-change)** before a pull request: the commands, in order, and what else to run for a guide, for the installation or for the speed.

# 3.0.2

**Update to this version**: it has a security fix, the first of the list. It has no new settings and no migration.

### Fixed

- **Some texts that come from outside no longer keep the server busy.** With one of them, the API could stop answering, to every instance, for as long as it took to read it. No message, key or setting was exposed or changed.
- **Checking what a request brings takes less**, and the other instances do not wait for it. Ordinary requests get the same answer.
- **The quote, the mentions and the forwarded mark of photos, audios, videos, documents and the rest come again in `data.contextInfo`**, as in 2.3.7 and as those of the texts. A program that looked there for who is mentioned in the caption of a photo did not see it, and gave no error. They are still in `data.message.<type>Message.contextInfo` too, and nothing is removed. The same goes for the answer of a send and for `POST /chat/findMessages`, in the messages stored from now on. In Chatwoot, a file that answers a message shows which one. The preview images are left out, as in the texts.

# 3.0.1

### Fixed

- **Messages of the same second are no longer lost between pages.** `POST /chat/findMessages` gave the messages of the same second in any order, so from one page to the next some came twice and others never. Now they always come in the same order, the last one stored first. The same goes for `findChats` and `findChannels`. When the times are different, the order does not change. In MySQL, with 200,000 messages, asking for those of the whole account without filtering by chat takes longer: 1.4 s at best for the first page, 0.36 s before. Filtering by chat takes the same, and so does PostgreSQL. Measured on a busy machine.
- **A message received in the same second as another one is marked as read** when an agent answers from Chatwoot, and, after a restart, when you answer with the human pace. It could stay unread.
- **Without internet, and with the local cache instead of Redis, the log no longer has an `unhandledRejection` for each attempt to connect.** The version of WhatsApp Web that is used instead is now stored for an hour, and is not asked for again in each attempt. If something cannot be stored in the local cache, the log says so in one line.
- **The build of the image says why the packages could not be downloaded.** It ended with only `exit code: 146`. See [If it does not start](README.md#if-it-does-not-start).

### Documentation

- **The two times of a webhook**, `X-Timestamp` and `date_time`: what each one says, and that they do not change when the event is tried again. See [docs/webhook-delivery.md](docs/webhook-delivery.md#order).
- **What is verified in the voice calls**: with 3.0.0 and the real WhatsApp, an incoming call answered by an agent of LiveKit, an outgoing one, two calls at once on the same account, and a transfer to another WhatsApp asked for with `POST /voip/transfer`. See [docs/voice/README.md](docs/voice/README.md#transfers).
- **The blocks to install stop at the first order that fails.** If the download failed, the next ones ran all the same: they could write in the `.env` of another program, and delete its `.env.bak`. Those of the voice connectors now also work pasted in zsh, and do not replace your `docker-compose.override.yaml`.

# 3.0.0

The first version with the name YapYeti, based on Evolution API 2.4.0. What was written for 2.4.0 works, except what the [upgrade notes](#upgrade-notes) say: routes, headers, variables, tables, cache prefixes, queues, events and metrics keep their names. If you come from Evolution API, follow [Move from Evolution API](docs/from-evolution-api.md). The notes of the versions before this one are those of Evolution API, in Portuguese.

### Changed

- **The name.** `GET /`, `/docs`, the log, `/metrics` and the examples of Prometheus and Grafana say YapYeti, and so do the bot contact that a new Chatwoot inbox gets and the webhook that is registered in EvoHub. `GET /`, the top of `/docs` and the output at start say that the system uses Evolution API, as the [license](LICENSE) asks.
- **The version is 3.0.0**, so that it is not taken for one of Evolution API. `GET /` gives the one it is compatible with in `compatibleWith`.
- **There is no license to activate.** The `503 LICENSE_REQUIRED` of 2.4.0, `/license/*`, `/health` and `/server/ok` do not exist here.
- **The web panel is optional.** Without the folder `manager/dist` there is no `/manager` nor `/assets`, `GET /` does not announce it, and the image builds. With it, nothing changes.
- **`documentation` in `GET /`** is the `/docs` of the server itself. With `SERVER_DISABLE_DOCS=true` it is not there.
- **The voice connectors have a Docker network of their own**, `yapyeti-connectors`, with the API and without Redis or the database.
- **The LiveKit bridge says why a call failed** in its log, without addresses or keys.
- **`GET /instance/connect` and `POST /instance/restart` answer a failure with its status**, `400`, `424` or `500`, and the same body as the other routes. They answered `200` with `error: true`. What they answer when all goes well does not change.
- **`GET /instance/connect` and `POST /instance/restart` say when the code has not arrived yet**, in the new field `waitingForCode`, still with `200`: ask for it with `connect` after a few seconds. If the connection with WhatsApp closed and will not be tried again, they answer `424` and what to do: the server or its proxy does not reach WhatsApp, WhatsApp refused, another session uses the account, or the phone is no longer linked. Both answers were a `200` without a code.
- **`GET /instance/connect` and `POST /instance/restart` give the state when no code is expected**, in `instance`, with the other fields as they were: the account is already linked, or it is not of WhatsApp Web.
- **`GET /webhook/meta` and `GET /webhook/evohub` answer `403` to a wrong token**, with the same text as before, and the log says which variable has the good one. They answered `200`. With the right token nothing changes.
- **`POST /group/acceptInviteCode`** joins a group with an invite link, with `inviteCode` in the body. The `GET` still works in the same way, and `/docs` marks it as old. If the group asks for approval, both say it with `waitingForApproval: true`: they answered as if the account had joined.
- **Dependencies with a known security notice are updated or removed.** Of the ones that `npm audit` gives for what the API installs, two moderate ones remain, in a part of the client of S3 that the API does not use. The previews of links are the same as before. The requests to Chatwoot are too, except for their `User-Agent`, which is now `axios/0.36.0` and was `axios/0.27.2`: check it if your firewall filters by it.

### Added

- **Documentation of the API in `/docs` and `/openapi.json`**: every route, with examples, and the option to try them with your key. It is on when you update, without keys or data of the server, and `SERVER_DISABLE_DOCS=true` turns it off. With a list in `CORS_ORIGIN`, the address of `SERVER_URL` is accepted too, to try the routes. See [docs/api.md](docs/api.md).
- **Send limits for each instance**, a stop when WhatsApp warns of too many messages, and an optional human pace. See [docs/send-limits.md](docs/send-limits.md).
- **Voice calls with your own provider**: connectors for each instance, limits of who can be called, transfers and recordings. See [docs/voice/README.md](docs/voice/README.md).
- **Call history that survives a restart.** `POST /voip/history/:instanceName` gives the calls by pages: when, with whom, how long, how it ended, to whom it was transferred and if there is a recording. `/voip/recording` also takes the `id` of the history. They are personal data: they stay in the database until the instance is deleted, or for the days of `VOIP_HISTORY_RETENTION_DAYS` (`0` by default, no limit). See [docs/voice/README.md](docs/voice/README.md#call-history).
- **Dead connections to the database.** A connection whose other side disappeared without closing it is noticed and left (TCP keepalive, in PostgreSQL and MySQL), instead of waiting for ever. Slow queries are not cut. In MySQL, `keepAliveDelay` in the address changes the 10 seconds.
- **Recordings and declined calls.** The file of a new recording is always called `<callId>.<milliseconds>.wav`; the earlier ones keep their name and the API gives both. With `rejectCall`, the declined call ends as `rejected` and sends `voip.ended`; before, it stayed as `ringing`.
- **A call that nobody answers because of the list**: with `autoAnswerMode: "list"`, the log says that the number is not in `autoAnswerNumbers`, with its last four digits. Who is answered does not change.
- **LiveKit bridge and example connector**: if YapYeti disappears without closing the connection, the call also ends on the side of the connector, and with it the room and the agent, in 30 seconds at most. Those of Asterisk and Vapi already did it. `PING_INTERVAL_MS` changes the 15 seconds between checks.
- **`PUSHER_PRIVATE_CHANNELS`** (`false` by default): sends the events through private channels, which only whoever has their signature hears. See [docs/pusher.md](docs/pusher.md).
- **`CHATBOT_MAX_REPLIES_PER_HOUR`** (`100` by default, `0` turns it off): answers of a bot to the same conversation in one hour. Past them the bot stays silent there, and the log says it once.
- **`CHATBOT_SEND_INSTANCE_TOKEN`** (`true` by default, as before): gives the key of the instance (`apiKey`) to the server of the bot. Whoever gets it, or sees the history of runs, can read and send messages with that instance. Use `false` if your bot does not call this API back.
- **`stopReply`** in `changeStatus` of the seven bots (optional, `true` or `false`): with `true`, pausing or closing also cuts the answers that the bot was preparing, and drops the messages that it was gathering or transcribing.
- **`MEDIA_MAX_MB`** (`200` by default): the largest file sent in a form or downloaded from an address.
- **`WEBHOOK_PENDING_MAX_EVENTS`** (`5000` by default) and **`WEBHOOK_PENDING_MAX_MB`** (`128` by default): events that wait to be delivered, in each webhook of an instance. Past them the oldest ones are dropped, and the log says how many.
- **A webhook secret for each instance in the Evolution channel.** `POST /webhook/evolution/secret/:instanceName` makes the secret and shows it only once: the sender gives it in `x-webhook-secret`, and it is only good for that instance. Calling it again replaces it, and `DELETE` on the same route goes back to the common one. If several instances have the same number and one of them has a secret, the others need their own too.

### Fixed

**Connection and sessions**

- **The log no longer has the whole phone of `GET /instance/connect?number=`**, nor the one of each account that connects, nor the user and the password of a proxy that comes from a list. It has the last four digits, and the server with its port.
- **What an HTTP proxy answers is no longer taken for an answer of WhatsApp.** With a `401`, a `403` or a `429` of the proxy the account stopped, and with the `401` its stored session was deleted. Now it is a connection that failed: a linked account tries again.
- **With a list of proxies that cannot be used, the account is not connected without a proxy.** WhatsApp saw the address of the server, and nothing said it. Now `connect` answers `424` and why, and a linked account tries again. A proxy of proxyscrape that is not a list, as `rp.proxyscrape.com`, is used as any other: it was taken for a list, and was not used.
- **The connection comes back by itself.** A linked number whose first connection fails tries again, as after any other cut. When the server starts, the instances that were waiting to reconnect are connected too, and if the database does not answer then, or something fails before the connection opens, it is tried again. An instance that is disconnected or deleted stops trying at once.
- **QR code**: when it reconnects, the one of the earlier connection is no longer given, and one that is finished during a logout, after the connection closed, or after a newer one, is not announced. When the QR codes run out, the instance is saved as `close`.
- **Encryption keys of the session.** When Redis or the database does not save a key, the error reaches Baileys, which tries again, and the log. Before, it looked saved, and the messages stopped being decrypted later. The ones that are replaced are only deleted when the new ones are saved. The keys are still in the same place and with the same format.
- **File server of sessions** (`PROVIDER_ENABLED`): an instance that logged out is still there after a restart, to be linked again, and the ones of the other channels are loaded too. If it does not delete the session, the logout answers with an error instead of `SUCCESS`: repeat it. If at start it does not say in 30 seconds which sessions it has, the instances of the database are connected.
- **A file server that fails or does not answer when a session is opened**: the linked number that was waiting to reconnect tries again. Before, it was taken for a number without a phone and stayed off until somebody connected it. Opening the session, reading its credentials and saving have 30 seconds each: what does not finish no longer holds the next instances, nor what is saved later.
- **A connected instance whose session is no longer in the file server** (another `PROVIDER_PREFIX`, or a lost folder): at start the log says which ones, and the list shows them as `close`. Before, they appeared as `open`. If the session comes back, they connect at the next start.
- **A logout that does not delete the saved session.** If Redis does not delete it, or does not answer in 5 seconds, the logout answers with an error instead of `SUCCESS`, as it already did with the file server: repeat it. An instance disconnected like this, also from Chatwoot, no longer comes back by itself after a restart: it only connects when somebody asks. The logout also deletes the keys of the folder of the instance.
- **A logout while the server starts.** If the instance is not loaded yet, also with the sessions only in Redis, it answers with an error instead of `SUCCESS`, because it would connect right after: repeat it. Deleting it at that moment also answers with an error, because the phone would go on showing the linked device.
- **Sessions only in Redis** (`CACHE_REDIS_SAVE_INSTANCES=true` with `DATABASE_SAVE_DATA_INSTANCE=false`): at start the instances are loaded and connect. Before, none was. The cache of Chatwoot in Redis is also cleared when the instance asks, and only its own.
- **A database that does not answer at start.** The server tries again until it reads the instances. Before, all of them stayed disconnected until another restart.
- **Reconnecting with credentials still to be saved.** If the database fails right after the QR code is read, the next connection waits for them to be saved, or uses the ones it has, also when they could not be saved, and saves them again; when the server stops, it is tried one last time. A phone that is linked while a new connection is being prepared stays linked. With the file server not answering, it does not connect until it is back, because the keys are there. Before, it read the old ones and asked for another QR code. Those of a session that is already over are not saved afterwards.
- **Logout made on the phone**: the saved session is deleted at once, without waiting for the webhooks, and if the database or Redis fails it is tried again.
- **A temporary block by WhatsApp (402)**: the session saved in Redis or in the database is kept, as it already was with the file server, and the number connects again without a QR code when the block ends, on a restart or when asked. A 406, an account that is banned or unlinked, still deletes it, and now also the one of the file server.
- **`CACHE_REDIS_ENABLED=true` without `CACHE_REDIS_URI`, with the local cache on**: the keys of the sessions stay in the folder of the instances, and the log says so. Before, they were only in memory and were lost on a restart. With `DATABASE_SAVE_DATA_INSTANCE=false` they are still only in memory, and the log says that a restart loses them.
- **Two servers with the same database** (a different `DATABASE_CONNECTION_CLIENT_NAME`): each one answers 404 to the instances of the other. Before, it could delete them. The name is still unique between the two. With the file server (`PROVIDER_ENABLED=true`), the instances whose session is there become those of the server that loads them, and the log says which ones and what name they had: before, they could be connected and answer 404.
- **Stopping the server.** First it stops taking messages and then it waits for the pending notices: the ones that had already come are saved first, and so are the credentials that changed, without waiting behind the messages. A send without an answer waits up to 4 seconds, so that there is time for the rest.
- **Address of the proxy**: the port and the protocol are checked, the user and the password can have any character, and the spaces and line breaks pasted with the data are removed. The test of the proxy, when an instance is created or when it is saved, waits up to 30 seconds for each of its two queries, or more in the one of the proxy if `PROXY_CONNECT_TIMEOUT_MS` is larger: before, it waited without limit. When an instance is created, the proxy is tested before it is saved: the instance only appears when the proxy answers, and one that fails does not delete one that is already linked.
- **Proxy of an instance**: the address is checked also when connecting, with the same rule as when it is saved. The proxy of the server (`PROXY_HOST`) goes on as before, and whoever uses a proxy of their own network needs `OUTBOUND_ALLOW_PRIVATE_NETWORK=true`.
- **An account always uses the proxy that it has at that moment.** With the proxy of the instance removed and `PROXY_HOST` set, changing the picture or the privacy connected again without any proxy. And while the settings were read, or if the database did not answer, what the account downloaded left without its proxy.
- **An account with a proxy asks for the version of WhatsApp Web through it.** It was asked for from the address of the server each time that the version was not known. A proxy that does not answer does not leave the other accounts without the version.
- **An account with a proxy downloads through it the files that it receives**, also for the base64 of the webhook, S3, `getBase64FromMediaMessage` and the bots, and also when the account is not connected. They came directly from the media servers of WhatsApp, which saw the address of the server. The limits of size and time are the same, and the proxy has 15 seconds to start to give each file: a silent one does not hold the messages that come behind.
- **Editing the text of a photo or a video reads the file through the proxy** of the account, also in a channel, and with the limits of size and time of any other file. It was read directly.
- **Editing the text of a photo or a video sends again the file that was sent.** It sent the encrypted copy that the media servers of WhatsApp keep. If the file cannot be downloaded, the edit answers `400` with the reason and nothing is sent.
- **The picture of an ad for Chatwoot is asked for through the proxy** of the account. Whoever writes chooses its address, and saw the one of the server.
- **The error of a file that could not be downloaded** has the server and the status, in the log and in the answer. It had the whole address of the file.
- **`POST /call/offer` no longer writes whole phones in the log.** Two lines were left from a test, and another one has now the last four digits.
- **An account that cannot start to connect is no longer shown as open.** With its list of proxies or the database down at start, `fetchInstances` said `open` until it was back. Now it says `close`, and `connection.update` is sent once, also when the account was connected and lost its connection. It is still tried again.

**Instances**

- **Deleting an instance** no longer waits for the `remove.instance` webhook, which is sent just the same: it stops at once and nobody links it meanwhile. Neither asking twice, nor a creation that fails late, nor the time of `DEL_INSTANCE` delete a new one with the same name. It also deletes its files in S3, its session in Redis and the one of the file server, and only its own. If S3, Redis or the file server do not delete something, the log says what was left.
- **Deleting an instance with a database that does not answer** gives an error instead of `SUCCESS`, because it would still be there: repeat it. One that is deleted while the server starts is no longer loaded again.
- **Creating an instance with a name that is not text**, or without a name, always answers `400`. Before, it could answer `403` or `500`.
- **A new instance that does not connect in time** (`DEL_INSTANCE`): it is deleted also when its logout fails. One that already has a linked phone is not deleted by time, not even while it reconnects. A time of more than 24 days counts as 24 days: before, it deleted the instance at once.
- **Event channels when an instance is created.** `enabled: false` in `webhook`, `websocket`, `rabbitmq`, `nats`, `sqs`, `kafka` or `pusher` leaves the channel off; before, it turned it on. The loose fields (`webhookUrl`, `webhookEvents`, `rabbitmqEnabled`…) and `Integration`, which were accepted and ignored, now count. If they come together with `webhook`, `rabbitmq`, `nats`, `sqs` or `integration`, these are the ones that count.
- **`instance/setPresence`** only accepts `available` and `unavailable`. The other values always answered `400`, with an internal error; now the reason is clear. For "typing…" use `chat/sendPresence`.

**Messages and files**

- **`POST /chat/sendPresence` to a number that is not in WhatsApp** answers which one, as the messages do, and no longer writes it in the log. It answered `[object Object]`.
- **Messages with the same id** from different people are saved apart: edits, receipts and deletions go to the right message, also in Chatwoot.
- **Encrypted edits**, such as those of recent apps, arrive with their text and update the saved message. Also those of polls and events, and the ones that come together with the original message.
- **Editing the text of a photo or of a video** only uses the saved file when it is in the media servers of WhatsApp, as in every normal message. If it is not, the edit answers `400`.
- **Files that arrive**: the download has a limit of size (`MEDIA_MAX_MB`, in megabytes, `200` by default) and of time (30 seconds without data, and 5 minutes in all plus 5 seconds for each MB received). The limit of size also counts for the copy (S3 and base64) of what the API sends. If a file is refused, Chatwoot gets the text of the message and a notice.
- **Metadata of groups** is kept apart for each instance, there is only one connection to Wavoip and one task of Chatwoot for each instance, and the history only looks for the ids that arrive.
- **Own messages to a LID** show the number of whoever gets them.
- **Sends**: stickers sent as a file, the length of round videos sent by address, and `group/create` answers with the group that was created, even if the description or making administrators fails (`warnings` says what was missing).
- **Memory of numbers checked on WhatsApp** (`DATABASE_SAVE_IS_ON_WHATSAPP`): each instance has its own, it is renewed while the contact goes on appearing, the expired ones are deleted, and the numbers of all countries are used again.
- **`notConvertSticker`** sent as the text `false` in a form counts as `false`.
- **Limits of what arrives and what is downloaded.** The body of a request of more than 5 MB is only read with a valid key, a form takes up to 2,000 fields and 8 MB of text, and the answers of the bots, the webhooks and the addresses of files have a maximum size and time. The regular expression of a trigger that takes too long in two attempts in a row does not match, and the log says so: a short stop of the server does not silence the bot. A trigger has 10,000 characters at most.
- **External audio converter** (`API_AUDIO_CONVERTER`): its answer has the same time and the same largest size as the conversion made here (`AUDIO_CONVERSION_TIMEOUT_SECONDS`, 300 seconds, and `AUDIO_CONVERSION_MAX_MB`, 200 MB). If it goes past them, the send answers with an error that says which of the two it was.
- **Name and type of the files** in `sendMedia`, in the three channels. A document by address without `fileName` takes the whole name of the address and its type; before, the name was cut and the type was `false`. A document or an audio sent in a form uses the name of the file itself; before, it had to be repeated in `fileName`. `mimetype` counts when the extension of the name does not say the type, in an audio recorded as `.webm` or `.mp4` and in an address that ends in `.php`.
- **Files in base64 with the prefix `data:…;base64,`**, as browsers give them, are accepted in every route that takes a file. Before, they were refused with `400`.
- **`sendStatus`** accepts a file sent in a form, with `allContacts` or `statusJidList` (repeated, or separated by commas), and an image or a video in base64. Before, a form answered `400` or `500`. A number with only digits in `statusJidList` gets the status; before, the answer was `201` and nobody got it. A list with more people than allowed is refused at once.
- **`/s3/getMedia` and `/s3/getMediaUrl`**: `messageId` accepts the id of the message, which is text, and `expiry` counts as a number or as text, from 1 to 604800 seconds (7 days). Before, the first one was refused, and with the second the answer was always `400`.
- **`sendButtons` without `title`** sent `*undefined*` as text. Now only the `description` goes; and without `buttons` the answer in the official API is a `400`, where it was a `500`.
- **`sendCarousel`**: the `title` of each card did not appear, nor the outer `body` when there was only one card without an image. Now they do.
- **`archiveChat`**: when unarchiving, the answer said `archived: true`; now it says `archived: false`. Whoever confirmed the operation with that field has to look only at the code of the answer.
- **`markChatUnread`** accepts only `chat`, without `lastMessage`. In this route and in `archiveChat`, a chat without saved messages answers `404`, and without `chat` nor `lastMessage`, `400`; before, `500`.
- **`fetchProfile` without `number`** now brings the name, the picture and the status text of the own account; before, only the business data.
- **`group/create`** sets the picture of `profilePicture`, which it ignored. If the picture fails, the group exists all the same and the answer says so in `warnings`.
- **Mentions**: `mentionsEveryOne` and `mentioned` also work in audio, sticker, poll, list, buttons, carousel and product, and `everyOne` is again another name of `mentionsEveryOne`. Whoever already sent these fields without effect now mentions the people of the group. In a poll, the answer and the event bring this data in `message.pollCreationMessageV3.contextInfo`; before, it came in `contextInfo.contextInfo`, a wrong place that WhatsApp never got.
- **Routes that only exist in WhatsApp Web** (`sendPtv`, `sendCarousel`, `getCatalog`, `/baileys/*`…): in an instance of another kind they answer `400` with the reason; before, `500` with an internal error.
- **`getCatalog`** says `hasMore: true` when the catalog has more products than the ones it read.

**Bots**

- **Conversations of the bots.** In the seven bots, a paused conversation gets no answer until the owner resumes it, and the pause also counts for what the bot was thinking. Only a message that is already in the send queue of WhatsApp still goes. When it is the API that asks to pause or close (`changeStatus`), the answers that were already being prepared are still sent (there can be two, if there were two messages), and none after that, unless the owner writes from the phone: this way the flow itself can say goodbye when it hands the conversation to a person. A closed conversation needs a new trigger, `expire` works in all of them, a bot that is off stops answering, and only one integration attends each conversation: in a new one, an `all` or `none` bot gives way to the keyword of another integration.
- **Answering by hand while the bot listens to the first audio** of a contact: the bot with `stopBotFromMe` no longer answers. Before, it did, because there was no conversation to pause yet.
- **Messages that are not for the bots.** Statuses, broadcast lists, channels and reactions are left out, and each bot respects the contacts of its `ignoreJids`. A bot that is turned off while it gathered messages no longer answers them.
- **`ignoreJids` of the bots** also counts for whoever writes from a LID: by their number, by the LID or with `@s.whatsapp.net`, which is every contact. A LID in the list also counts for whoever writes from their number, if WhatsApp has already said that they are the same person. Before, the bot answered.
- **Images and audios** are recognised by the message, not by its text. The photos, the audios and the texts sent one after another reach the bot together, in their order, when it gathers messages (up to 10 transcribed audios for each answer). If an audio cannot be transcribed, OpenAI tells the contact and answers the rest.
- **Expired conversation (`expire`).** The next message is for the bot that has the trigger for it, also of another integration. If none has it, the same bot starts again. A paused conversation still does not expire.
- **`all` trigger.** Within one integration, the `all` or `none` bot only answers what no other trigger recognises. Before, it kept every message. A bot that ignores the contact leaves the message for the next one, and the one that starts a conversation also keeps the messages that come while it waits or starts.
- **Fallback of Dify and N8n**, `/typebot/start` without a session or without settings, errors of OpenAI that reached the contact, and transcriptions in the log.
- **Lists and buttons of Typebot**: they are read faster, with the same result as before.
- **Fallback bot**: `settings` of the seven bots also accepts the name that its validator knows (`difyIdFallback`, `openaiIdFallback`, `botIdFallback`…), which was ignored. `fallbackId` still counts, wins if both come, and only it, empty, removes the bot. A `fallbackId` that the instance does not have answers `400` with the reason; with the old name, the fallback bot stays as it was and the rest is saved.
- **Credentials of OpenAI**: the name and the key are unique for each instance, not in the whole server, in PostgreSQL and in MySQL. Repeating one of them in the same instance answers `400` with the reason. `DELETE /openai/creds` answers `400` if the key is the one of the settings and `404` if it does not exist. Before, `500` in both cases.
- **N8n**: the password can come as `basicAuthPassword`, the name that the validator knows, besides `basicAuthPass`. Before, the bot was saved without a password.
- **Errors of the bots that say why.** Creating or changing a bot with an incomplete or repeated trigger answers `400`, and an id that the instance does not have answers `404`. Before, it was `500`, without saying what was missing. A refused bot no longer leaves the default settings saved. If your program looked for the `500`, look for `400` and `404`.
- **`ignoreJid`** of the bots works before the settings are saved. Before, it answered `500`. In OpenAI, which needs a key in the settings, it answers `400` with the reason.
- **`fetchSessions` of the seven bots** accepts `?remoteJid=` to ask only for the conversations of one chat; before, it ignored it. In their settings, `unknownMessage` is no longer required: only Typebot sends it.
- **`typebot/start`** answers `400`, with the reason, when Typebot does not start the flow; before, `200` as if all had gone well. The bot that is created only for that start is not saved.

**Chatwoot**

- **`init` with a phone in Chatwoot** connects an instance that is not of WhatsApp Web. It took the phone for a message, and the instance stayed closed.
- The number of a LID contact stays inside its instance and never comes from the Chatwoot of another one, the import does not repeat messages nor change the name written by an agent, the direct write checks the account, the read receipt goes to the chat that was answered, and the thumbnail of ads has a limit.
- **Import into Chatwoot.** New contacts are no longer lost when the inbox has a group or another contact without a phone. A LID never becomes a phone: the number that WhatsApp gives is used or, without it, the contact that Chatwoot already has with that LID. The messages of a number do not go into the conversation of another person in whose contact an agent wrote that phone, neither in the import nor live. A contact whose phone was changed or deleted by an agent goes on in its conversation, without empty conversations every half hour. When the number arrives of somebody who was only known by the LID, or of a contact made by hand only with the phone, the contact is the same one. The last notice also says how many messages were left out and why.
- **After the import into Chatwoot**, the contacts of the recent conversations get their picture, which never happened, and the label of the inbox counts each contact only once, also when it is imported again. What earlier imports counted twice, and the labels that they repeated, are not corrected by themselves.
- **Ads in Chatwoot**: the text of whoever comes from an ad of WhatsApp goes in with the title, the link and the thumbnail of the ad, and with its attribution in the message. Before, only the text arrived. If Chatwoot refuses the thumbnail, the message goes in without it. The preview of a link is still only a link.
- **Thumbnail of an ad in Chatwoot**: only the first page of a file with several is used. The others stay the same.
- **Webhook of Chatwoot** of an instance without Chatwoot answers `401`, like one that arrives with the wrong secret. A Chatwoot connected before there was a secret goes on working the same.
- **`ignoreJids` of Chatwoot** counts the same for the live messages, the recovery of lost messages, the history and the contacts, also for whoever writes from a LID and after the API restarts. Somebody who is left out one by one does not get a contact when they write in a group; the message of the group does go in.
- **Disconnecting from Chatwoot** sends the same notices as any disconnection, only once, and an import of lost messages that never ends no longer stops the next ones nor repeats messages in them.

**Events**

- **With `WEBHOOK_EVENTS_ERRORS=true`, the log no longer has a copy of each notice of the errors webhook**, whose message can name a phone. It has the status and the kind of the error. The webhook still gets the message. Other lines of the log do not change.
- **Webhooks in the order of each chat**, also when a send is repeated. If the server does not answer, one more event of the chat goes every 10 seconds. The ones that come while the database is down go when it is back. When it stops, the API gives the pending ones up to 7 seconds and the log says how many were lost. See [docs/webhook-delivery.md](docs/webhook-delivery.md).
- **`webhook/set`** with an address of an internal network, which the server will not call, still saves it and now says so in `warnings`.
- **`enabled: true` without `events`** turns on all the events also in `webhook/set` and `pusher/set`, which answered `500`.
- **`base64` of the webhook** counts from the moment it is saved, without reconnecting, and also in the official channels (Meta and EvoHub), which ignored it. If you have it on in one of them, the events with a file now carry it in `message.base64` and are larger: turn it off if you do not use it. Pusher, over 10 KB, and SQS without S3 drop the events that are too large.
- **Webhook with `jwt_key`**: each attempt has a new token; before, the last ones arrived with an expired one and the event was lost.
- **A webhook that redirects** with `301`, `302` or `303`: the final address gets an empty `GET` and the event can be lost. The delivery is the same, and now the log of the server says so: use the final address. `307` and `308` carry the whole event.
- **NATS** always connects again, also when it does not answer when the API starts. Before, it gave up after some 20 seconds and the events were lost until a restart. If it goes down after having connected, up to 16 MB of events are kept, and the log says how many were lost: first those of the instance that takes the most. The ones from before the first connection are not kept, and those that wait are lost if the API stops.
- **RabbitMQ and Kafka** always connect again. Before, they gave up after 10 attempts (some 20 minutes), and a connection that never finished opening stopped all the next ones. Now they try every 160 seconds at most, and close the connection that they no longer use. The events of the gap are not kept.
- **Pusher**: the notice that the QR codes ran out is sent too, and the image of the QR code is no longer lost in the other destinations.
- **SQS**: `SEND_MESSAGE_UPDATE`, `GROUP_PARTICIPANTS_UPDATE`, `MESSAGING_HISTORY_SET` and `TYPEBOT_CHANGE_STATUS` reach the queue that the API creates for them, such as `support_group_participants_update.fifo`. Before, they went to another name and were lost. If you made by hand a queue with the old name (`support_group-participants_update.fifo`), read the new one.
- **WebSocket**: the address of an instance accepts connections from the start of the server. Before, it refused with `Invalid namespace` until the first event, and the client did not try again.
- **WebSocket**: without a valid key the answer is always `Invalid apiKey`. `Invalid namespace` is only for the global key.

**Official channels (Meta and EvoHub) and the Evolution channel**

- **`GET /instance/connect` opens again an instance of the official API that was logged out.** It answered `200` and left it closed, and with `number` it failed.
- The messages that arrive are saved with S3 or without it: photos, audios, videos, documents, stickers, several contacts in one send and answers to forms. A video that S3 does not keep (`S3_SAVE_VIDEO=false`) arrives without the file, and the new contacts are saved.
- **Answer to the webhooks of `/webhook/meta`, `/webhook/evohub` and `/webhook/evolution`.** The `200` goes when the message is in the database. If the database does not answer, or if the instance is not loaded yet in this process, the answer is `503`, so that the sender tries again. A message or a status that arrives repeated is not saved nor announced again.
- **File and transcription in the official channels**: the saved message has the address of the file in S3 (`mediaUrl`) and the transcription of the audio (`speechToText`), like those of WhatsApp Web. Before, they went only in the webhook.
- **Evolution channel and Chatwoot.** If the settings of Chatwoot could not be read at start, they are read with the next message. Before, the instance had no Chatwoot until a restart.
- **`/webhook/evolution` of an instance of another server** (a different `DATABASE_CONNECTION_CLIENT_NAME`) no longer asks for the message to be sent again: it would never end. If both have the same number and the common secret, the message is for the instance of this server.
- **Addresses of the clients.** The `webhookUrl` of a message or of a template has 10 seconds to answer, and the failure of one does not affect the others. If the address of a template fails, Meta sends the notice again, unless it came together with messages. A file sent by address in the official channels has a limit of 100 MB and 2 minutes.
- **A message that Meta refuses** (channels Meta and EvoHub): the answer is `400` with the reason and the code of Meta. Before, it was `201`, with the error in the place of the message and without `key`. If your program looked for the error in a `201`, look for it in the `400`. In Chatwoot, the agent sees the reason in the conversation and the other files go on. A bot goes on with the next messages, as before; of a refused file, the contact gets the address as text, as in WhatsApp Web.
- **`template/find`** brings the templates of all the pages of Meta, not only those of the first one. If Meta refuses the request, it answers `400` with its error; before, `200` with nothing.
- **Buttons and lists in the official API**: `sendButtons` also sends `description` and `footer`, which were lost; `sendList` accepts rows without `description`. When the person answers, the `id` of the button or the row arrives in `message.interactiveReply`.
- **Files in the Evolution channel.** The event `send.message` has `fileName`, `mimetype` and `caption`, which were lost, and the file: in `mediaUrl` if the server has S3, or in `message.base64` if the webhook of the instance has `base64`. Before, a file in base64 went in neither. `sendWhatsAppAudio` also accepts an address or base64; before, only a form.

**Server and database**

- **`docker compose up --build` builds the image for the `DATABASE_PROVIDER` of `.env`.** It was always for PostgreSQL, and with MySQL the API did not start. Without one in `.env`, it is PostgreSQL.
- **`PING_INTERVAL_MS` of the voice connectors** has to be a number from 100 to 600000, or they do not start and say it. With `15s` or `0`, every call ended at once. The ones of Asterisk and Vapi also read it from `.env` with docker compose. Empty, it is 15000.
- **MySQL**: the list of chats, the search of a message and the count of the unread ones use indexes. With 6,000 messages the list took over 20 seconds; now it takes hundredths, and a chat with two messages in the same second appears only once. Bots of Typebot can be created again: they failed for two missing columns.
- **Looking for a saved message in MySQL**, as every webhook of the official channels, an edit, a vote or `findMessages` by its `key.id` does, uses the index that already exists. Before, it read all the messages of the instance.
- **`psql_bouncer`** compiles again.
- **A container with a read-only file system**: the start no longer writes in `prisma/`.
- **`CORS_ORIGIN` with a list**: the server always accepts its own address, the one of `SERVER_URL`, also behind a proxy. A refused origin gets `403`; before, `500`.
- **`METRICS_PASSWORD` with a colon** lets in who writes it. `/metrics` answered 401 to any password with one.
- **`SERVER_TYPE`** empty or in capitals no longer stops the start in Docker, `DEL_INSTANCE=1` is one minute, and a `LANGUAGE` of the system, such as `en_US:en`, no longer breaks the transcription of audios.

### Removed

- **The images of `public/`**, which every server published: logos and payment codes of other projects.
- **The three n8n flows for Chatwoot** of `Extras/chatwoot/`. The ones you have already imported go on in your n8n.

### Upgrade notes

Coming from Evolution API, follow [the guide](docs/from-evolution-api.md): it has the copy, the steps and the way back. Coming from an earlier version of this code, see [Update](docs/operations.md#update). In both cases, stop the earlier version before starting this one: two servers with the same session make WhatsApp close it.

**What to set before starting**

- **Webhooks, Chatwoot and bots on your own network.** An address of an internal network, such as `http://n8n:5678` or another container, is now refused also in the webhooks of the instances, in Chatwoot and in the bots, and **the event is lost**. If you use them, write `OUTBOUND_ALLOW_PRIVATE_NETWORK=true` before you start. The global webhook and the errors webhook are not refused.
- **A key of your own.** The API does not start without `AUTHENTICATION_API_KEY`, nor with one that was published in an example, such as the one that starts with `429683C4`. It checks it after the database is migrated: write your own first, for example the output of `openssl rand -hex 32`, and give it to your programs.
- **The volume of the instances changes owner, with Docker.** The API no longer runs as root, and it cannot write in a volume that an earlier image made: creating an instance fails and, without Redis, so does saving the keys of the sessions. Before starting it, also in the same folder as always, run `docker compose build` and `docker compose run --rm --no-deps --user root --cap-add CHOWN --entrypoint chown api -R node:node /evolution/instances`.
- **WebSocket**: every client needs an `apikey`, also from the same computer. `WEBSOCKET_ALLOWED_HOSTS` no longer lets anybody in without one: add the key to your clients.
- **`METRICS_ALLOWED_IPS` now counts.** Before, it refused nobody. Without it only `127.0.0.1` reads `/metrics`, and any other address gets `403`: write the one of your Prometheus. With Docker it never arrives from `127.0.0.1`.
- **`PROXY_HOST` with the address of a list of proxies** (`https://` and proxyscrape). If the list does not answer, is empty or its line is not `host:port`, the accounts do not connect, and creating an instance with `qrcode: true` answers `400`. Before, they connected with the address of the server. To connect without a proxy, delete `PROXY_HOST`.
- **Accounts with a proxy: the files that arrive also go through it.** Check that your proxy lets `mmg.whatsapp.net` and the other hosts of `*.whatsapp.net` through, and that its data allowance is enough: photos, videos and documents now count. If it does not let them through, the account stays connected, the file fails as any other that cannot be downloaded, and the log says `through the proxy`. Voice calls do not go through a proxy: their sound goes by UDP straight from the server to WhatsApp, which sees its address. A video, an audio, a document or a status that you send by its URL is still read directly from that URL.
- **`docker-compose.yaml` has no `frontend`, the panel of port 3000, nor the network `dokploy-network`**, which the one of 2.3.7 had. Remove the container that is left with `docker compose up -d --remove-orphans`. If Dokploy or a proxy reached the API through that network, add it in your override before starting, as in [step 3 of the guide](docs/from-evolution-api.md#3-download-yapyeti-with-your-settings), or your domain stops answering.
- **New S3 buckets are private**, and `S3_SKIP_POLICY` is not read. The API gives signed addresses: a program that makes its own without a signature gets `403` in a new bucket. **A bucket that you already had stays public** if the earlier version made it so: remove its read policy in your storage if nothing needs it.
- **`CONFIG_SESSION_PHONE_CLIENT` and `CONFIG_SESSION_PHONE_NAME` are not read.** In 2.3.7 they gave the name of the device that the phone shows when it is linked by QR code. 2.4.0 already ignored them. Remove them.
- **If the folder or the repository changes, the data does not come by itself.** Docker names the volumes after the folder, so in another one the API starts with an empty database. Before starting it: find the earlier project with `docker volume ls` (it is what comes before `_postgres_data`), stop the earlier installation from its folder with `docker compose down`, without `-v`, copy its `.env` and its override, if there is one, and write `COMPOSE_PROJECT_NAME=<earlier project>` in the new `.env`. In the same folder as always the name does not change, and this step is not needed; the one of the owner of the volume, above, is.
- **The web panel does not come in the public download** of github.com/yapyeti/yapyeti. If you use it, copy your `manager/dist` before building the image, or use the API: `GET /instance/connect/{instance}` gives the QR code.
- **Recordings made in Docker without `VOIP_RECORDINGS_DIR`** are in `/tmp/ozeon-voip` inside the container, and are lost with it. Copy them out before you update: `docker compose cp api:/tmp/ozeon-voip ./old-recordings`. Without Docker, they go to `yapyeti-voip` in the temporary folder of the system; if the earlier folder is there, it is still used.

**Database**

- **There are migrations.** The table `IsOnWhatsapp` is made again, empty. It is a temporary memory: each instance fills it up again with use, with one question to WhatsApp for each number. Stop the earlier version before applying the migration. To go back, restore the copy: coming from Evolution API, as in [Go back](docs/from-evolution-api.md#go-back); coming from an earlier version of this code, as in [Update](docs/operations.md#update).
- **Update at a quiet time and do not start sending in bulk right after.** The questions that fill up the table again do not go through the send limits. If WhatsApp warns of too many messages, the sends of the instance stop until you call `POST /settings/resumeSending/:instanceName`.
- **New indexes in PostgreSQL**, made with `CONCURRENTLY`: they do not stop writing, but can take long in large databases. Coming from 2.4.0 there are three; coming from 2.3.x, nine. If making one of them is interrupted, the API does not start until you solve it: [If the migration stops halfway](docs/operations.md#if-the-migration-stops-halfway) says how. Without Docker, use the same SQL, `npx prisma migrate resolve --rolled-back <migration> --schema ./prisma/postgresql-schema.prisma` and `npm run db:deploy`.
- **New indexes in MySQL.** There are two, in `Message`, and they can take long in large databases: update at a quiet time. They need MySQL 8.0.13 or later; in earlier ones they are not made, and everything works without them. If this update is interrupted and the API does not start, mark the migration that the error names as rolled back with `npx prisma migrate resolve --rolled-back <migration> --schema ./prisma/mysql-schema.prisma` and start again: `20261224100100_openai_creds_unique_per_instance` and `20261224100200_add_message_key_indexes` go on from where they stopped.
- **MySQL with Docker.** The image is made for one database. `docker-compose.yaml` takes it from `DATABASE_PROVIDER` in `.env`: with `mysql`, build it again with `docker compose up -d --build`. If you build it by hand, add `--build-arg DATABASE_PROVIDER=mysql`. An image made for PostgreSQL does not start with MySQL.
- **MariaDB is not supported.** The migrations are applied, but the list of chats and the search of a message give the content as text, not as an object. Use MySQL 8.
- **`initSql` in the address of MySQL.** If it has spaces, add `prepareCacheLength=0` to the address, or they arrive as `+`.
- **New table `VoipCall`**, for the call history. The migration only adds it: the earlier version works with it, without using it, and deleting an instance also deletes its calls.
- **The Redis of `docker-compose.dev.yaml` keeps its data** in a volume with a name: `docker compose down` no longer deletes the keys of the sessions. The new volume starts empty. If you have numbers linked with that file, take the data out before you update, with the API stopped: `docker compose -f docker-compose.dev.yaml exec redis redis-cli config set appendonly yes`, `docker compose -f docker-compose.dev.yaml stop redis` and `docker compose -f docker-compose.dev.yaml cp redis:/data ./redis-data`. After you update: `docker compose -f docker-compose.dev.yaml create redis`, `docker compose -f docker-compose.dev.yaml cp ./redis-data/. redis:/data` and `docker compose -f docker-compose.dev.yaml up -d`. Without this, they have to be linked again.
- **Going back to the earlier version with call transfers set.** The earlier version refuses the limits that it does not know, and the instance that has them saved is left without voice (`Voice settings unavailable`). Emptying the list with the API is not enough, because the field is still saved. Stop the API, remove the three fields from the database, in the schema of the API, and only then start the earlier version. The other limits do not change.
  - PostgreSQL: `UPDATE "VoipSetting" SET "limits" = "limits" - 'transferDestinations' - 'maxTransfersPerDay' - 'maxTransfersPerCaller' WHERE jsonb_typeof("limits") = 'object';`
  - MySQL: ``UPDATE `VoipSetting` SET `limits` = JSON_REMOVE(`limits`, '$.transferDestinations', '$.maxTransfersPerDay', '$.maxTransfersPerCaller') WHERE JSON_TYPE(`limits`) = 'OBJECT';``

**What your programs may notice**

- **New accounts have send limits**: 10 messages a minute, 200 a day and 3 a day to people who have not written before. Past them the answer is `429`. The instances that already existed have none. When WhatsApp warns of too many messages, the sends stop in all of them, and answer `400`. See [docs/send-limits.md](docs/send-limits.md).
- **Programs that look at the version.** One that expects it to start with 2 has to accept 3, or read `compatibleWith`. One that looked for "Evolution API" in `message` can read `notice`.
- **`date_time` of the events is now the real time, in UTC.** It was the local time of the server, but ended in `Z`, which means UTC. With the Docker image, which used `America/Sao_Paulo`, it goes 3 hours forward. If your program made up for that difference, stop doing it. With `TZ=UTC` nothing changes.
- **Time zone of the image.** It is UTC, and it was `America/Sao_Paulo`. It changes the times of the log; to keep them, write `TZ=America/Sao_Paulo` in `.env`. The dates of the events are in UTC with any zone.
- **`User-Agent` of the webhooks**: it is now `YapYeti-Webhook/3.0.0`, and it was `EvolutionAPI-Webhook/2.3.7`. Check it if your server or your firewall filters by it.
- **The errors webhook** (`WEBHOOK_EVENTS_ERRORS_WEBHOOK`) no longer gets `api_key`. If your receiver used it, keep the key there. If the receiver, or the place where it stores the notices, is not only yours, change `AUTHENTICATION_API_KEY`: the earlier notices had it.
- **Failures of `GET /instance/connect` and `POST /instance/restart`.** A program that read `error: true` in a `200` has to look at the status. The reason is in `response.message`, and it was in `message`. After a `424`, read it and do what it says: do not repeat `connect` in a loop, which opens a connection each time on an account that WhatsApp may have stopped. The errors webhook gets these failures too, as those of the other routes.
- **Checks of `/webhook/meta` and `/webhook/evohub`.** A monitor that calls them without the token and expects a `200` has to send `hub.verify_token`, or accept the `403`.
- **Errors in the log.** With `WEBHOOK_EVENTS_ERRORS=true`, a program that reads those notices in the log (`event: 'error'`) has to read what the errors webhook gets.
- **Quotes and mentions, coming from 2.3.x.** In 3.0.0 and 3.0.1, those of photos, audios, videos and documents are only in `data.message.<type>Message.contextInfo`; since 3.0.2 they are also in `data.contextInfo`, as in 2.3.7. In texts nothing changes. The messages of a chat with disappearing messages come without the `ephemeralMessage` around them. 2.4.0 already did it like this.
- **Mentions that now notify.** `mentionsEveryOne`, `everyOne` and `mentioned` count in every send. If your program sends them without meaning to in audios, polls or buttons, remove them: everybody in the group gets the notice.
- **Answers that change their code.** A message that Meta refuses answers `400`, not `201`. `/typebot/start` answers `400` if the flow does not start, and so does `template/find` if Meta refuses the request. In the bots, a wrong request answers `400` and an id that does not exist, `404`, instead of `500`.
- **`archiveChat` when unarchiving** answers `archived: false`. Before, it said `true` in both cases.
- **`base64` of the webhook in the channels Meta, EvoHub and Evolution.** If it is on, the events now carry the file and are larger; in Evolution, only those of what you send, and without S3. Pusher drops the ones over 10 KB, and SQS without S3, the ones over its limit. Turn it off if you do not use it.
- **Fields of `instance/create` that now count.** `Integration` and the loose fields (`webhookUrl`, `webhookEvents`, `rabbitmqEnabled`…) were ignored. If your program sends them, the instance can be created of another kind or with a webhook on: check them.
- **Pusher events.** They no longer have `apikey`. They have `event`, `instance`, `data`, `destination`, `date_time`, `sender` and `server_url`. If your system read `apikey` or another field, keep that data in your server.
- **`/webhook/evolution` requires `key.remoteJid`** as text in every message, and answers `400` without it. `key.id` names the message inside the conversation: a sender that always repeats the same one will have the next ones ignored, with a notice in the log.
- **`contacts.update` in the official channels.** The contact who writes is now saved: the first message announces `contacts.upsert`, and from the second one `contacts.update` goes. Whoever needs one notice for each message has to ask for `CONTACTS_UPDATE` too.
- **Answers to forms in the official channels** arrive in `message.interactiveResponseMessage.nativeFlowResponseMessage.paramsJson`. They are not given as text to the bots nor to Chatwoot.
- **Several contacts together in the official channels** arrive with `messageType: "contactsArrayMessage"`. A single contact is still `contactMessage`.

**Instances and connection**

- **Closed instances that now connect.** When the server starts, an instance with a linked phone connects even if it was saved as `close`, unless WhatsApp refused it, disconnected it or stopped it for too many messages, or it stopped at the limit of reconnections. For one not to connect, log it out: in a closed instance, that now also deletes the credentials.
- **Sessions only in Redis**: the linked numbers that today do not connect at start now do. For one not to connect, log it out.
- **Each instance needs its own key.** Creating one with the key of another answers `400` if one of the two is of Baileys or of the Evolution channel. Between official channels the instance is created and the log says so: in Meta the token is the one of Meta, which the numbers of the same app can share, and in EvoHub it is the one of the channel in the hub. **Whoever has that token controls all those numbers in this API**: do not give it to somebody who should only use one. See [docs/official-channels.md](docs/official-channels.md). Those that already share one go on working, and the log says which ones. To give one of them its own key it has to be deleted and created again: that deletes its data, and a number of Baileys has to be linked again.
- **The name of a new instance** cannot have `/` or `\`, nor be `.` or `..`. Those that already exist stay the same.
- **`DEL_INSTANCE=1`** did nothing. Now it deletes, in one minute, a new instance that does not connect, with its data, and the log says so at start. If you meant "yes", use `false`.

**Files, proxy and links**

- **Files by address of more than 200 MB** are refused, also documents. Raise `MEDIA_MAX_MB` if you send them.
- **Time to download a file from an address.** The server has 2 minutes to answer or to send something again. The total is what the largest file allowed takes at 2 Mbit/s: 13 minutes with 200 MB, and never less than 5. It grows with `MEDIA_MAX_MB`.
- **`PROXY_CONNECT_TIMEOUT_MS=0`** is now 30 seconds to open the tunnel of an HTTP proxy, as it already was with SOCKS. Before, it waited without limit. The answer of the proxy to the connection has 16 KB at most.
- **Link previews use the proxy of the instance**, if it has one. Before, they went out through the address of the server. The image has 15 MB at most.
- **`/webhook/evolution` without `EVOLUTION_WEBHOOK_SECRET`** accepts up to 25 MB in each request. With the right secret, the common one or the one of the instance, up to 136 MB, as before.
- **`EVOLUTION_WEBHOOK_SECRET` still counts** for the instances without a secret of their own, and the log says which ones. When you make the secret of an instance, the common one stops counting for it at once: have the sender ready for the change. There is a migration, which adds the column `webhookSecret` to `Instance`.

**Bots and Chatwoot**

- **The text of a conversation is never an order** for the instance.
- **Bots that now answer or stay silent.** A fallback set in Dify or N8n starts to answer. The `ignoreJids` list saved in each bot now counts: check it. A trigger with a regular expression that is not valid or has more than 500 characters is refused when it is saved.
- **A keyword bot can start to answer.** If it lived with an `all` bot of the same integration, it never answered. Check the ones that are on.
- **`changeStatus` with `opened` only resumes paused conversations.** The closed ones stay closed, unless there is a pause afterwards: pausing and resuming also opens again the conversations of the contact that were closed before the pause.
- **A pause does not expire.** In Typebot, `expire` no longer resumes a paused conversation, and in OpenAI it is no longer opened again: resume it with `changeStatus`. `expire` now counts in the seven bots.
- **`/typebot/start` with a bot that is off answers `400`.** Before, the flow started, and now nobody would answer the contact, because a bot that is off does not go on with conversations. Turn the bot on and, to use it only from the API, give it a keyword that nobody writes. It is so for `startSession: true`.
- **Contacts left out of Chatwoot.** With `@s.whatsapp.net` in `ignoreJids`, the chats that arrive with a LID are left out too. What was already imported is not deleted, and the contacts that were already repeated are not joined.
- **A contact of Chatwoot with the phone of another number.** If an agent changes the phone of a contact for another number, the messages of the new number open their own contact, even if it is the same person. Chatwoot only accepts one phone for each contact, so the new one has no phone until the agent corrects it.

**Names of containers, logs and connectors**

- **The log** starts its lines with `[YapYeti]`, not with `[Evolution API]`.
- **Names of the containers** of `docker-compose.yaml`: `yapyeti_api`, `yapyeti_redis` and `yapyeti_postgres`. Change them in the scripts that use `docker exec` or `docker logs`. The earlier names are still addresses inside `evolution-net`, and the volumes, with your data, are the same. In a network that you added yourself, call the API `api` or `yapyeti_api`, or give it `aliases: [evolution_api]` in that network of your override.
- **Asterisk and Vapi connectors.** Their Docker projects are now `yapyeti-voip-asterisk` and `yapyeti-voip-vapi`, and with them the address of the container. To change nothing, write `COMPOSE_PROJECT_NAME=ozeon-voip-asterisk` (or `ozeon-voip-vapi`) in the `.env` of the connector before you update it. To use the new names, stop the connector before updating it with `docker compose down`, and then change its address in the instances that use it, in `VOIP_CONNECTOR_ALLOWED_HOSTS` and in `VOIP_BRIDGE_URL`, if they have it, and restart the API: a host that is not in that list is refused. A `docker-compose.override.yaml` you already have goes on working, and it stays in `evolution-net`, with Redis and the database. To leave that network, update and start the API first, which creates `yapyeti-connectors`; then copy `docker-compose.override.example.yaml` again, remove `EVOLUTION_NETWORK=evolution-net` from the `.env` of the connector if it is there, and run `docker compose up -d`. Neither of the two connectors starts with a user or a password inside `ASTERISK_URL` or `VAPI_URL`: with them no call worked.
- **Prometheus.** In the example the job is `yapyeti`. If you copy the new dashboard and keep your `prometheus.yml`, change one of the two.

---

# 2.4.0 (2026-12-17)

Versão estável da linha 2.4. Reúne `2.4.0-rc1`, `2.4.0-rc2` e `2.4.0-rc3`, detalhadas nas seções abaixo, sem mudança de código depois da `2.4.0-rc3`. A imagem é `evoapicloud/evolution-api:v2.4.0`.

### Upgrade a partir da 2.3.x

- **Licença obrigatória.** Sem ativação, as rotas de negócio respondem `503 LICENSE_REQUIRED`. `/license/*`, `/manager`, `/health`, `/server/ok` e `/ws` continuam abertas. No boot, a ativação segue esta ordem: licença já salva no banco; `AUTHENTICATION_API_KEY` aceita como chave de licença; `EVOLUTION_OPERATOR_EMAIL`, quando o servidor de licenciamento aceita o e-mail; por fim, registro pelo navegador em `/manager/login`. O passo a passo está na seção `2.4.0-rc1`.
- **Migrations de banco.** A imagem Docker roda `npm run db:deploy` ao subir. Sem Docker, rode `npm run db:deploy` antes de iniciar: sem a tabela `RuntimeConfig`, o serviço para com um aviso. Os índices de `Message` podem demorar em bases grandes (veja as notas da `2.4.0-rc3`).
- **Valem também as notas da `2.4.0-rc3`:** proxy e mídia por URL em rede interna passam a ser recusados (`OUTBOUND_ALLOW_PRIVATE_NETWORK=true` libera), as variáveis `*_GROUP_UPDATE` viram `*_GROUPS_UPDATE` e quem lê token ou segredos pelo `fetchInstances` precisa de `AUTHENTICATION_EXPOSE_IN_FETCH_INSTANCES=true`.

---

# 2.4.0-rc3 (2026-12-17)

Estabilização sobre `2.4.0-rc2`, com o que entrou na `develop` desde maio: Baileys 7.2.0, correções de segurança, o lote de PRs da comunidade revisado em dezembro e a base de testes automatizados.

### Security

- **Rede interna recusada em hosts e URLs informados pelo usuário** ([#2915](https://github.com/evolution-foundation/evolution-api/pull/2915)). Proxy, mídia enviada por URL (mensagens, foto de perfil e de grupo) e preview de link não alcançam mais endereços privados, de loopback ou link-local (incluindo o de metadados da nuvem). Para liberar (rede interna confiável), use `OUTBOUND_ALLOW_PRIVATE_NETWORK=true`.
- **Segredos fora do `fetchInstances`** ([#2736](https://github.com/evolution-foundation/evolution-api/pull/2736), [#2916](https://github.com/evolution-foundation/evolution-api/pull/2916)). Com `AUTHENTICATION_EXPOSE_IN_FETCH_INSTANCES=false`, a resposta deixa de trazer o token da instância e os segredos das integrações (Chatwoot, proxy, wavoip). O manager passa a usar a chave global quando o token não vem ([#2911](https://github.com/evolution-foundation/evolution-api/pull/2911)).
- **Payloads e identificadores de mensagem fora dos logs** ([#2823](https://github.com/evolution-foundation/evolution-api/pull/2823), [#2899](https://github.com/evolution-foundation/evolution-api/pull/2899)).
- **Imagem Docker com Node.js 24.22.1** ([#2765](https://github.com/evolution-foundation/evolution-api/pull/2765)), com as correções de CVE de outubro de 2026.

### Changed

- **Baileys 7.2.0, versão fixa** ([#2859](https://github.com/evolution-foundation/evolution-api/pull/2859)). Pareamento, reconexão e stores de autenticação adaptados. O código de pareamento é pedido uma vez por socket, e não a cada QR novo, o que evitava o bloqueio do número por excesso de pedidos ([#2912](https://github.com/evolution-foundation/evolution-api/pull/2912)).
- **Evento `GROUP_UPDATE` corrigido para `GROUPS_UPDATE`** ([#2652](https://github.com/evolution-foundation/evolution-api/pull/2652)). As variáveis `*_GROUP_UPDATE` dos destinos de evento passam a `*_GROUPS_UPDATE` (por exemplo, `RABBITMQ_EVENTS_GROUPS_UPDATE`). Na API, `GROUP_UPDATE` continua aceito e é gravado como `GROUPS_UPDATE`.

### Added

- **Novos endpoints do Baileys**: envio de produto do catálogo (`sendProduct`), atualização do nome do contato (`updateContact`), voto em enquete (`sendPollVote`) e resposta a evento (`sendEventResponse`) ([#2587](https://github.com/evolution-foundation/evolution-api/pull/2587), [#2758](https://github.com/evolution-foundation/evolution-api/pull/2758), [#2777](https://github.com/evolution-foundation/evolution-api/pull/2777), [#2907](https://github.com/evolution-foundation/evolution-api/pull/2907)).
- **Cloud API**: botões de URL (CTA) e marcação de mensagem como lida ([#2634](https://github.com/evolution-foundation/evolution-api/pull/2634), [#2741](https://github.com/evolution-foundation/evolution-api/pull/2741), [#2906](https://github.com/evolution-foundation/evolution-api/pull/2906)).
- **Sincronização completa de etiquetas** a partir do app-state ([#2660](https://github.com/evolution-foundation/evolution-api/pull/2660), [#2908](https://github.com/evolution-foundation/evolution-api/pull/2908)).
- **Grupos**: convite privado quando a adição é bloqueada e verificação pelo cache de metadados ([#2896](https://github.com/evolution-foundation/evolution-api/pull/2896)).
- **Chatwoot**: atribuição de anúncio (ad referral) do WhatsApp ([#2897](https://github.com/evolution-foundation/evolution-api/pull/2897)).
- **Novas variáveis de ambiente**, todas com padrão que mantém o comportamento anterior: `BOOT_CONNECT_CONCURRENCY` e `BOOT_CONNECT_JITTER_MS` (conexão das instâncias no boot), `CONFIG_RECONNECT_MAX_ATTEMPTS`, `CONFIG_RECONNECT_CIRCUIT_MAX_DROPS`, `CONFIG_RECONNECT_CIRCUIT_WINDOW_MS` e `CONFIG_RECONNECT_STABLE_MS` (limites de reconexão), `CONFIG_BAILEYS_VERSION_NEGATIVE_TTL_SECONDS`, `PROXY_CONNECT_TIMEOUT_MS`, `SERVER_KEEPALIVE_TIMEOUT`, `EVOLUTIONBOT_ENABLED` e `OUTBOUND_ALLOW_PRIVATE_NETWORK`.
- **Base de testes** com Vitest (unitários, contrato com o socket do Baileys e integração com Postgres e Redis), obrigatória nos PRs ([#2853](https://github.com/evolution-foundation/evolution-api/pull/2853)).

### Fixed

- **Conexão e reconexão (Baileys)**: status persistido durante reconexões, sem socket duplicado no restart, socket anterior fechado antes de recriar o cliente, credenciais velhas limpas após 401, reconexão depois de logout (`isDeleting` e contagem do QR), versão do WhatsApp Web com cache da última válida e fila offline preservada quando o ack de status falha ([#2560](https://github.com/evolution-foundation/evolution-api/pull/2560), [#2656](https://github.com/evolution-foundation/evolution-api/pull/2656), [#2680](https://github.com/evolution-foundation/evolution-api/pull/2680), [#2804](https://github.com/evolution-foundation/evolution-api/pull/2804), [#2828](https://github.com/evolution-foundation/evolution-api/pull/2828), [#2830](https://github.com/evolution-foundation/evolution-api/pull/2830), [#2831](https://github.com/evolution-foundation/evolution-api/pull/2831), [#2867](https://github.com/evolution-foundation/evolution-api/pull/2867), [#2900](https://github.com/evolution-foundation/evolution-api/pull/2900)).
- **Mensagens e mídia (Baileys)**: mensagens temporárias não são mais descartadas, figurinha animada em base64 continua animada, documentos com legenda voltam a subir, áudio PTT do iOS, recibos de entrega em grupo, estado do chat no `CHATS_UPDATE`, `unreadCount` no histórico, chamada de LID sem mapeamento e filtro `fromMe=false` no `findMessages` ([#2552](https://github.com/evolution-foundation/evolution-api/pull/2552), [#2561](https://github.com/evolution-foundation/evolution-api/pull/2561), [#2674](https://github.com/evolution-foundation/evolution-api/pull/2674), [#2763](https://github.com/evolution-foundation/evolution-api/pull/2763), [#2791](https://github.com/evolution-foundation/evolution-api/pull/2791), [#2798](https://github.com/evolution-foundation/evolution-api/pull/2798), [#2817](https://github.com/evolution-foundation/evolution-api/pull/2817), [#2822](https://github.com/evolution-foundation/evolution-api/pull/2822), [#2847](https://github.com/evolution-foundation/evolution-api/pull/2847), [#2866](https://github.com/evolution-foundation/evolution-api/pull/2866)).
- **Chatwoot**: contatos LID, busca de conversa por contato e inbox, contato existente após 422, mensagens duplicadas, sessão do banco em UTC, mensagem com falha marcada como falha e QR do bot em conversa resolvida ([#2716](https://github.com/evolution-foundation/evolution-api/pull/2716), [#2747](https://github.com/evolution-foundation/evolution-api/pull/2747), [#2754](https://github.com/evolution-foundation/evolution-api/pull/2754), [#2756](https://github.com/evolution-foundation/evolution-api/pull/2756), [#2846](https://github.com/evolution-foundation/evolution-api/pull/2846), [#2848](https://github.com/evolution-foundation/evolution-api/pull/2848), [#2868](https://github.com/evolution-foundation/evolution-api/pull/2868), [#2897](https://github.com/evolution-foundation/evolution-api/pull/2897)).
- **Cloud API (Meta)**: mimetype de áudio, lotes de status e status inválidos ou com falha ([#2691](https://github.com/evolution-foundation/evolution-api/pull/2691), [#2715](https://github.com/evolution-foundation/evolution-api/pull/2715), [#2810](https://github.com/evolution-foundation/evolution-api/pull/2810), [#2826](https://github.com/evolution-foundation/evolution-api/pull/2826), [#2864](https://github.com/evolution-foundation/evolution-api/pull/2864)).
- **Proxy**: handshake SOCKS5, agente compatível com o upload de mídia e prazo opcional para abrir o túnel ([#2416](https://github.com/evolution-foundation/evolution-api/pull/2416), [#2734](https://github.com/evolution-foundation/evolution-api/pull/2734), [#2825](https://github.com/evolution-foundation/evolution-api/pull/2825), [#2898](https://github.com/evolution-foundation/evolution-api/pull/2898)).
- **Servidor e configuração**: CORS sem cabeçalho `Origin`, keep-alive maior que o timeout de proxies, `CACHE_LOCAL_TTL` lido de verdade (e `0` sem expiração), controle do EvolutionBot pela variável de ambiente e `instanceName` aceito em `/instance/create` e `fetchInstances` ([#2611](https://github.com/evolution-foundation/evolution-api/pull/2611), [#2760](https://github.com/evolution-foundation/evolution-api/pull/2760), [#2813](https://github.com/evolution-foundation/evolution-api/pull/2813), [#2821](https://github.com/evolution-foundation/evolution-api/pull/2821), [#2852](https://github.com/evolution-foundation/evolution-api/pull/2852), [#2863](https://github.com/evolution-foundation/evolution-api/pull/2863), [#2910](https://github.com/evolution-foundation/evolution-api/pull/2910)).
- **Licenciamento**: `EVOLUTION_OPERATOR_EMAIL` usado quando a chave global não é uma licença, e novo registro quando o `/license/register` recebe outro `redirect_uri` ([#2814](https://github.com/evolution-foundation/evolution-api/pull/2814), [#2816](https://github.com/evolution-foundation/evolution-api/pull/2816)).
- **Banco**: nomes de chat e contato com mais de 100 caracteres, índices de `Instance` e da chave da mensagem, e caminhos JSON no MySQL ([#2568](https://github.com/evolution-foundation/evolution-api/pull/2568), [#2771](https://github.com/evolution-foundation/evolution-api/pull/2771), [#2772](https://github.com/evolution-foundation/evolution-api/pull/2772), [#2849](https://github.com/evolution-foundation/evolution-api/pull/2849), [#2869](https://github.com/evolution-foundation/evolution-api/pull/2869)).
- **Grupos e instância**: rotas de grupo sem corpo ou participantes, limpeza ao apagar instância com falha no Baileys e `count` no evento de QR ([#2508](https://github.com/evolution-foundation/evolution-api/pull/2508), [#2733](https://github.com/evolution-foundation/evolution-api/pull/2733), [#2824](https://github.com/evolution-foundation/evolution-api/pull/2824)).
- **Inclui a 2.3.8** (ack das stanzas `<status>`) ([#2785](https://github.com/evolution-foundation/evolution-api/pull/2785), [#2788](https://github.com/evolution-foundation/evolution-api/pull/2788), [#2805](https://github.com/evolution-foundation/evolution-api/pull/2805)).

### Notas para upgrade a partir de `2.4.0-rc2`

- **Há migrations de banco.** No PostgreSQL, os índices da chave de `Message` são criados com `CONCURRENTLY` e não travam escrita, mas podem demorar em bases grandes. Se um deles falhar no meio, apague o índice `INVALID` com `DROP INDEX CONCURRENTLY`, marque a migration como revertida e rode o deploy de novo. As colunas `Chat.name`, `Contact.pushName` e `Message.pushName` passam a `TEXT`.
- **Proxy ou mídia por URL em rede interna** (por exemplo, `http://minio:9000` no mesmo compose) passam a ser recusados. Configure `OUTBOUND_ALLOW_PRIVATE_NETWORK=true` se esse for o seu caso.
- **Variáveis `*_GROUP_UPDATE` no `.env`** precisam virar `*_GROUPS_UPDATE`: o nome antigo deixa de ser lido.
- **Quem lê token ou segredos pelo `fetchInstances`** precisa de `AUTHENTICATION_EXPOSE_IN_FETCH_INSTANCES=true`.

---

# 2.4.0-rc2 (2026-05-17)

Estabilização sobre `2.4.0-rc1`. Sem mudanças de banco nem de contrato HTTP — apenas fixes em fluxos do Baileys/WhatsApp e Evolution Channel, suporte nativo a GIF e um caminho opcional de auto-ativação headless da licença.

### Fixed

- **WhatsApp — bypass de validação `onWhatsApp` para contatos `@lid`** ([#2544](https://github.com/evolution-foundation/evolution-api/pull/2544)). Após a migração para LID (Linked Identity) do WhatsApp, contatos cujo JID termina em `@lid` retornavam `exists: false` no `onWhatsApp` da Baileys, fazendo `sendMessageWithTyping` e `sendPresence` lançarem `BadRequestException`. O bypass que já existia para `@broadcast` foi estendido para incluir `@lid`.

- **WhatsApp — `quoted` agora é propagado em `sendWhatsAppAudio`** ([#2516](https://github.com/evolution-foundation/evolution-api/pull/2516), corrige [#2485](https://github.com/evolution-foundation/evolution-api/issues/2485)). Envios de áudio com payload `quoted` deixavam de chegar como resposta encadeada — o áudio caía como mensagem solta. Corrigido nos dois caminhos do `audioWhatsapp` (encoded e direct).

- **Instance API — `instanceName` agora é trimado na criação** ([#2546](https://github.com/evolution-foundation/evolution-api/pull/2546), corrige [#2543](https://github.com/evolution-foundation/evolution-api/issues/2543)). Nomes com espaços inicial/final eram persistidos no banco mas, ao serem chamados via URL (`DELETE /instance/delete/:name`), os espaços eram normalizados, gerando `404` por mismatch. Aplicado `.trim()` no início de `createInstance`.

- **Evolution Channel — instâncias deixam de ficar travadas em `close`** ([#2420](https://github.com/evolution-foundation/evolution-api/pull/2420), corrige [#2419](https://github.com/evolution-foundation/evolution-api/issues/2419)). Como o Evolution Channel é webhook-only (passivo), a instância deveria estar sempre `open`. Agora, no boot do monitor e na criação da instância, `connectToWhatsapp()` é chamado para instâncias `EVOLUTION` e o `connectionStatus` é persistido como `open` no banco.

### Added

- **WhatsApp — suporte nativo a GIF sem conversão para vídeo** ([#2540](https://github.com/evolution-foundation/evolution-api/pull/2540)). DTO e schema de envio de mídia agora aceitam `gifPlayback` (boolean) e `gifAttribution` (0/1/2), propagados para a Baileys. Backward-compat preservado: default segue `gifPlayback: false` quando o cliente não envia o campo.

- **Licensing — auto-ativação headless via `EVOLUTION_OPERATOR_EMAIL`**. Quando a env `EVOLUTION_OPERATOR_EMAIL` está configurada, o `initializeRuntime` chama silenciosamente o endpoint `/v1/register/auto` do licensing server no boot, persiste a `api_key` retornada e ativa a instância — pulando o fluxo de registro pelo browser. **Pré-requisito**: o e-mail precisa ter sido registrado uma vez previamente no licensing server. Em qualquer falha (e-mail desconhecido, servidor inacessível, key suspensa) o sistema **faz fallback não-fatal** para o fluxo de registro manual no `/manager`.

### Notas para upgrade a partir de `2.4.0-rc1`

- Não há mudança de banco nem de contrato HTTP — basta atualizar a imagem.
- Quem usa `sendWhatsAppAudio` com `quoted` passa a ver o áudio como resposta encadeada (comportamento agora alinhado aos demais métodos de envio).
- Instâncias do Evolution Channel que estavam em `close` no banco serão promovidas a `open` no próximo boot. Se você dependia desse estado para pausar instâncias manualmente, considere usar outro mecanismo de gate, pois esse fluxo passa a ser sobrescrito.

---

# 2.4.0-rc1 (2026-05-06)

### ⚠️ BREAKING CHANGE — License activation is now required

Starting with v2.4.0, every Evolution API instance must be activated against the
Evolution Foundation licensing server before serving API traffic. Until activation,
all business endpoints return:

```
HTTP 503 Service Unavailable
{
  "error": "service not activated",
  "code": "LICENSE_REQUIRED",
  "register_url": "https://<your-host>/manager/login",
  "instance_id": "<uuid>",
  "docs_url": "https://docs.evolutionfoundation.com.br/licensing",
  "message": "..."
}
```

The following routes always remain public so the operator can recover:
`/license/status`, `/license/register`, `/license/activate`, `/manager/**`,
`/health`, `/server/ok`, `/ws`, static assets.

### Migration guide

1. Pull the new version and install dependencies:
   ```bash
   git pull
   npm install
   ```

2. Apply the new migration (creates the `RuntimeConfig` table). Required:
   ```bash
   npm run db:deploy
   ```
   If you skip this step, the server now fails fast with a clear error
   asking you to run `db:deploy`.

3. Start the service. There are three activation paths:

   - **Already have a valid licensing key?** Set it as `AUTHENTICATION_API_KEY`
     in your `.env` and restart. The bootstrap step will validate the key with
     the licensing server, persist it, and activate the instance automatically.

   - **First-time activation via the manager UI?** Open
     `https://<your-host>/manager/login`. The manager detects that the
     instance is unlicensed and redirects you to the registration page on
     the licensing server. After you complete the form, you are sent back
     to `/manager/license/callback?code=...`, the manager exchanges the code,
     and the dashboard becomes accessible.

   - **Calling the API from code (n8n, Make, custom scripts) without a valid
     license?** Every request will receive `503 LICENSE_REQUIRED` with the
     `register_url` field pointing to the manager. Open it in a browser to
     activate.

### Added

#### Manager v2 — completely redesigned dashboard

The embedded manager (served at `/manager`) was rebuilt from the ground up
on **Tailwind v4** + the new **`@evoapi/design-system`**, using the same
visual language as the rest of the Evolution Foundation product line.
Every screen was refactored — no surface remains untouched.

Highlights:

- **Modern dashboard** with skeleton loading, illustrated empty state,
  and a typed-name confirmation modal for instance deletion (no more
  accidental clicks).
- **Dual-provider support**: the manager now talks to either
  `evolution-api` or `evolution-go` (selected at login, persisted in
  localStorage). When connected to a GO backend, the sidebar/router
  automatically hide the modules GO does not implement.
- **Sessions panels** for the seven chatbot integrations (OpenAI, Dify,
  N8N, EvoAI, EvolutionBot, Flowise, Typebot) gained advanced filters
  (name / number / status / time presets + custom),
  bulk-status-change actions, client-side pagination, and a real
  send-message modal calling `/message/sendText`.
- **License-aware login** — see the *Licensing* section below for the
  details.
- **🧪 Test Interactive** modal on each instance card — a 5-tab
  payload editor (Reply / CTA / PIX / List / Carousel) for
  smoke-testing the new interactive-message endpoints from the
  dashboard. Replaces the legacy stand-alone `test-interactive.js`
  vanilla script that used to be injected into `index.html`.
- **Full i18n coverage** in **pt-BR / en-US / es-ES / fr-FR** — every
  screen, every toast, every modal.
- **Branding refresh** — sidebar/footer/login point to
  `docs.evolutionfoundation.com.br`, GitHub links to
  `evolution-foundation/evolution-manager-v2`, contact to
  `suporte@evofoundation.com.br`.

The new bundle is shipped pre-built under `manager/dist/`. The manager
source repository moved to `evolution-foundation/evolution-manager-v2`
(private) — the previous in-repo submodule was dropped.

#### Licensing
- **Licensing module** under `src/licensing/` — RuntimeContext, gate middleware,
  signed/unsigned HTTP transport, hardware-based instance ID, fire-and-forget
  heartbeat (every 30 min), graceful shutdown deactivation. Mirrors the
  evolution-go `pkg/core/` reference implementation.
- **Public license endpoints**:
  - `GET /license/status` — current activation state and (masked) api_key
  - `GET /license/register?redirect_uri=` — initiates registration on the
    licensing server, returns `register_url`
  - `GET /license/activate?code=` — exchanges the authorization code received
    on the callback for a real api_key, persists it, marks the runtime active.
- **New Prisma model** `RuntimeConfig` (key/value rows in `RuntimeConfig` table)
  for both PostgreSQL and MySQL schemas.
- **Auto-detect missing migration**: if the `RuntimeConfig` table is absent,
  the server prints a clear banner explaining `npm run db:deploy` and exits 1
  instead of throwing a stack trace from the Prisma client.
- **Manager v2** ships with the new license-aware login flow that recognises
  HTTP 503 / `LICENSE_REQUIRED`, calls `/license/register`, and redirects to
  the registration server. After the callback, it lands on
  `/manager/license/callback?code=...` and finalises activation. The new
  manager bundle is included under `manager/dist/`.

#### Interactive Messages (Buttons / List / CTA / PIX / Carousel)
- **New endpoint `POST /message/sendCarousel/{instance}`** — multi-card
  product carousel built on top of `interactiveMessage` + `carouselMessage`.
  Single-card-without-image falls back to `nativeFlowMessage` for iOS
  compatibility. New DTO `SendCarouselDto`, schema `carouselMessageSchema`.
- **Button rendering fixed on WhatsApp Web/Desktop/iOS/Android** — removed the
  `viewOnceMessage` wrapper that prevented buttons from rendering and started
  injecting the required `<biz><interactive type=native_flow v=1>
  <native_flow v=9 name=mixed/></interactive></biz>` node into the
  `relayMessage` stanza via Baileys' official `additionalNodes` option.
- **List messages fixed on WhatsApp Web/Desktop** — switched to legacy
  `listMessage` with `SINGLE_SELECT` listType (the modern
  `interactiveMessage + single_select` format does not render on Web/Desktop)
  and added `<biz><list type=product_list v=2/></biz>`.
- **Interactive buttons via `deviceSentMessage`** + corrected CTA limits
  (max 2 CTA buttons, no mixing with reply or PIX), aligning with the
  WhatsApp Business message contract.
- **PIX support** for interactive button messages (`payment_info` button
  type — exactly 1 button, isolated).
- **Quoted product / Catalog `orderMessage`** support — handles
  `quotedMessage.productMessage` and the catalog `orderMessage` shape,
  including `getTypeMessage` enrichment, deduplication cache for
  processed order IDs, and propagation through Chatwoot integration.
- Manager UI: a `🧪 Test Interactive` button on each instance card opens
  a modal with five tabs (Reply / CTA / PIX / List / Carousel) and an
  editable JSON payload — useful for smoke-testing every kind of
  interactive message without leaving the dashboard.

#### History Sync
- **New event `messaging-history.set`** emitted on sync completion, with
  cumulative counts (chats, contacts, messages, isLatest, progress).
  Allows downstream consumers to know exactly when a history sync has
  finished and how much was imported.
- Cumulative counters reset on a new sync start to avoid carry-over
  between consecutive syncs.

#### Other
- **New endpoint `POST /chat/markMessageAsPlayed/{instance}`** — emits the
  audio "played" receipt (PTT/VOICE), completing the read/delivered/played
  triplet for voice messages.
- **SQS integration** now accepts a custom `base_url` (useful for
  LocalStack and corporate VPC endpoints).
- **LID → phone-number mapping and caching** — translates the new
  `@lid` identifiers WhatsApp uses for hidden-phone profiles into the
  real `@s.whatsapp.net` JID for downstream processing, with a cache
  to avoid redundant lookups.

#### Branding / Documentation
- README, LICENSE, NOTICE, TRADEMARKS standardised under the
  **Evolution Foundation 2026** identity.
- All GitHub URLs migrated from `EvolutionAPI` to `evolution-foundation`.
- New README section "License Activation" linking to
  <https://docs.evolutionfoundation.com.br/licensing>.

### Fixed

- **`mentionsEveryOne` honours `false`** — earlier the flag was always
  applied regardless of value (#2470).
- **`getLastMessage`**: corrected the Prisma JSON path filter so the
  query returns the actual last message (#2495 / #2515).
- **`markMessageAsRead`**: corrected JID filter to cover all user types
  (regular, business, broadcast, group).
- **List messages**: removed destructive JSON cloning that triggered
  `this.isZero` when the message contained `Long`-typed fields (#2461).
- **History sync race condition**: completion event is now emitted
  *before* the contact upsert, so consumers don't observe the sync as
  finished while contacts are still being written (#2510).
- **Business API (Cloud)**: race condition in sender identification
  resolved (#2493); execution order normalised; `chatwootIds`
  correctly propagated.
- **`/instance/logout/{instance}`** — idempotent: returns SUCCESS instead
  of 400 when the instance is already closed, so the manager UI delete
  flow (logout-then-delete) does not surface a misleading error.
- **`remove.instance` event** — emitted even when logout itself fails,
  preventing zombie instances after a partially failed delete (#2520).
- **Chatbot session**: a closed session no longer blocks bot
  re-activation.
- **Docker compose**: fresh-install startup failures resolved.
- **WhatsApp chats**: `accountLid` handling, `remoteJid` normalisation
  and `chatsRaw` mapping cleaned up to avoid mismatched contact data
  on first connection.
- **Facebook ads**: `externalAdReply` context readability and fallback
  path for missing fields.
- **Networking**: added the `--network-family-autoselection-attempt-timeout`
  flag in `start:prod` so IPv4/IPv6 races no longer hang the boot on
  hosts with broken IPv6.
- **Trailing slashes** on configuration URLs are now tolerated in all
  HTTP clients.
- Verbose-log fix: undefined `maxRetries` reference inside the
  `messages.update` handler.

### Notes

- `AUTHENTICATION_API_KEY` keeps its original meaning (global API key for
  business endpoints) **and** gains a second use as the bootstrap license
  key. If the value you have is a real licensing key, activation is silent.
  If it is not, the service starts unlicensed and waits for activation via
  the manager.
- Activation is a one-time operation. The `api_key` is stored in the database
  and reused across restarts. The licensing server is only consulted again
  for periodic heartbeats (telemetry — non-blocking) and on graceful shutdown
  (`/v1/deactivate`).
- If the licensing server is unreachable but the instance has been activated
  before, the service continues to serve traffic normally — local DB is the
  source of truth for activation state after the first successful call.
- Release builds bake the licensing endpoint into the bundle as an XOR-encoded
  string via tsup `define`, so the URL never appears as a plain literal in
  `dist/main.js`. Generate the pair with `node tools/encode-url.js <url>` and
  pass `LICENSE_ENDPOINT_ENCODED` / `LICENSE_ENDPOINT_XOR_KEY` as Docker
  build-args (NOT runtime env vars). Local dev builds use a parts-array
  fallback that still avoids a single string literal but is not obfuscated.

### Troubleshooting

- **`HTTP 503 LICENSE_REQUIRED`** — expected before activation. Follow the
  migration guide.
- **`The table evolution_api.RuntimeConfig does not exist`** (legacy stack
  trace if you somehow bypass the new auto-detect) — run `npm run db:deploy`.
- **`Global API key not accepted by licensing server: invalid signature`** —
  your existing `AUTHENTICATION_API_KEY` is not a valid licensing key. Use
  the manager UI flow to obtain a new one.
- **Buttons/list not rendering on WhatsApp Web** — make sure you are on
  v2.4.0+; the `<biz>` stanza node and the legacy `listMessage` payload
  shipped with this release are required for cross-client rendering.

---

# 2.3.8 (2026-11-23)

### Fixed

* **Baileys Status Stanzas**: Acknowledge the top-level `<status>` stanzas WhatsApp now sends for contacts' statuses
  - Fixes instances that stay `open` and can send but stop receiving messages, or receive them hours late
  - Fixes the connection dropping with `stream errored out` (`ack class="status"`) roughly every 50 minutes
  - Held-back messages are delivered after updating, without scanning the QR code again
  - A failed status ack no longer stops the processing of offline messages
  - Applied as a `patch-package` patch to Baileys `7.0.0-rc.9`; the Docker image applies it at build time

### Chore

* **Build**: Add `patch-package` with a `postinstall` hook, and copy `patches/` into the Docker builder before `npm ci`

# 2.3.7 (2025-12-05)

### Features

* **WhatsApp Business Meta Templates**: Add update and delete endpoints for Meta templates
  - New endpoints to edit and delete WhatsApp Business templates
  - Added DTOs and validation schemas for template management
  - Enhanced template lifecycle management capabilities

* **Events API**: Add isLatest and progress to messages.set event
  - Allows consumers to know when history sync is complete (isLatest=true)
  - Track sync progress percentage through webhooks
  - Added extra field to EmitData type for additional payload properties
  - Updated all event controllers (webhook, rabbitmq, sqs, websocket, pusher, kafka, nats)

* **N8N Integration**: Add quotedMessage to payload in sendMessageToBot
  - Support for quoted messages in N8N chatbot integration
  - Enhanced message context information

* **WebSocket**: Add wildcard "*" to allow all hosts to connect via websocket
  - More flexible host configuration for WebSocket connections
  - Improved host validation logic in WebsocketController

* **Pix Support**: Handle interactive button message for pix
  - Support for interactive Pix button messages
  - Enhanced payment flow integration

### Fixed

* **Baileys Message Processor**: Fix incoming message events not working after reconnection
  - Added cleanup logic in mount() to prevent memory leaks from multiple subscriptions
  - Recreate messageSubject if it was completed during logout
  - Remount messageProcessor in connectToWhatsapp() to ensure subscription is active
  - Fixed issue where onDestroy() calls complete() on RxJS Subject, making it permanently closed
  - Ensures old subscriptions are properly cleaned up before creating new ones

* **Baileys Authentication**: Resolve "waiting for message" state after reconnection
  - Fixed Redis keys not being properly removed during instance logout
  - Prevented loading of old/invalid cryptographic keys on reconnection
  - Fixed blocking state where instances authenticate but cannot send messages
  - Ensures new credentials (creds) are properly used after reconnection

* **OnWhatsapp Cache**: Prevent unique constraint errors and optimize database writes
  - Fixed `Unique constraint failed on the fields: (remoteJid)` error when sending to groups
  - Refactored query to use OR condition finding by jidOptions or remoteJid
  - Added deep comparison to skip unnecessary database updates
  - Replaced sequential processing with Promise.allSettled for parallel execution
  - Sorted JIDs alphabetically in jidOptions for accurate change detection
  - Added normalizeJid helper function for cleaner code

* **Proxy Integration**: Fix "Media upload failed on all hosts" error when using proxy
  - Created makeProxyAgentUndici() for Undici-compatible proxy agents
  - Fixed compatibility with Node.js 18+ native fetch() implementation
  - Replaced traditional HttpsProxyAgent/SocksProxyAgent with Undici ProxyAgent
  - Maintained legacy makeProxyAgent() for Axios compatibility
  - Fixed protocol handling in makeProxyAgent to prevent undefined errors

* **WhatsApp Business API**: Fix base64, filename and caption handling
  - Corrected base64 media conversion in Business API
  - Fixed filename handling for document messages
  - Improved caption processing for media messages
  - Enhanced remoteJid validation and processing

* **Chat Service**: Fix fetchChats and message panel errors
  - Fixed cleanMessageData errors in Manager message panel
  - Improved chat fetching reliability
  - Enhanced message data sanitization

* **Contact Filtering**: Apply where filters correctly in findContacts endpoint
  - Fixed endpoint to process all where clause fields (id, remoteJid, pushName)
  - Previously only processed remoteJid field, ignoring other filters
  - Added remoteJid field to contactValidateSchema for proper validation
  - Maintained multi-tenant isolation with instanceId filtering
  - Allows filtering contacts by any supported field instead of returning all contacts

* **Chatwoot and Baileys Integration**: Multiple integration improvements
  - Enhanced code formatting and consistency
  - Fixed integration issues between Chatwoot and Baileys services
  - Improved message handling and delivery

* **Baileys Message Loss**: Prevent message loss from WhatsApp stub placeholders
  - Fixed messages being lost and not saved to database, especially for channels/newsletters (@lid)
  - Detects WhatsApp stubs through messageStubParameters containing 'Message absent from node'
  - Prevents adding stubs to duplicate message cache
  - Allows real message to be processed when it arrives after decryption
  - Maintains stub discard to avoid saving empty placeholders

* **Database Contacts**: Respect DATABASE_SAVE_DATA_CONTACTS in contact updates
  - Added missing conditional checks for DATABASE_SAVE_DATA_CONTACTS configuration
  - Fixed profile picture updates attempting to save when database save is disabled
  - Fixed unawaited promise in contacts.upsert handler

* **Prisma/PostgreSQL**: Add unique constraint to Chat model
  - Generated migration to add unique index on instanceId and remoteJid
  - Added deduplication step before creating index to prevent constraint violations
  - Prevents chat duplication in database

* **MinIO Upload**: Handle messageContextInfo in media upload to prevent MinIO errors
  - Prevents errors when uploading media with messageContextInfo metadata
  - Improved error handling for media storage operations

* **Typebot**: Fix message routing for @lid JIDs
  - Typebot now responds to messages from JIDs ending with @lid
  - Maintains complete JID for @lid instead of extracting only number
  - Fixed condition: `remoteJid.includes('@lid') ? remoteJid : remoteJid.split('@')[0]`
  - Handles both @s.whatsapp.net and @lid message formats

* **Message Filtering**: Unify remoteJid filtering using OR with remoteJidAlt
  - Improved message filtering with alternative JID support
  - Better handling of messages with different JID formats

* **@lid Integration**: Multiple fixes for @lid problems, message events and chatwoot errors
  - Reorganized imports and improved message handling in BaileysStartupService
  - Enhanced remoteJid processing to handle @lid cases
  - Improved jid normalization and type safety in Chatwoot integration
  - Streamlined message handling logic and cache management
  - Refactored message handling and polling updates with decryption logic for poll votes
  - Improved event processing flow for various message types

* **Chatwoot Contacts**: Fix contact duplication error on import
  - Resolved 'ON CONFLICT DO UPDATE command cannot affect row a second time' error
  - Removed attempt to update identifier field in conflict (part of constraint)
  - Changed to update only updated_at field: `updated_at = NOW()`
  - Allows duplicate contacts to be updated correctly without errors

* **Chatwoot Service**: Fix async handling in update_last_seen method
  - Added missing await for chatwootRequest in read message processing
  - Prevents service failure when processing read messages

* **Metrics Access**: Fix IP validation including x-forwarded-for
  - Uses all IPs including x-forwarded-for header when checking metrics access
  - Improved security and access control for metrics endpoint

### Dependencies

* **Baileys**: Updated to version 7.0.0-rc.9
  - Latest release candidate with multiple improvements and bug fixes

* **AWS SDK**: Updated packages to version 3.936.0
  - Enhanced functionality and compatibility
  - Performance improvements

### Code Quality & Refactoring

* **Template Management**: Remove unused template edit/delete DTOs after refactoring
* **Proxy Utilities**: Improve makeProxyAgent for Undici compatibility
* **Code Formatting**: Enhance code formatting and consistency across services
* **BaileysStartupService**: Fix indentation and remove unnecessary blank lines
* **Event Controllers**: Guard extra spread and prevent core field override in all event controllers
* **Import Organization**: Reorganize imports for better code structure and maintainability

# 2.3.6 (2025-10-21)

### Features

* **Baileys, Chatwoot, OnWhatsapp Cache**: Multiple implementations and fixes
  - Fixed cache for PN, LID and g.us numbers to send correct number
  - Fixed audio and document sending via Chatwoot in Baileys channel
  - Multiple fixes in Chatwoot integration
  - Fixed ignored messages when receiving leads

### Fixed

* **Baileys**: Fix buffer storage in database
  - Correctly save Uint8Array values to database
* **Baileys**: Simplify logging of messageSent object
  - Fixed "this.isZero not is function" error

### Chore

* **Version**: Bump version to 2.3.6 and update Baileys dependency to 7.0.0-rc.6
* **Workflows**: Update checkout step to include submodules
  - Added 'submodules: recursive' option to checkout step in multiple workflow files to ensure submodules are properly initialized during CI/CD processes
* **Manager**: Update asset files and install process
  - Updated subproject reference in evolution-manager-v2 to the latest commit
  - Enhanced the manager_install.sh script to include npm install and build steps
  - Replaced old JavaScript asset file with a new version for improved performance
  - Added a new CSS file for consistent styling across the application

# 2.3.5 (2025-10-15)

### Features

* **Chatwoot Enhancements**: Comprehensive improvements to message handling, editing, deletion and i18n
* **Participants Data**: Add participantsData field maintaining backward compatibility for group participants
* **LID to Phone Number**: Convert LID to phoneNumber on group participants
* **Docker Configurations**: Add Kafka and frontend services to Docker configurations

### Fixed

* **Kafka Migration**: Fixed PostgreSQL migration error for Kafka integration
  - Corrected table reference from `"public"."Instance"` to `"Instance"` in foreign key constraint
  - Fixed `ERROR: relation "public.Instance" does not exist` issue in migration `20250918182355_add_kafka_integration`
  - Aligned table naming convention with other Evolution API migrations for consistency
  - Resolved database migration failure that prevented Kafka integration setup
* **Update Baileys Version**: v7.0.0-rc.5 with compatibility fixes
  - Fixed assertSessions signature compatibility using type assertion
  - Fixed incompatibility in voice call (wavoip) with new Baileys version
  - Handle undefined status in update by defaulting to 'DELETED'
* **Chatwoot Improvements**: Multiple fixes for enhanced reliability
  - Correct chatId extraction for non-group JIDs
  - Resolve webhook timeout on deletion with 5+ images
  - Improve error handling in Chatwoot messages
  - Adjust conversation verification logic and cache
  - Optimize conversation reopening logic and connection notification
  - Fix conversation reopening and connection loop
* **Baileys Message Handling**: Enhanced message processing
  - Add warning log for messages not found
  - Fix message verification in Baileys service
  - Simplify linkPreview handling in BaileysStartupService
* **Media Validation**: Fix media content validation
* **PostgreSQL Connection**: Refactor connection with PostgreSQL and improve message handling

### Code Quality & Refactoring

* **Exponential Backoff**: Implement exponential backoff patterns and extract magic numbers to constants
* **TypeScript Build**: Update TypeScript build process and dependencies

### 

# 2.3.4 (2025-09-23)

### Features

* **Kafka Integration**: Added Apache Kafka event integration for real-time event streaming
  - New Kafka controller, router, and schema for event publishing
  - Support for instance-specific and global event topics
  - Configurable SASL/SSL authentication and connection settings
  - Auto-creation of topics with configurable partitions and replication
  - Consumer group management for reliable event processing
  - Integration with existing event manager for seamless event distribution

* **Evolution Manager v2 Open Source**: Evolution Manager v2 is now available as open source
  - Added as git submodule with HTTPS URL for easy access
  - Complete open source setup with Apache 2.0 license + Evolution API custom conditions
  - GitHub templates for issues, pull requests, and workflows
  - Comprehensive documentation and contribution guidelines
  - Docker support for development and production environments
  - CI/CD workflows for code quality, security audits, and automated builds
  - Multi-language support (English, Portuguese, Spanish, French)
  - Modern React + TypeScript + Vite frontend with Tailwind CSS

* **EvolutionBot Enhancements**: Improved EvolutionBot functionality and message handling
  - Implemented splitMessages functionality for better message segmentation
  - Added linkPreview support for enhanced message presentation
  - Centralized split logic across chatbot services for consistency
  - Enhanced message formatting and delivery capabilities

### Fixed

* **MySQL Schema**: Fixed invalid default value errors for `createdAt` fields in `Evoai` and `EvoaiSetting` models
  - Changed `@default(now())` to `@default(dbgenerated("CURRENT_TIMESTAMP"))` for MySQL compatibility
  - Added missing relation fields (`N8n`, `N8nSetting`, `Evoai`, `EvoaiSetting`) in Instance model
  - Resolved Prisma schema validation errors for MySQL provider

* **Prisma Schema Validation**: Fixed `instanceName` field error in message creation
  - Removed invalid `instanceName` field from message objects before database insertion
  - Resolved `Unknown argument 'instanceName'` Prisma validation error
  - Streamlined message data structure to match Prisma schema requirements

* **Media Message Processing**: Enhanced media handling across chatbot services
  - Fixed base64 conversion in EvoAI service for proper image processing
  - Converted ArrayBuffer to base64 string using `Buffer.from().toString('base64')`
  - Improved media URL handling and base64 encoding for better chatbot integration
  - Enhanced image message detection and processing workflow

* **Evolution Manager v2 Linting**: Resolved ESLint configuration conflicts
  - Disabled conflicting Prettier rules in ESLint configuration
  - Added comprehensive rule overrides for TypeScript and React patterns
  - Fixed import ordering and code formatting issues
  - Updated security vulnerabilities in dependencies (Vite, esbuild)

### Code Quality & Refactoring

* **Chatbot Services**: Streamlined media message handling across all chatbot integrations
  - Standardized base64 and mediaUrl processing patterns
  - Improved code readability and maintainability in media handling logic
  - Enhanced error handling for media download and conversion processes
  - Unified image message detection across different chatbot services

* **Database Operations**: Improved data consistency and validation
  - Enhanced Prisma schema compliance across all message operations
  - Removed redundant instance name references for better data integrity
  - Optimized message creation workflow with proper field validation

### Environment Variables

* Added comprehensive Kafka configuration options:
  - `KAFKA_ENABLED`, `KAFKA_CLIENT_ID`, `KAFKA_BROKERS`
  - `KAFKA_CONSUMER_GROUP_ID`, `KAFKA_TOPIC_PREFIX`
  - `KAFKA_SASL_*` and `KAFKA_SSL_*` for authentication
  - `KAFKA_EVENTS_*` for event type configuration

# 2.3.3 (2025-09-18)

### Features

* Add extra fields to object sent to Flowise bot
* Add Prometheus-compatible /metrics endpoint (gated by PROMETHEUS_METRICS)
* Implement linkPreview support for Evolution Bot

### Fixed

* Address Path Traversal vulnerability in /assets endpoint by implementing security checks
* Configure Husky and lint-staged for automated code quality checks on commits and pushes
* Convert mediaKey from media messages to avoid bad decrypt errors
* Improve code formatting for better readability in WhatsApp service files
* Format messageGroupId assignment for improved readability
* Improve linkPreview implementation based on PR feedback
* Clean up code formatting for linkPreview implementation
* Use 'unknown' as fallback for clientName label
* Remove abort process when status is paused, allowing the chatbot return after the time expires and after being paused due to human interaction (stopBotFromMe)
* Enhance message content sanitization in Baileys service and improve message retrieval logic in Chatwoot service
* Integrate Typebot status change events for webhook in chatbot controller and service
* Mimetype of videos video

### Security

* **CRITICAL**: Fixed Path Traversal vulnerability in /assets endpoint that allowed unauthenticated local file read
* Customizable Websockets Security

### Testing

* Baileys Updates: v7.0.0-rc.3 ([Link](https://github.com/WhiskeySockets/Baileys/releases/tag/v7.0.0-rc.3))

# 2.3.2 (2025-09-02)

### Features

* Add support to socks proxy

### Fixed

* Added key id into webhook payload in n8n service
* Enhance RabbitMQ controller with improved connection management and shutdown procedures
* Convert outgoing images to JPEG before sending with Chatwoot
* Update baileys dependency to version 6.7.19

# 2.3.1 (2025-07-29)

### Feature

* Add BaileysMessageProcessor for improved message handling and integrate rxjs for asynchronous processing
* Enhance message processing with retry logic for error handling

### Fixed

* Update Baileys Version
* Update Dockerhub Repository and Delete Config Session Variable
* Fixed sending variables in typebot
* Add unreadMessages in the response
* Phone number as message ID for Evo AI
* Fix upload to s3 when media message
* Simplify edited message check in BaileysStartupService
* Avoid corrupting URLs with query strings
* Removed CONFIG_SESSION_PHONE_VERSION environment variable

# 2.3.0 (2025-06-17 09:19)

### Feature

* Add support to get Catalogs and Collections with new routes: '{{baseUrl}}/chat/fetchCatalogs' and '{{baseUrl}}/chat/fetchCollections'
* Add NATS integration support to the event system
* Add message location support meta
* Add S3_SKIP_POLICY env variable to disable setBucketPolicy for incompatible providers
* Add EvoAI integration with models, services, and routes
* Add N8n integration with models, services, and routes

### Fixed

* Shell injection vulnerability
* Update Baileys Version v6.7.18
* Audio send duplicate from chatwoot
* Chatwoot csat creating new conversation in another language
* Refactor SQS controller to correct bug in sqs events by instance
* Adjustin cloud api send audio and video
* Preserve animation in GIF and WebP stickers
* Preventing use conversation from other inbox for the same user
* Ensure full WhatsApp compatibility for audio conversion (libopus, 48kHz, mono)
* Enhance message fetching and processing logic
* Added lid on whatsapp numbers router
* Now if the CONFIG_SESSION_PHONE_VERSION variable is not filled in it automatically searches for the most updated version

### Security

* Change execSync to execFileSync
* Enhance WebSocket authentication and connection handling

# 2.2.3 (2025-02-03 11:52)

### Fixed

* Fix cache in local file system
* Update Baileys Version

# 2.2.2 (2025-01-31 06:55)

### Features

* Added prefix key to queue name in RabbitMQ

### Fixed

* Update Baileys Version

# 2.2.1 (2025-01-22 14:37)

### Features

* Retry system for send webhooks
* Message filtering to support timestamp range queries
* Chats filtering to support timestamp range queries

### Fixed

* Correction of webhook global
* Fixed send audio with whatsapp cloud api
* Refactor on fetch chats
* Refactor on Evolution Channel

# 2.2.0 (2024-10-18 10:00)

### Features

* Fake Call function
* Send List with Baileys
* Send Buttons with Baileys
* Added unreadMessages to chats
* Pusher event integration
* Add support for splitMessages and timePerChar in Integrations
* Audio Converter via API
* Send PTV messages with Baileys

### Fixed

* Fixed prefilledVariables in startTypebot
* Fix duplicate file upload
* Mark as read from me and groups
* Fetch chats query
* Ads messages in chatwoot
* Add indexes to improve performance in Evolution
* Add logical or permanent message deletion based on env config
* Add support for fetching multiple instances by key
* Update instance.controller.ts to filter by instanceName
* Receive template button reply message

# 2.1.2 (2024-10-06 10:09)

### Features

* Sync lost messages on chatwoot
* Set the maximum number of listeners that can be registered for events
* Now is possible send medias with form-data

### Fixed

* Fetch status message
* Adjusts in migrations
* Update pushName in chatwoot
* Validate message before sending chatwoot
* Adds the message status to the return of the "prepareMessage" function
* Fixed openai setting when send a message with chatwoot
* Fix buildkey function in hSet and hDelete
* Fix mexico number
* Update baileys version
* Update in Baileys version that fixes timeout when updating profile picture
* Adjusts for fix timeout error on send status message
* Chatwoot verbose logs
* Adjusts on prisma connections
* License terms updated
* Fixed send message to group without no cache (local or redis)
* Fixed startTypebot with startSession = true
* Fixed issue of always creating a new label when saving chatwoot
* Fixed getBase64FromMediaMessage with convertToMp4
* Fixed bug when send message when don't have mentionsEveryOne on payload
* Does not search message without chatwoot Message Id for reply
* Fixed bot fallback not working on integrations

# 2.1.1 (2024-09-22 10:31)

### Features

* Define a global proxy to be used if the instance does not have one
* Save is on whatsapp on the database
* Add headers to the instance's webhook registration
* Debounce message break is now "\n" instead of white space
* Single view messages are now supported in chatwoot
* Chatbots can now send any type of media

### Fixed

* Validate if cache exists before accessing it
* Missing autoCreate chatwoot in instance create
* Fixed bugs in the frontend, on the event screens
* Fixed use chatwoot with evolution channel
* Fix chatwoot reply quote with Cloud API
* Use exchange name from .env on RabbitMQ
* Fixed chatwoot screen
* It is now possible to send images via the Evolution Channel
* Removed "version" from docker-compose as it is obsolete (https://dev.to/ajeetraina/do-we-still-use-version-in-compose-3inp)
* Fixed typebot ignoreJids being used only from default settings
* Fixed Chatwoot inbox creation on save
* Changed axios timeout for manager requests for 30s
* Update in Baileys version that fixes timeout when updating profile picture
* Fixed issue when sending links in markdown by chatbots like Dify
* Fixed issue with chatbots not respecting settings

# 2.1.0 (2024-08-26 15:33)

### Features

* Improved layout manager
* Translation in manager: English, Portuguese, Spanish and French
* Evolution Bot Integration
* Option to disable chatwoot bot contact with CHATWOOT_BOT_CONTACT
* Added flowise integration
* Added evolution channel on instance create
* Change in license to Apache-2.0
* Mark All in events

### Fixed

* Refactor integrations structure for modular system
* Fixed dify agent integration
* Update Baileys Version
* Fixed proxy config in manager
* Fixed send messages in groups
* S3 saving media sent from me
* Fixed duplication bot when use startTypebot

### Break Changes

* Payloads for events changed (create Instance and set events). Check postman to understand

# 2.0.10 (2024-08-16 16:23)

### Features

* OpenAI send images when markdown
* Dify send images when markdown
* Sentry implemented

### Fixed

* Fix on get profilePicture
* Added S3_REGION on minio settings

# 2.0.9 (2024-08-15 12:31)

### Features

* Added ignoreJids in chatwoot settings
* Dify now identifies images
* Openai now identifies images

### Fixed

* Path mapping & deps fix & bundler changed to tsup
* Improve database scripts to retrieve the provider from env file
* Update contacts database with unique index
* Save chat name
* Correction of media as attachments in chatwoot when using a Meta API Instance and not Baileys
* Update Baileys version 6.7.6
* Deprecate buttons and list in new Baileys version
* Changed labels to be unique on the same instance
* Remove instance from redis even if using database
* Unified integration session system so they don't overlap
* Temporary fix for pictureUrl bug in groups
* Fix on migrations

# 2.0.9-rc (2024-08-09 18:00)

### Features

* Added general session button in typebot, dify and openai in manager
* Added compatibility with mysql through prisma

### Fixed

* Import contacts with image in chatwoot
* Fix conversationId when is dify agent
* Fixed loading of selects in the manager
* Add restart button to sessions screen
* Adjustments to docker files
* StopBotFromMe working with chatwoot

# 2.0.8-rc (2024-08-08 20:23)

### Features

* Variables passed to the input in dify
* OwnerJid passed to typebot
* Function for openai assistant added

### Fixed

* Adjusts in telemetry

# 2.0.7-rc (2024-08-03 14:04)

### Fixed

* BusinessId added on create instances in manager
* Adjusts in restart instance
* Resolve issue with connecting to instance
* Session is now individual per instance and remoteJid
* Credentials verify on manager login
* Added description column on typebot, dify and openai
* Fixed dify agent integration

# 2.0.6-rc (2024-08-02 19:23)

### Features

* Get models for OpenAI

### Fixed

* fetchInstances with clientName parameter
* fixed update typebot, openai and dify

# 2.0.5-rc (2024-08-01 18:01)

### Features

* Speech to Text with Openai

### Fixed

* ClientName on infos
* Instance screen scroll bar in manager

# 2.0.4-rc (2024-07-30 14:13)

### Features

* New manager v2.0
* Dify integration

### Fixed

* Update Baileys Version
* Adjusts for new manager
* Corrected openai trigger validation
* Corrected typebot trigger validation

# 2.0.3-beta (2024-07-29 09:03)

### Features

* Webhook url by submitted template to send status updates
* Sending template approval status webhook

### Fixed

* Equations and adjustments for the new manager
* Adjust TriggerType for OpenAI and Typebot integrations
* Fixed Typebot start call with active session

# 2.0.2-beta (2024-07-18 21:33)

### Feature

* Open AI implemented

### Fixed

* Fixed the function of saving or not saving data in the database
* Resolve not find name
* Removed DEL_TEMP_INSTANCES as it is not being used
* Fixed global exchange name
* Add apiKey and serverUrl to prefilledVariables in typebot service
* Correction in start typebot, if it doesn't exist, create it

# 2.0.1-beta (2024-07-17 17:01)

### Fixed

* Resolved issue with Chatwoot not receiving messages sent by Typebot

# 2.0.0-beta (2024-07-14 17:00)

### Feature

* Added prisma orm, connection to postgres and mysql
* Added chatwoot integration activation
* Added typebot integration activation
* Now you can register several typebots with triggers
* Media sent to typebot now goes as a template string, example: imageMessage|MESSAGE_ID
* Organization configuration and logo in chatwoot bot contact
* Added debounce time for typebot messages
* Tagging in chatwoot contact by instance
* Add support for managing WhatsApp templates via official API
* Fixes and implementation of regex and fallback in typebot
* Ignore jids configuration added to typebot (will be used for both groups and contacts)
* Minio and S3 integration
* When S3 integration enabled, the media sent to typebot now goes as a template string, example: imageMessage|MEDIA_URL

### Fixed

* Removed excessive verbose logs
* Optimization in instance registration
* Now in typebot we wait until the terminal block to accept the user's message, if it arrives before the block is sent, it is ignored
* Correction of audio sending, now we can speed it up and have the audio wireframe
* Reply with media message on Chatwoot
* improvements in sending status and groups
* Correction in response returns from buttons, lists and templates
* EvolutionAPI/Baileys implemented

### Break changes

* jwt authentication removed
* Connection to mongodb removed
* Standardized all request bodies to use camelCase
* Change in webhook information from owner to instanceId
* Changed the .env file configuration, removed the yml version and added .env to the repository root
* Removed the mobile type connection with Baileys
* Simplified payloads and endpoints
* Improved Typebot
  - Now you can register several typebots
  - Start configuration by trigger or for all
  - Session search by typebot or remoteJid
  - KeepOpen configuration (keeps the session even when the bot ends, to run once per contact)
  - StopBotFromMe configuration, allows me to stop the bot if I send a chat message.
* Changed the way the goal webhook is configured

# 1.8.2 (2024-07-03 13:50)

### Fixed

* Corretion in globall rabbitmq queue name
* Improvement in the use of mongodb database for credentials
* Fixed base64 in webhook for documentWithCaption
* Fixed Generate pairing code

# 1.8.1 (2024-06-08 21:32)

### Feature

* New method of saving sessions to a file using worker, made in partnership with [codechat](https://github.com/code-chat-br/whatsapp-api)

### Fixed

* Correction of variables breaking lines in typebot

### Fixed

* Correction of variables breaking lines in typebot

# 1.8.0 (2024-05-27 16:10)

### Feature

* Now in the manager, when logging in with the client's apikey, the listing only shows the instance corresponding to the provided apikey (only with MongoDB)
* New global mode for rabbitmq events
* Build in docker for linux/amd64, linux/arm64 platforms

### Fixed

* Correction in message formatting when generated by AI as markdown in typebot
* Security fix in fetch instance with client key when not connected to mongodb

# 1.7.5 (2024-05-21 08:50)

### Fixed

* Add merge_brazil_contacts function to solve nine digit in brazilian numbers
* Optimize ChatwootService method for updating contact
* Fix swagger auth
* Update aws sdk v3
* Fix getOpenConversationByContact and init queries error
* Method to mark chat as unread
* Added environment variable to manually select the WhatsApp web version for the baileys lib (optional)

# 1.7.4 (2024-04-28 09:46)

### Fixed

* Adjusts in proxy on fetchAgent
* Recovering messages lost with redis cache
* Log when init redis cache service
* Recovering messages lost with redis cache
* Chatwoot inbox name
* Update Baileys version

# 1.7.3 (2024-04-18 12:07)

### Fixed

* Revert fix audio encoding
* Recovering messages lost with redis cache
* Adjusts in redis for save instances
* Adjusts in proxy
* Revert pull request #523
* Added instance name on logs
* Added support for Spanish
* Fix error: invalid operator. The allowed operators for identifier are equal_to,not_equal_to in chatwoot

# 1.7.2 (2024-04-12 17:31)

### Feature

* Mobile connection via sms (test)

### Fixed

* Adjusts in redis
* Send global event in websocket
* Adjusts in proxy
* Fix audio encoding
* Fix conversation read on chatwoot version 3.7
* Fix when receiving/sending messages from whatsapp desktop with ephemeral messages enabled
* Changed returned sessions on typebot status change
* Reorganization of files and folders

# 1.7.1 (2024-04-03 10:19)

### Fixed

* Correction when sending files with captions on Whatsapp Business
* Correction in receiving messages with response on WhatsApp Business
* Correction when sending a reaction to a message on WhatsApp Business
* Correction of receiving reactions on WhatsApp business
* Removed mandatory description of rows from sendList
* Feature to collect message type in typebot

# 1.7.0 (2024-03-11 18:23)

### Feature

* Added update message endpoint
* Add translate capabilities to QRMessages in CW
* Join in Group by Invite Code
* Read messages from whatsapp in chatwoot
* Add support to use use redis in cacheservice
* Add support for labels
* Command to clearcache from chatwoot inbox
* Whatsapp Cloud API Oficial

### Fixed

* Proxy configuration improvements
* Correction in sending lists
* Adjust in webhook_base64
* Correction in typebot text formatting
* Correction in chatwoot text formatting and render list message
* Only use a axios request to get file mimetype if necessary
* When possible use the original file extension
* When receiving a file from whatsapp, use the original filename in chatwoot if possible
* Remove message ids cache in chatwoot to use chatwoot's api itself
* Adjusts the quoted message, now has contextInfo in the message Raw
* Collecting responses with text or numbers in Typebot
* Added sendList endpoint to swagger documentation
* Implemented a function to synchronize message deletions on WhatsApp, automatically reflecting in Chatwoot.
* Improvement on numbers validation
* Fix polls in message sending
* Sending status message
* Message 'connection successfully' spamming
* Invalidate the conversation cache if reopen_conversation is false and the conversation was resolved
* Fix looping when deleting a message in chatwoot
* When receiving a file from whatsapp, use the original filename in chatwoot if possible
* Correction in the sendList Function
* Implement contact upsert in messaging-history.set
* Improve proxy error handling
* Refactor fetching participants for group in WhatsApp service
* Fixed problem where the typebot final keyword did not work
* Typebot's wait now pauses the flow and composing is defined by the delay_message parameter in set typebot
* Composing over 20s now loops until finished

# 1.6.1 (2023-12-22 11:43)

### Fixed

* Fixed Lid Messages
* Fixed sending variables to typebot
* Fixed sending variables from typebot
* Correction sending s3/minio media to chatwoot and typebot
* Fixed the problem with typebot closing at the end of the flow, now this is optional with the TYPEBOT_KEEP_OPEN variable
* Fixed chatwoot Bold, Italic and Underline formatting using Regex
* Added the sign_delimiter property to the Chatwoot configuration, allowing you to set a different delimiter for the signature. Default when not defined \n
* Include instance Id field in the instance configuration
* Fixed the pairing code
* Adjusts in typebot
* Fix the problem when disconnecting the instance and connecting again using mongodb
* Options to disable docs and manager
* When deleting a message in whatsapp, delete the message in chatwoot too


# 1.6.0 (2023-12-12 17:24)

### Feature

* Added AWS SQS Integration
* Added support for new typebot API
* Added endpoint sendPresence
* New Instance Manager
* Added auto_create to the chatwoot set to create the inbox automatically or not
* Added reply, delete and message reaction in chatwoot v3.3.1

### Fixed

* Adjusts in proxy
* Adjusts in start session for Typebot
* Added mimetype field when sending media
* Ajusts in validations to messages.upsert
* Fixed messages not received: error handling when updating contact in chatwoot
* Fix workaround to manage param data as an array in mongodb
* Removed await from webhook when sending a message
* Update typebot.service.ts - element.underline change ~ for *
* Removed api restart on receiving an error
* Fixes in mongodb and chatwoot
* Adjusted return from queries in mongodb
* Added restart instance when update profile picture
* Correction of chatwoot functioning with admin flows
* Fixed problem that did not generate qrcode with the chatwoot_conversation_pending option enabled
* Fixed issue where CSAT opened a new ticket when reopen_conversation was disabled
* Fixed issue sending contact to Chatwoot via iOS

### Integrations

* Chatwoot: v3.3.1
* Typebot: v2.20.0

# 1.5.4 (2023-10-09 20:43)

### Fixed

* Baileys logger typing issue resolved
* Solved problem with duplicate messages in chatwoot

# 1.5.3 (2023-10-06 18:55)

### Feature

* Swagger documentation
* Added base 64 sending option via webhook

### Fixed

* Remove rabbitmq queues when delete instances
* Improvement in restart instance to completely redo the connection
* Update node version: v20
* Correction of messages sent by the api and typebot not appearing in chatwoot
* Adjustment to start typebot, added startSession parameter
* Chatwoot now receives messages sent via api and typebot
* Fixed problem with starting with an input in typebot
* Added check to ensure variables are not empty before executing foreach in start typebot

# 1.5.2 (2023-09-28 17:56)

### Fixed

* Fix chatwootSchema in chatwoot model to store reopen_conversation and conversation_pending options
* Problem resolved when sending files from minio to typebot
* Improvement in the "startTypebot" method to create persistent session when triggered
* New manager for Evo 1.5.2 - Set Typebot update
* Resolved problems when reading/querying instances

# 1.5.1 (2023-09-17 13:50)

### Feature

* Added listening_from_me option in Set Typebot
* Added variables options in Start Typebot
* Added webhooks for typebot events
* Added ChamaAI integration
* Added webhook to send errors
* Added support for messaging with ads on chatwoot

### Fixed

* Fix looping connection messages in chatwoot
* Improved performance of fetch instances

# 1.5.0 (2023-08-18 12:47)

### Feature

* New instance manager in /manager route
* Added extra files for chatwoot and appsmith
* Added Get Last Message and Archive for Chat
* Added env var QRCODE_COLOR
* Added websocket to send events
* Added rabbitmq to send events
* Added Typebot integration
* Added proxy endpoint
* Added send and date_time in webhook data

### Fixed

* Solved problem when disconnecting from the instance the instance was deleted
* Encoded spaces in chatwoot webhook
* Adjustment in the saving of contacts, saving the information of the number and Jid
* Update Dockerfile
* If you pass empty events in create instance and set webhook it is understood as all
* Fixed issue that did not output base64 averages
* Messages sent by the api now arrive in chatwoot

### Integrations

* Chatwoot: v2.18.0 - v3.0.0
* Typebot: v2.16.0
* Manager Evolution API

# 1.4.8 (2023-07-27 10:27)

### Fixed

* Fixed error return bug

# 1.4.7 (2023-07-27 08:47)

### Fixed

* Fixed error return bug
* Fixed problem of getting message when deleting message in chatwoot
* Change in error return pattern

# 1.4.6 (2023-07-26 17:54)

### Fixed

* Fixed bug of creating new inbox by chatwoot
* When conversation reopens is pending when conversation pending is true
* Added docker-compose file with dockerhub image

# 1.4.5 (2023-07-26 09:32)

### Fixed

* Fixed problems in localization template in chatwoot
* Fix mids going duplicated in chatwoot

# 1.4.4 (2023-07-25 15:24)

### Fixed

* Fixed chatwoot line wrap issue
* Solved receive location in chatwoot
* When requesting the pairing code, it also brings the qr code
* Option reopen_conversation in chatwoot endpoint
* Option conversation_pending in chatwoot endpoint

# 1.4.3 (2023-07-25 10:51)

### Fixed

* Adjusts in settings with options always_online, read_messages and read_status
* Fixed send webhook for event CALL
* Create instance with settings

# 1.4.2 (2023-07-24 20:52)

### Fixed

* Fixed validation is set settings
* Adjusts in group validations
* Ajusts in sticker message to chatwoot

# 1.4.1 (2023-07-24 18:28)

### Fixed

* Fixed reconnect with pairing code or qrcode
* Fixed problem in createJid

# 1.4.0 (2023-07-24 17:03)

### Features

* Added connection functionality via pairing code
* Added fetch profile endpoint in chat controller
* Created settings controller
* Added reject call and send text message when receiving a call
* Added setting to ignore group messages
* Added connection with pairing code in chatwoot with command /init:{NUMBER}
* Added encoding option in endpoint sendWhatsAppAudio

### Fixed

* Added link preview option in send text message
* Fixed problem with fileSha256 appearing when sending a sticker in chatwoot
* Fixed issue where it was not possible to open a conversation when sent at first by me on my cell phone in chatwoot
* Now it only updates the contact name if it is the same as the phone number in chatwoot
* Now accepts all chatwoot inbox templates
* Command to create new instances set to /new_instance:{NAME}:{NUMBER}
* Fix in chatwoot set, sign msg can now be disabled

### Integrations

* Chatwoot: v2.18.0 - v3.0.0 (Beta)

# 1.3.2 (2023-07-21 17:19)

### Fixed

* Fix in update settings that needed to restart after updated
* Correction in the use of the api with mongodb
* Adjustments to search endpoint for contacts, chats, messages and Status messages
* Now when deleting the instance, the data referring to it in mongodb is also deleted
* It is now validated if the instance name contains uppercase and special characters
* For compatibility reasons, container mode has been removed
* Added docker-compose files example

### Integrations

* Chatwoot: v2.18.0

# 1.3.1 (2023-07-20 07:48)

### Fixed

* Adjust in create store files

### Integrations

* Chatwoot: v2.18.0

# 1.3.0 (2023-07-19 11:33)

### Features

* Added messages.delete event
* Added restart instance endpoint
* Created automation for creating instances in the chatwoot bot with the command '#inbox_whatsapp:{INSTANCE_NAME}
* Change Baileys version to: 6.4.0
* Send contact in chatwoot
* Send contact array in chatwoot
* Added apiKey in webhook and serverUrl in fetchInstance if EXPOSE_IN_FETCH_INSTANCES: true
* Translation set to default (english) in chatwoot

### Fixed

* Fixed error to send message in large groups
* Docker files adjusted
* Fixed in the postman collection the webhookByEvent parameter by webhook_by_events
* Added validations in create instance
* Removed link preview endpoint, now it's done automatically from sending conventional text
* Added group membership validation before sending message to groups
* Adjusts in docker files
* Adjusts in returns in endpoints chatwoot and webhook
* Fixed ghost mentions in send text message
* Fixed bug that saved contacts from groups came without number in chatwoot
* Fixed problem to receive csat in chatwoot
* Fixed require fileName for document only in base64 for send media message
* Bug fix when sending mobile message change contact name to number in chatwoot
* Bug fix when connecting whatsapp does not send confirmation message
* Fixed quoted message with id or message directly
* Adjust in validation for mexican and argentine numbers
* Adjust in create store files

### Integrations

* Chatwoot: v2.18.0

# 1.2.2 (2023-07-15 09:36)

### Fixed

* Tweak in route "/" with version info
* Adjusts chatwoot version

### Integrations

* Chatwoot: v2.18.0

# 1.2.1 (2023-07-14 19:04)

### Fixed

* Adjusts in docker files
* Save picture url groups in chatwoot

# 1.2.0 (2023-07-14 15:28)

### Features

* Native integration with chatwoot
* Added returning or non-returning participants option in fetchAllGroups
* Added group integration to chatwoot
* Added automation on create instance to chatwoot
* Added verbose logs and format chatwoot service

### Fixed

* Adjusts in docker-compose files
* Adjusts in number validation for AR and MX numbers
* Adjusts in env files, removed save old_messages
* Fix when sending a message to a group I don't belong returns a bad request
* Fits the format on return from the fetchAllGroups endpoint
* Adjust in send document with caption from chatwoot
* Fixed message with undefind in chatwoot
* Changed message in path /
* Test duplicate message media in groups chatwoot
* Optimize send message from group with mentions
* Fixed name of the profile status in fetchInstances
* Fixed error 500 when logout in instance with status = close

# 1.1.5 (2023-07-12 07:17)

### Fixed

* Adjusts in temp folder
* Return with event send_message

# 1.1.4 (2023-07-08 11:01)

### Features

* Route to send status broadcast
* Added verbose logs
* Insert allContacts in payload of endpoint sendStatus

### Fixed

* Adjusted set in webhook to go empty when enabled false
* Adjust in store files
* Fixed the problem when do not save contacts when receive messages
* Changed owner of the jid for instanceName
* Create .env for installation in docker

# 1.1.3 (2023-07-06 11:43)

### Features

* Added configuration for Baileys log level in env
* Added audio to mp4 converter in optionally get Base64 From MediaMessage
* Added organization name in vcard
* Added email in vcard
* Added url in vcard
* Added verbose logs

### Fixed

* Added timestamp internally in urls to avoid caching
* Correction in decryption of poll votes
* Change in the way the api sent and saved the sent messages, now it goes in the messages.upsert event
* Fixed cash when sending stickers via url
* Improved how Redis works for instances
* Fixed problem when disconnecting the instance it removes the instance
* Fixed problem sending ack when preview is done by me
* Adjust in store files

# 1.1.2 (2023-06-28 13:43)

### Fixed

* Fixed baileys version in package.json
* Fixed problem that did not validate if the token passed in create instance already existed
* Fixed problem that does not delete instance files in server mode

# 1.1.1 (2023-06-28 10:27)

### Features

* Added group invitation sending
* Added webhook configuration per event in the individual instance registration

### Fixed

* Adjust dockerfile variables

# 1.1.0 (2023-06-21 11:17)

### Features

* Improved fetch instances endpoint, now it also fetch other instances even if they are not connected
* Added conversion of audios for sending recorded audio, now it is possible to send mp3 audios and not just ogg
* Route to fetch all groups that the connection is part of
* Route to fetch all privacy settings
* Route to update the privacy settings
* Route to update group subject
* Route to update group description
* Route to accept invite code
* Added configuration of events by webhook of instances
* Now the api key can be exposed in fetch instances if the EXPOSE_IN_FETCH_INSTANCES variable is set to true
* Added option to generate qrcode as soon as the instance is created
* The created instance token can now also be optionally defined manually in the creation endpoint
* Route to send Sticker

### Fixed

* Adjust dockerfile variables
* tweaks in docker-compose to pass variables
* Adjust the route getProfileBusiness to fetchProfileBusiness
* fix error after logout and try to get status or to connect again
* fix sending narrated audio on whatsapp android and ios
* fixed the problem of not disabling the global webhook by the variable
* Adjustment in the recording of temporary files and periodic cleaning
* Fix for container mode also work only with files
* Remove recording of old messages on sync

# 1.0.9 (2023-06-10)

### Fixed

* Adjust dockerfile variables

# 1.0.8 (2023-06-09)

### Features

* Added Docker compose file
* Added ChangeLog file

# 1.0.7 (2023-06-08)

### Features

* Ghost mention
* Mention in reply
* Profile photo change
* Profile name change
* Profile status change
* Sending a poll
* Creation of LinkPreview if message contains URL
* New webhooks system, which can be separated into a url per event
* Sending the local webhook url as destination in the webhook data for webhook redirection
* Startup modes, server or container
* Server Mode works normally as everyone is used to
* Container mode made to use one instance per container, when starting the application an instance is already created and the qrcode is generated and it starts sending webhook without having to call it manually, it only allows one instance at a time.
