# A phone in the browser

People open a page, sign in, and call and answer on the WhatsApp of an instance with their microphone. It is a small
service apart, in `tools/voip-browser-phone/`: YapYeti does not change, and whoever does not want it does not install it.

> **With the real WhatsApp, only one short outgoing call is verified**: it was answered on a mobile, with sound, and ended from
> the page. Incoming calls, muting, declining and long calls are tested with a real Chromium and a simulated WhatsApp,
> measuring the sound in both directions. Safari, Firefox and the page in a mobile are not verified. Make a test call before
> relying on it.

![The page while somebody calls, when nobody answered, while it waits, and on a call](images/browser-phone.webp)

- **The key of the instance never reaches the browser.** The service keeps it, and asks the API.
- **The browser only gives the microphone in `https`, or in `localhost`.** To use the phone from another computer or from a
  mobile you need [an address with HTTPS](#open-it-to-other-computers).
- **A browser of 2022 or later.** In Safari, 16 or later.
- **A call rings until somebody answers.** Nothing is picked up before a person presses the button.

## Set it up

You need Docker, an instance linked to WhatsApp, and `VOIP_ENABLED=true` in the `.env` of YapYeti. Without Docker, see
[below](#without-docker).

1. In the folder of YapYeti, make the `.env` of the phone:

   ```bash
   cd tools/voip-browser-phone &&
   { [ -f .env ] || install -m 600 .env.example .env; }
   ```

   If it shows an error, solve it before you go on: the next orders are for that folder. Fill in `YAPYETI_URL`, `INSTANCE`,
   `INSTANCE_KEY` with the key of that instance, and `CONNECTOR_TOKEN`, with `openssl rand -hex 24`.

2. Make a user. It asks for a password of 12 characters or more, and gives a line without it:

   ```bash
   docker build -t yapyeti-voip-phone . &&
   docker run --rm -it yapyeti-voip-phone node user.mjs ana
   ```

   Put the line in `PHONE_USERS`. For more people, separate the lines with commas. **Without users the phone does not start.**

3. Start it. **If YapYeti runs in Docker on this machine**, it has to be running already, and both share a network:

   ```bash
   ls docker-compose.override.example.yaml &&
   { [ -f docker-compose.override.yaml ] || cp docker-compose.override.example.yaml docker-compose.override.yaml; } &&
   docker compose up -d --build
   ```

   If you already had a `docker-compose.override.yaml` there, it is not replaced: add to it the lines of the example. The
   network is `yapyeti-connectors`; for another one, write its name in `.env` as `EVOLUTION_NETWORK`.

4. Let the instances use that connector. In the `.env` of YapYeti:

   ```bash
   VOIP_CONNECTOR_ALLOWED_HOSTS=yapyeti-voip-phone-phone-1:8099
   ```

   If you had others there, separate them with commas. Apply it with `docker compose up -d --wait` in the folder of YapYeti.

5. Point the instance at the phone, with its key. `sharePeer` is what lets the page show the name of the other person:

   ```bash
   curl -X POST http://localhost:8080/voip/settings/support \
     -H 'apikey: <instance key>' -H 'content-type: application/json' \
     -d '{"connector": {"url": "ws://yapyeti-voip-phone-phone-1:8099/call", "token": "<token>", "sharePeer": true}, "autoAnswer": false}'
   ```

6. Say who can be called, with the **global** key: until then, nobody can. See [Limits](README.md#limits).

   ```bash
   curl -X POST http://localhost:8080/voip/settings/support \
     -H 'apikey: <global key>' -H 'content-type: application/json' \
     -d '{"limits": {"allowedDestinations": ["15550100000"]}}'
   ```

   With `["*"]`, any number: whoever signs in can then call anyone from this WhatsApp, and calling strangers can make WhatsApp restrict
   the number. To change it later without the global key, see [below](#change-who-can-be-called).

7. Open `http://localhost:8100` on the same computer, and sign in.

### Change who can be called

It counts from the next call, and nothing has to start again. There are two ways:

- **From the panel**, if you have [the phone inside it](../web-panel.md#calls-inside-the-panel): an owner opens **Call settings** and
  chooses **Any number** or **Only these numbers**, with the list. Whoever runs the server has to allow it once:
  [step by step](../web-panel.md#who-can-be-called).
- **Through the API.** With the global key, as in step 6: that list replaces the one before. Or with the key of the instance, once the
  global key has allowed it:

  ```bash
  # Once, with the global key
  curl -X POST http://localhost:8080/voip/settings/support \
    -H 'apikey: <global key>' -H 'content-type: application/json' \
    -d '{"limits": {"instanceCanChange": true}}'

  # From then on, with the key of the instance. "*" is any number
  curl -X POST http://localhost:8080/voip/limits/support \
    -H 'apikey: <instance key>' -H 'content-type: application/json' -d '{"add": ["15550100001"]}'
  ```

  **Any program that has the key of that instance could then change it too.** This phone has it, and does not.

The page of the phone cannot change it: all its users are equal, and none of them manages it.

### Without Docker

With Node.js 22 or later, in `tools/voip-browser-phone`:

```bash
npm ci --omit=dev &&
node user.mjs ana
```

Then start it with `npm start` and the variables of `.env.example` in its environment, for example with
`node --env-file=.env phone.mjs`. `YAPYETI_URL` is `http://127.0.0.1:8080` by default, and the address of the connector is
`ws://127.0.0.1:8099/call`, with `127.0.0.1:8099` in `VOIP_CONNECTOR_ALLOWED_HOSTS`. `HOST`, `PORT` and `CONNECTOR_PORT`
change where it listens: by default, `127.0.0.1`, 8100 for the page and 8099 for the connector.

### Open it to other computers

Put a proxy with HTTPS in front of the port 8100, and only of that one: 8099 is for YapYeti. With
[Caddy](https://caddyserver.com), which gets the certificate by itself:

```text
phone.example.com {
    reverse_proxy 127.0.0.1:8100
}
```

In the `.env` of the phone, and then `docker compose up -d`:

```env
PHONE_URL=https://phone.example.com
TRUST_PROXY=true
```

- `PHONE_URL` has to be exactly the address that people open. From any other, the page cannot sign in.
- With another proxy, let the WebSocket of `/line` through, and add the address of whoever connects at the end of
  `X-Forwarded-For`, as Caddy and nginx (`$proxy_add_x_forwarded_for`) do.
- If the phone is on another machine than YapYeti, 8099 needs its own `wss://` address.

## What it does

| Moment | What happens |
|---|---|
| Somebody calls | It rings in every open page. The first who answers has the call, and the others stop ringing |
| Nobody answers | The phone linked to WhatsApp goes on ringing, as always. When it stops, the page says who called |
| Somebody presses "Decline" | The call is declined for everybody, also for the caller |
| Somebody calls from the page | The microphone goes first, so nobody is called by a person who cannot speak. After 60 seconds without an answer it is hung up (`RING_SECONDS`) |
| The tab is closed, or somebody signs out | The call is hung up at once |
| The network of the browser is cut | The call is hung up in about six seconds, and the page says so in about nine |
| The page is frozen: a phone that is locked, or a tab that the browser puts to sleep | The call is hung up after ten seconds without sound from the page |
| The service stops or dies | YapYeti hangs up |
| The link between the service and YapYeti is cut | The service asks the API to hang up, three times. If it cannot, or its whole machine went down, YapYeti may not notice, and the call can stay open until its longest duration: five minutes, or what `VOIP_MAX_CALL_SECONDS` says |

## What to know

- **Only for calls of this page.** While the instance uses this connector, a call that another program places with `bridge`, or
  that `autoAnswer` picks up, gets `503`: there would be nobody to speak on it. Leave `autoAnswer` off, or the calls keep
  ringing without being answered.
- **While it rings, the field and the keypad are hidden.** What was written is still there when it stops.
- **After a call its number stays written**, to call again. "Dial another number" deletes it and brings back the keypad. Signing
  out deletes it too, so whoever comes in next does not see it.
- **It is noticed that somebody calls in about a second**: the service asks the API each second, only while a page is open. The
  webhook of the instance is not touched.
- **With no page open, nobody hears it ring here.** The browser does not wake up a closed page.
- **One call at a time.** YapYeti allows one per instance (`maxConcurrentCalls`), and hangs up after five minutes
  (`VOIP_MAX_CALL_SECONDS`). It answers up to ten calls a day from the same person (`maxAnswersPerCaller`). All of it
  can be changed: see [Limits](README.md#limits).
- **All the users are equal**, and share the instance. For another instance, start a second phone with its own `.env`, ports and
  name of project.
- **Passwords.** Ten wrong ones from the same address, forty from the same IPv6 network, or fifty with the same name, stop that
  address, network or name for fifteen minutes. Whoever is already in goes on, and wrong passwords from elsewhere do not keep out whoever came in before from the
  same address. Behind a proxy without `TRUST_PROXY=true`, all the people share one address.
- **Each person has a limit**, however many times they sign in: ten pages open, and ten calls a minute (`CALLS_PER_MINUTE`),
  because WhatsApp can ban the numbers that call without a pause. The page says when there were too many. There are 200 pages
  at most among all.
- **A page that sends without end is cut**, with its call: more than 60 orders at once from the same person, or more sound than a
  voice has. So is one that does not read what it is sent. The calls of others go on.
- **Each connection makes one request at a time**, as browsers and proxies do. One that sends the next before the answer is cut,
  and so is one that asks without `Host`, with `Expect`, or with a body in pieces (`Transfer-Encoding`), of more than 4 KB, or
  where none is expected.
- **The password of each person is checked once at a time.** If two devices sign in as the same person in the same instant, one has
  to try again. Four passwords are checked at once among all: while four different people sign in, the next one has to try again,
  and whoever knows a name can delay that person some seconds.
- **Sessions last 12 hours** (`SESSION_HOURS`), and are in memory: when the service starts again, everybody signs in again. To take
  somebody out, take their line out of `PHONE_USERS` and start it again.
- **The number and the name are data of the other person.** Whoever signs in sees them. They are not in the log of the
  service, which does have the user who signs in. `sharePeer` only decides about the name and the number that go with the voice: the number of who calls comes from
  the API.
- **The name is what the other person wrote in their WhatsApp**, and nobody checks it. The page shows the number first.
- **Who calls can come without a number**, if WhatsApp does not confirm it.
- **Not here**: video, groups, recording, transfers, tones, waiting lines, and calls inside Chatwoot.

## If something fails

| What the page says | Where to look |
|---|---|
| The browser only gives the microphone in an address with https | Open it by `https`, or in `localhost` |
| YapYeti does not accept the key or the name of the instance | `INSTANCE` and `INSTANCE_KEY` |
| YapYeti does not answer | `YAPYETI_URL`. In Docker, `127.0.0.1` is the container of the phone |
| The instance has no voice connector | Step 5 |
| YapYeti does not reach this phone | The address of the connector, its token and `VOIP_CONNECTOR_ALLOWED_HOSTS`. In `docker compose logs`, `wrong token` or nothing at all says which |
| Calls to this number are not allowed | [Change who can be called](#change-who-can-be-called) |
| The phone does not start with `https` | `TRUST_PROXY` has to be `true` or `false` |
| The sign in never works, with the right password | `PHONE_URL` is not the address that is open |

For what happens between YapYeti and WhatsApp, see [When a call goes wrong](README.md#when-a-call-goes-wrong).
