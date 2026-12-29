# Voice calls with your own provider

Each instance can send its WhatsApp calls to its own voice provider: an AI agent, a PBX or anything else that speaks
the [voice connector protocol](connector-protocol.md). A connector is a WebSocket server that takes the audio of a call
and sends back what must be heard.

- [`tools/voip-connector-example`](../../tools/voip-connector-example): an echo in less than 100 lines, to start from.
- [`tools/voip-livekit-bridge`](../../tools/voip-livekit-bridge): a connector for LiveKit agents, which can also ask
  for a transfer. The one of 3.0.0 is verified with the real WhatsApp: an incoming call that the agent answers, an outgoing
  call, and a transfer asked for with the API. A transfer that the agent asks for, the reason of a failure in the log and
  the ping are not verified with a real LiveKit server.
- [A phone in the browser](browser-phone.md): people call and answer from a page, with their microphone. With the
  real WhatsApp, only a short outgoing call is verified.
- [Asterisk](asterisk.md): a PBX with its phones, or a SIP line. It can also
  [transfer the call to a phone](asterisk.md#transfer-a-call-to-a-phone). A line of a real provider is not verified.
- [Retell](retell.md): an agent of Retell, through Asterisk. Not verified with the real service.
- [Vapi](vapi.md): an agent of Vapi. Not verified with the real service.

Calls need a WhatsApp Web (Baileys) instance and `VOIP_ENABLED=true` in the `.env` of the server, which has to reach
WhatsApp over UDP, ports 3478 and 3480. If something does not work, see [When a call goes wrong](#when-a-call-goes-wrong).

## The routes

All of them are `POST`, with the key of the instance. `/docs` has every field.

| Route | What it does |
|---|---|
| `/voip/place/{instance}` | Calls `number`. Nobody can be called until [the limits](#limits) say so |
| `/voip/accept/{instance}`, `/voip/reject/{instance}` | Answers or declines the ringing `callId` |
| `/voip/hangup/{instance}` | Ends `callId` |
| `/voip/play/{instance}` | Plays `audio`, in base64, in `callId`. Not with a connector on the call |
| `/voip/transfer/{instance}` | [Hands the call over](#transfers) to somebody else |
| `/voip/status/{instance}` | One call, with `callId`, or the settings and the latest calls, with `{}` |
| `/voip/history/{instance}` | [All the calls](#call-history), also from before a restart |
| `/voip/recording/{instance}` | The [recording](#recordings) of a call that ended |
| `/voip/settings/{instance}` | Automatic answering, recording, connector and limits. What you leave out stays as it was |
| `/voip/limits/{instance}` | Who can be called, with the key of the instance, [if the global key allows it](#let-the-instance-change-who-can-be-called) |

`/voip/place` and `/voip/accept` also take `record`, `audio`, `bridge` and `maxDurationSeconds` (5 to 3600).

## Try it

You need an instance linked to WhatsApp, called `support` here, and a **second phone** of yours with WhatsApp: write its number
where it says `15550100000`. You will hear yourself one second later.

Where it says `<token>`, `<instance key>` or `<global key>`, write yours in place of all of it, also of the `<` and the `>`. The key
of the instance is the `hash` that `instance/create` gave. The global one is `AUTHENTICATION_API_KEY`, in `.env`.

1. Make a token, and use the same one in the steps 2 and 4:

   ```bash
   openssl rand -hex 24
   ```

2. Start the example connector.

   **If YapYeti runs in Docker**, in its folder and with YapYeti already running, which creates the network. It stays in this
   terminal, so open another one for the rest:

   ```bash
   docker run --rm --name voice-echo --network yapyeti-connectors \
     -v "$PWD/tools/voip-connector-example:/source:ro" -e HOST=0.0.0.0 -e CONNECTOR_TOKEN=<token> \
     node:24-alpine sh -c 'cp -r /source /app && cd /app && npm install && npm start'
   ```

   **If it runs without Docker**:

   ```bash
   cd tools/voip-connector-example &&
   npm install &&
   CONNECTOR_TOKEN=<token> npm start
   ```

3. Turn on the calls in the `.env` of YapYeti, and let the instances use that connector:

   ```bash
   VOIP_ENABLED=true
   VOIP_CONNECTOR_ALLOWED_HOSTS=voice-echo:8096
   ```

   Without Docker it is `127.0.0.1:8096`. Apply it with `docker compose up -d --wait`, or start YapYeti again. Before you go on,
   `state` has to be `open` again in `GET /instance/connectionState/support`.

4. Point the instance at the connector. The key of the instance is enough. Without Docker, the address is
   `ws://127.0.0.1:8096/`:

   ```bash
   curl -X POST http://localhost:8080/voip/settings/support \
     -H 'apikey: <instance key>' -H 'content-type: application/json' \
     -d '{"connector": {"url": "ws://voice-echo:8096/", "token": "<token>"}}'
   ```

5. Say who can be called. This needs the **global** key:

   ```bash
   curl -X POST http://localhost:8080/voip/settings/support \
     -H 'apikey: <global key>' -H 'content-type: application/json' \
     -d '{"limits": {"allowedDestinations": ["15550100000"]}}'
   ```

6. Call:

   ```bash
   curl -X POST http://localhost:8080/voip/place/support \
     -H 'apikey: <instance key>' -H 'content-type: application/json' \
     -d '{"number": "15550100000", "bridge": true}'
   ```

When you change to another connector, remember that the one of the instance is used before the one of the server. To clear it,
send `{"connector": {"url": ""}}`.

## Answer the calls you receive

**`bridge` alone answers nothing.** Automatic answering is off until you turn it on.

```bash
curl -X POST http://localhost:8080/voip/settings/support \
  -H 'apikey: <instance key>' -H 'content-type: application/json' \
  -d '{"autoAnswer": true, "autoAnswerMode": "list", "autoAnswerNumbers": ["15550100000"], "bridge": true}'
```

`bridge` needs a connector already set, for the instance or for the server: without it the answer is `400`.

| Field | Meaning |
|---|---|
| `autoAnswer` | `false` by default |
| `autoAnswerMode` | `list`, the default, only answers the numbers of `autoAnswerNumbers`. `all` answers **anybody**, and with a provider that charges, anybody can make you pay |
| `autoAnswerNumbers` | Up to 100, with the country code and only digits. In `list` it cannot be empty. Only the number that WhatsApp has confirmed counts, not the one that the call says. **Write each number as WhatsApp writes it**: in Brazil, Mexico and Argentina it can have one digit less. Unlike in `allowedDestinations`, the other form does not match. After a call from that person, `peerNumber` in the [history](#call-history) has the right form |
| `autoAnswerDelayMs` | How long it rings before it is answered: `15000` by default, from `0` to `30000` |
| `bridge` | Who answers is the connector |
| `audio` | A clip in base64 that is played when it answers, if there is no connector |
| `record` | [Records](#recordings) the calls that are answered automatically |

- Groups are not answered. Nor are the calls of somebody who has already been answered three times in the last hour, or of
  somebody who is not in the list: they **keep ringing**. If it is because of the list, the log says so with the name of
  `autoAnswerNumbers`.
- An answer that fails because the caller hung up counts as one of the three. One that fails because of the connector or the
  database does not.
- If `rejectCall` is on in `/settings/set` and `autoAnswer` is off, the call is declined at once.
- The settings and the count stay in the database, also after a restart.

**To answer from your own program**, take the `callId` of the event `CALL`, in the webhook, whose `data.event` is
`voip.incoming`, or ask for it with `POST /voip/status/support` and `{}`. Send it to `/voip/accept` while it rings:

```bash
curl -X POST http://localhost:8080/voip/accept/support \
  -H 'apikey: <instance key>' -H 'content-type: application/json' \
  -d '{"callId": "<call>", "bridge": true}'
```

## The connector of an instance

`connector` in `POST /voip/settings/{instance}`:

| Field | Meaning |
|---|---|
| `url` | `wss://` address of the connector. `""` goes back to the connector of the server |
| `token` | Sent as `Authorization: Bearer <token>`. `""` clears it |
| `sharePeer` | Tell the connector the number and the name of the other person. Off by default |

Fields you leave out stay as they are, except that a new `url` clears the saved token: send both together.

An instance without its own `url` uses the connector of the server, `VOIP_BRIDGE_URL` and `VOIP_BRIDGE_TOKEN`. The token
of the server is never sent to the connector of an instance.

The API never returns the token or the query of the URL. It says where the connector comes from (`instance`, `server`
or `none`) and if there is a token (`tokenSet`). The token is stored as it is in the `VoipSetting` table, so protect
the database and its backups.

### Connectors on the internal network

An instance can only use public `wss://` addresses, so that its key does not give access to the network of the server.
If the connector runs next to YapYeti, the operator allows its host:

```env
VOIP_CONNECTOR_ALLOWED_HOSTS=voice-connector:8096,10.0.0.5
```

- An entry is a host, for any port, or `host:port`. Prefer `host:port`.
- In Docker Compose the host is the name of the service. Both must share a network, and the connector must listen on
  `0.0.0.0`: `ws://voice-connector:8096/`.
- These hosts can use `ws://`.
- Every instance of the server can use them, so the connector must check its token.

`VOIP_BRIDGE_URL` is set by the operator and needs no permission.
`OUTBOUND_ALLOW_PRIVATE_NETWORK=true` opens the whole internal network, also for connectors.

### When the connector does not answer

YapYeti opens the connector before it answers or dials. If it does not open in time, an incoming call is not
answered and keeps ringing, and an outgoing call is not dialled: the request gets `503`.

## Limits

Calls cost money, and whoever has the key of an instance can place them. The limits start closed and only the
**global** key can change them (with an instance key, `401`), unless it [lets the instance](#let-the-instance-change-who-can-be-called)
change some. `limits` in `POST /voip/settings/{instance}`:

| Field | Default | Meaning |
|---|---|---|
| `allowedDestinations` | `[]` | Who can be called. Empty is nobody |
| `maxConcurrentCalls` | `1` | Calls at the same time |
| `maxCallsPerDay` | `50` | Calls placed in the last 24 hours |
| `maxAnswersPerDay` | `50` | Calls answered in the last 24 hours |
| `maxAnswersPerCaller` | `10` | Of those, the ones from the same person |
| `maxCallSeconds` | `VOIP_MAX_CALL_SECONDS` | Longest call. It cannot go over that variable |
| `instanceCanChange` | `false` | Whether the key of the instance can change who can be called, and the calls at the same time |
| `instanceMaxConcurrentCalls` | What `maxConcurrentCalls` is when the permission is given | With that permission, the most that it can put in `maxConcurrentCalls`. With the global key, to lower it also lowers `maxConcurrentCalls`, and a `maxConcurrentCalls` below it becomes the most, also if it is the value that was there |

`allowedDestinations` takes full numbers (`15550100000`), prefixes (`1555*`) or `*` for anyone, always with the country
code and digits only. A list replaces the one before. Numbers are compared as WhatsApp writes them. In a few countries
(Brazil, Mexico, Argentina) that can drop a digit: a full number works either way, a prefix has to match the short one.

Placed and answered calls have separate counts, so nobody can use up your outgoing calls by calling you. Calls
answered on the phone itself do not count. Automatic answering also stops at three answers per person and hour.

These limits belong to the `/voip` routes. Two other ways to call do not use them:

- `/call/offer`, which only makes a phone ring.
- Wavoip (`wavoipToken` in `/settings/set`): the calls are placed from the Wavoip account, without these limits and
  even with `VOIP_ENABLED=false`. That is why only the **global** key can turn it on or change its token. The key of
  the instance can turn it off, from the next connection on. Sending the token that is already saved changes nothing,
  and neither the answer nor `/settings/find` shows it. Instances that already had it keep it after updating.

The refusal starts with the name of the limit:

| Status | Limit |
|---|---|
| `403` | `allowedDestinations` |
| `429` | `maxConcurrentCalls` |
| `429` with `Retry-After` | `maxCallsPerDay`, `maxAnswersPerDay` or `maxAnswersPerCaller` |
| `429` | `maxTotalCalls`: the whole server is full (`VOIP_MAX_CONCURRENT_CALLS`) |

```json
{
  "status": 403,
  "error": "Forbidden",
  "response": {
    "message": "allowedDestinations: calls to the number ending in 0002 are not allowed on this instance"
  }
}
```

### Let the instance change who can be called

With `{"limits": {"instanceCanChange": true}}` and the global key, the key of the instance can use
`POST /voip/limits/{instance}`, and so can [the panel](../web-panel.md#who-can-be-called) and any other program that has that key:

| Field | Meaning |
|---|---|
| `add` | Entries to put in `allowedDestinations`. `["*"]` is anyone, and the rest of the list stays |
| `remove` | Entries to take off. `["*"]` goes back to the list |
| `maxConcurrentCalls` | Calls at the same time, up to `instanceMaxConcurrentCalls` |

```bash
curl -X POST http://localhost:8080/voip/limits/support \
  -H 'apikey: <instance key>' -H 'content-type: application/json' -d '{"add": ["15550100001"]}'
```

It takes nothing else: neither the permission nor another limit. Without the permission it answers `403` with `instanceCanChange`,
over the most `403` with `maxConcurrentCalls`, and with more than 1000 entries `400`. It counts from the next call. Each change is in the
log, with only the last digits of a number.

If you go back to an earlier version, who can be called stays as it was chosen, and only the global key can change it again. The
permission and `instanceMaxConcurrentCalls` are not lost: they count once more when you update, also if you lowered
`maxConcurrentCalls` in the meantime. To take the permission away for good, do it before you go back.

## Transfers

A call that is up can be handed over to somebody else:

```bash
curl -X POST http://localhost:8080/voip/transfer/support \
  -H 'apikey: <instance key>' -H 'content-type: application/json' \
  -d '{"callId": "<call>", "target": {"type": "phone", "number": "15550100001"}}'
```

Whoever does not have the `callId` can send `sessionId`, the id of the call for its connector. A connector asks for the
same with a [`transfer`](connector-protocol.md#from-the-connector-to-yapyeti) message.

The answer, `{"callId": "...", "transferId": "api-...", "status": "accepted"}`, says that the transfer is allowed. Until
the other person answers, the caller goes on with whoever was speaking. If they do not answer, nothing changes. Once
they do, there is no way back: when one of the two hangs up, the call ends for both.

- **To another WhatsApp**: the instance calls them while the first call goes on. They have 30 seconds to pick up. Then
  the connector leaves, if there was one, and both people hear each other. It is two calls at once on the same account.
  Verified with the real WhatsApp in 3.0.0.
- **To a phone**: it is dialled by the connector, on its own line, if it [knows how to](connector-protocol.md#dialling-a-phone).
  Without a connector on the call the request gets `503`.

How it goes is in `transfer` of `/voip/status` and in the `CALL` event, as `voip.transfer`: `status` (`accepted`,
`in_progress`, `completed` or `failed`) and `reason` (`declined`, `busy`, `no_answer`, `unavailable`, `not_allowed` or
`abandoned`, when the call ended first). `legCallId` is the call to the other WhatsApp, which also has its own notices and
says `transferOf`. Once `completed`, hanging up either of the two ends both; before, hanging up the second only ends the
transfer. WhatsApp does not always say that somebody is busy: then the
reason is `no_answer`.

**Nobody can take a transfer until they are in the list**, which only the **global** key can change. In `limits`:

| Field | Default | Meaning |
|---|---|---|
| `transferDestinations` | `[]` | Up to 50 `{"type": "phone", "number": "15550100001"}`. Only full numbers: no prefixes and no `*`. The `type` has to be the same as in the transfer: for another WhatsApp, `{"type": "whatsapp", "number": "15550100001"}` |
| `maxTransfersPerDay` | `20` | Transfers in the last 24 hours |
| `maxTransfersPerCaller` | `3` | Of those, the ones of calls with the same person |

- `allowedDestinations` says who can be called, and does not count here. Nor do transfers count as placed calls.
- A call allows two requests, also counting those that are refused, and a transfer to somebody who is already on it is
  refused.
- `/voip/play` answers `409` on the call to the other WhatsApp, and on the first one once the transfer is `completed`: two
  people are speaking.
- A transfer does not make the call longer: `maxCallSeconds` counts from the start, with the time spent with the agent.
- The call to another WhatsApp takes room in the whole server (`VOIP_MAX_CONCURRENT_CALLS`), but not in
  `maxConcurrentCalls`.
- If the call is recorded, tell whoever takes it: with a connector they are recorded too, in the same file. Without one,
  only the first person is.
- An agent should choose between names that you turn into numbers. Never give it the key of the instance, which can place
  calls.
- YapYeti cannot limit what a provider dials by itself, such as the transfers of Vapi or Retell. Limit it there too.

| Status | Why |
|---|---|
| `400` | The call is not up, or it is a group call |
| `403` | `transferDestinations` |
| `404` | There is no such call |
| `409` | It is being transferred, or already was |
| `429` | `maxTransfersPerCall`, `maxTransfersPerDay`, `maxTransfersPerCaller` or `maxTotalCalls` |
| `503` | There is no connector to dial the phone |

## Recordings

**Tell the people on the call that it is recorded, and get the permission that the law that applies to you asks for.** YapYeti
gives no notice by itself, and it is off by default.

- **With a connector, the `audio` clip is not played**: your agent has to give the notice, and the recording is already running
  while it does.
- `record` in `/voip/settings` is only for the calls that are answered automatically. `/voip/place` and `/voip/accept` need their
  own `"record": true`.

With `"record": true` a call is saved as a WAV file in `VOIP_RECORDINGS_DIR/<instance id>/`. `POST
/voip/recording/{instance}` returns it by `callId`, also after a restart. If a `callId` is repeated, only
the last call with it counts: for the others, send the `id` that the [history](#call-history) gives to each call. The file comes
as text, in `base64`:

```bash
curl -s -X POST http://localhost:8080/voip/recording/support \
  -H 'apikey: <instance key>' -H 'content-type: application/json' -d '{"callId": "<call>"}' \
  | sed -n 's/.*"base64":"\([^"]*\)".*/\1/p' | base64 -d > call.wav
```

- **With `docker-compose.yaml`** they are kept in the volume `evolution_recordings`, mounted at `/evolution/recordings`.
  If you set another `VOIP_RECORDINGS_DIR` in `.env`, mount a volume there that the user `node` can write to.
- **With another container of this image**, mount a volume at `/evolution/recordings`, or they are lost with it. If you
  give it a copy of `.env.example`, set `VOIP_RECORDINGS_DIR=/evolution/recordings` there or remove the line: left empty,
  recordings go to the temporary folder.
- **Without Docker**, set `VOIP_RECORDINGS_DIR`: the default is the temporary folder of the system.

If you recorded calls in Docker with a version before 3.0.0, read its notes in the [CHANGELOG](../../CHANGELOG.md#upgrade-notes)
before you update: they can be in the temporary folder of the container.

- **Recordings are kept until the instance is deleted**, and then all of them are deleted. If the disk does
  not allow it the API still answers `SUCCESS`, but the log says so and the instance stays in the database: delete it
  again, after a restart if the API says that it does not exist. They take about 2 MB per minute, so watch the disk.
- `VOIP_RECORDING_RETENTION_DAYS` deletes those older than that many days, when the server starts and once a day. It
  also applies to the ones already on disk.
- When it starts, the server logs how many there are and what will happen to them. It also
  reports the folders that are not from its instances and leaves them as they are. They can be from instances deleted
  before this version or, if several servers share the folder, from another server: check before you delete them.
- To use another disk, make `VOIP_RECORDINGS_DIR` itself a link or a mount. The folder of an instance cannot be a link:
  nothing is recorded, read or deleted through it, and the instance cannot be deleted until the link is gone.
- If the disk fails during a call, what was written is kept and the `recording` of `/voip/status` says
  `"partial": true`.

When the server stops, it hangs up, saves the recordings and delivers the `voip.ended` notices. It waits 5 seconds at
most, so a receiver that takes longer misses the notice. A call that was still being placed may keep ringing.

## Call history

`/voip/status` only remembers the last 50 calls that ended, until the server stops. The history keeps every call in the
database, also the ones in progress:

```bash
curl -X POST http://localhost:8080/voip/history/support \
  -H 'apikey: <instance key>' -H 'content-type: application/json' \
  -d '{"direction": "incoming", "since": "2026-01-01T00:00:00Z", "limit": 20}'
```

It gives the newest first. All the fields are optional: `direction` (`incoming` or `outgoing`), `since` and `until` (when
the call started, both included) and `limit` (50 by default, 100 at most). For the next page, send the `nextCursor` of the
answer as `cursor`, with the same filters. On the last one it is `null`.

| Field | Meaning |
|---|---|
| `id` | The call in the history. The `callId` of an incoming call is chosen by whoever calls, and can be repeated |
| `peer`, `peerNumber` | The other person as WhatsApp names them, and their phone number if WhatsApp confirmed it |
| `ownNumber` | The number that the instance had |
| `createdAt`, `activeAt`, `endedAt` | When it started, was answered and ended |
| `durationMs` | From `activeAt` to `endedAt`. `0` if nobody answered, `null` if it has no `endedAt` |
| `status`, `endReason`, `error` | How it ended, as in `/voip/status` |
| `recording` | If it can be downloaded now, with its `bytes` and `durationMs`. Send the `id` to `/voip/recording` |
| `transfer` | The last transfer that was asked for: to whom, and how it went |
| `transferOfId` | This call was placed to take the one with that `id` |

- **Calls in progress** have the `status` of this moment, and no `endedAt`.
- **Calls that this server did not see** are there too, if WhatsApp tells of them when it connects: missed or answered on
  another phone while it was off. `answeredElsewhere` with the reason `rejected` was declined there. WhatsApp only gives
  one time for them, which is when they stopped ringing: it is their `createdAt` and their `endedAt`, and what `since` and
  `until` look at.
- **`interrupted`** is a call whose end is not in the database, and that is no longer in progress: the server stopped at
  once during it, or before it could save how it ended. Its `endedAt` and `durationMs` are `null`. Its recording, if there
  was one, can be heard.
- If a call was still ringing when the server or its connection stopped, and WhatsApp tells later how it ended, it is
  corrected.
- A transfer to another WhatsApp is two calls, and both are there. A transfer to a phone is one: the phone is in `transfer`.
- A call never waits for the database. If it fails or does not answer, what is not saved is tried again until it is, and
  once more when the server stops. Up to 1000 calls of each instance wait: beyond that the oldest is lost, and the log says so without its
  data.
- Calls that could not even be placed, and those of `/call/offer` and Wavoip, are not there. Nor are those from before
  this version.

**These are personal data: numbers and hours, kept until you delete the instance** or for the days that you set. What is kept of each call is what the table says, also when `sharePeer` is off: that only
decides what the connector is told. Whoever has the key of the instance can read it. It is deleted with the instance, as
its messages are, or after `VOIP_HISTORY_RETENTION_DAYS`, looked at when the server starts and once a day. Recordings
have their own limit, `VOIP_RECORDING_RETENTION_DAYS`: set both.

## Variables

| Variable | Default | Meaning |
|---|---|---|
| `VOIP_BRIDGE_URL`, `VOIP_BRIDGE_TOKEN` | | Connector for the instances without their own |
| `VOIP_BRIDGE_CONNECT_TIMEOUT_MS` | `5000` | How long a connector has to open, from 500 to 15000 |
| `VOIP_BRIDGE_CUSHION_MS` | `0` | Fixed delay that hides stalls. `0` adapts it: see [The voice of the agent](#the-voice-of-the-agent) |
| `VOIP_CONNECTOR_ALLOWED_HOSTS` | | Internal hosts that instances can use, separated by commas |
| `VOIP_MAX_CONCURRENT_CALLS` | `10` | Calls at the same time on the whole server |
| `VOIP_MAX_CALL_SECONDS` | `300` | Longest call |
| `VOIP_RECORDINGS_DIR` | temporary folder; in Docker, `/evolution/recordings` | Where recordings are saved |
| `VOIP_RECORDING_RETENTION_DAYS` | `0` | Days a recording is kept. `0` keeps it until the instance is deleted |
| `VOIP_HISTORY_RETENTION_DAYS` | `0` | Days a call is kept in the history. `0` keeps it until the instance is deleted |

### The voice of the agent

YapYeti plays the voice of the connector with a small delay that hides the stalls of the connection, and that changes by itself up
to about a second. `VOIP_BRIDGE_CUSHION_MS`, up to 2000, sets one instead: stalls shorter than it, less 60 ms, are not heard, and
every reply is heard that much later. After a call, `bridge.agentVoice` in `/voip/status` says how it went:

| Field | Meaning |
|---|---|
| `cushionMs` | The delay that was set |
| `stalls` | Times that nothing came for 200 ms or more |
| `coveredStalls` | Those that came while the agent spoke and were not heard |
| `cuts` | Times that the person heard the agent stop in the middle of a sentence. It does not see stalls between YapYeti and WhatsApp |
| `maxDelayMs` | The longest that the voice waited |
| `lostBytes` | Voice thrown away for being more than three seconds late |
| `interruptedBytes` | Old voice thrown away because the person interrupted |

## When a call goes wrong

Start with `POST /voip/status/{instance}` and `{}`, which gives the settings and the latest calls, and with the log of the API.

| What happens | Where to look |
|---|---|
| Every route answers `400`, or `status` has `enabled` or `connected` in `false` | `VOIP_ENABLED=true` is missing or was not applied, or the instance is not linked |
| `403` with `allowedDestinations` | The number is not in the [limits](#limits) |
| `503` when you place a call | The connector did not open. In Docker, `127.0.0.1` is the container of YapYeti: use the name of the other one. Check the token and that both share a network |
| It rings and nobody answers | `settings.autoAnswer` has to be `true`, and the number has to be in the list. See [Answer the calls you receive](#answer-the-calls-you-receive) |
| Another agent answers | `settings.connector.source` says whose connector is used: the one of the `instance` goes before the one of the `server` |
| It is answered and nobody hears anything | In the call, `bridge.sentBytes` is what went to the connector and `bridge.receivedBytes` what came from it. If the second is `0`, the connector says nothing |
| Only one side hears | The same two numbers say which half is missing. With a SIP line, the voice ports are usually not forwarded: see [Asterisk](asterisk.md#open-it-to-your-network) |
| No sound in any call, also without a connector | The server cannot reach WhatsApp over UDP, ports 3478 and 3480 |
| It ends by itself | `endReason` says who hung up, and `bridge.closed` why the connector left. At five minutes it is `VOIP_MAX_CALL_SECONDS` |
| It ends after 15 seconds, with LiveKit | No agent joined the room: `docker logs voip-livekit` says `no agent after 15 s` |
| The voice is cut | See [The voice of the agent](#the-voice-of-the-agent). With Asterisk, look at `dropped` in the log of the connector |

## If you already place calls

After updating, **outgoing calls are refused with `403`** until you open them. To get them back:

1. Apply the database migration (`npm run db:deploy`; the Docker image does it when it starts).
2. For each instance that calls, send `limits.allowedDestinations` with the global key, as in step 5 of [Try it](#try-it).
3. If an instance has more than one call at a time, or places or answers more than 50 a day, raise
   `maxConcurrentCalls`, `maxCallsPerDay` and `maxAnswersPerDay`. If the same number, such as a PBX or a regular
   customer, is answered more than 10 times a day, raise `maxAnswersPerCaller` too.
4. If your connector sends the greeting as soon as the socket opens, nothing breaks, but see
   [connectors that only use binary](connector-protocol.md#connectors-that-only-use-binary): the socket now opens
   before the call is answered.

A connector that is down used to leave the caller in silence. Now the call is not answered.

## What it does not do

- **Transfers to a phone with the other examples**: they need a connector that dials, and only [Asterisk](asterisk.md#transfer-a-call-to-a-phone) does.
- **More than two people**: no conferences, music while waiting, or queues.
- **Tones (DTMF)**: the calling library has none.
- **The proxy of the instance**: the sound goes by UDP straight from the server to WhatsApp, which sees the address of the server.
  An HTTP or SOCKS proxy does not carry it: only the signalling goes through the proxy. If WhatsApp must not see that address, do
  not place or answer calls from that instance. What else goes without it is in [With a proxy](../../README.md#with-a-proxy).
