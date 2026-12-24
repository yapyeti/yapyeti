# WhatsApp calls in an Asterisk PBX

`tools/voip-asterisk-connector/` has a connector and a small Asterisk 22, ready to start. A WhatsApp call can ring a SIP
phone, go to a phone number through your SIP line, or reach a [Retell agent](retell.md). Once it is up, it can be
[handed over to a phone](#transfer-a-call-to-a-phone). It speaks version 1 of the
[connector protocol](connector-protocol.md).

Tested with a real Asterisk 22.9, a command line SIP phone and a **simulated WhatsApp**: the voice was measured in both
directions. The SIP line and the transfers were tested against a simulated provider: **not verified with a real phone line**.

## Set it up

You need Docker.

1. In the folder of YapYeti, make the `.env` of the connector:

   ```bash
   cd tools/voip-asterisk-connector &&
   { [ -f .env ] || install -m 600 .env.example .env; }
   ```

   If it shows an error, solve it before you go on: the next orders are for that folder. Fill in its three secrets,
   `CONNECTOR_TOKEN`, `ASTERISK_PASSWORD` and `EXTENSION_PASSWORD`, each one with `openssl rand -hex 24`.

2. Start it:

   ```bash
   docker compose up -d --build
   ```

3. Register a SIP phone: server `127.0.0.1`, user `100`, password `EXTENSION_PASSWORD`. For a phone on another device,
   see [Open it to your network](#open-it-to-your-network).

4. Point YapYeti to it. Write this in the `.env` of YapYeti:

   ```bash
   VOIP_ENABLED=true
   VOIP_BRIDGE_URL=ws://127.0.0.1:8097/call
   VOIP_BRIDGE_TOKEN=the same as CONNECTOR_TOKEN
   ```

   With Docker, use the address [below](#if-yapyeti-runs-in-docker) and apply it with `docker compose up -d` in the folder of
   YapYeti: `docker compose restart` does not read `.env` again. Without Docker, start YapYeti again.

   **If the instance has a connector of its own**, such as the echo of [Try it](README.md#try-it), that one goes on being used.
   Clear it with `POST /voip/settings/{instance}` and `{ "connector": { "url": "" } }`.

5. Say who can be called, with the global key: `POST /voip/settings/{instance}` and
   `{ "limits": { "allowedDestinations": ["15550100000"] } }`. Until then, nobody can. See
   [Limits](README.md#limits).

6. Place a call with `POST /voip/place/{instance}` and `{ "number": "...", "bridge": true }`. When the person answers
   on WhatsApp, the phone rings.

7. For the calls you receive, see [Answer the calls you receive](README.md#answer-the-calls-you-receive): until you turn it
   on, nobody answers them.

To use the connector in one instance only, see [The connector of an instance](README.md#the-connector-of-an-instance).

### If YapYeti runs in Docker

`127.0.0.1` is its own container, so both have to share a network. With YapYeti already
running, which creates that network, do this in the folder of the connector:

```bash
ls docker-compose.override.example.yaml &&
{ [ -f docker-compose.override.yaml ] || cp docker-compose.override.example.yaml docker-compose.override.yaml; } &&
docker compose up -d
```

If you already had a `docker-compose.override.yaml` there, it is not replaced: add to it the lines of the example.

It joins `yapyeti-connectors`, a network of the `docker-compose.yaml` of YapYeti without the database or Redis. For another
one, write its name in `.env` as `EVOLUTION_NETWORK`. The address for `VOIP_BRIDGE_URL` is then
`ws://yapyeti-voip-asterisk-connector-1:8097/call`. When you change the address of a connector, change it also in the instances
that have it as their own and in `VOIP_CONNECTOR_ALLOWED_HOSTS`, if you use them.

### On different machines

Put a proxy with TLS in front and use `wss://`.

## What happens in a call

1. The connector leaves a channel waiting in Asterisk, unanswered. If Asterisk is not ready, WhatsApp does not answer.
2. When the WhatsApp call is answered, the channel enters the dialplan and `WHATSAPP_ROUTE` rings.
3. While it rings, the person on WhatsApp hears the ringing tone.
4. When one side hangs up, so does the other.

An incoming WhatsApp call is therefore answered **before** somebody picks up the phone. If nobody does in 60 seconds, it
is hung up. If the instance shares the number of the other person (`connector.sharePeer`), the phone shows it.

## Call phone numbers

Nothing can be dialled until you fill in the SIP line of your provider, which charges for the calls:

```bash
TRUNK_HOST=sip.example.com
TRUNK_USER=...
TRUNK_PASSWORD=...
TRUNK_CALLER_ID=+15550100000
TRUNK_ALLOWED=15550100001 _34911XXXXXX
```

`TRUNK_ALLOWED` is the list of what can be dialled, by the phone too. `X` is any digit, and only after a leading `_`.
Patterns have a fixed length and start with the country (after `00` or `011`, if your provider wants them), so a leaked
password cannot call everywhere. Make them as narrow as you can: a whole country, such as `_34XXXXXXXXX`, includes its
premium-rate numbers. To send WhatsApp calls to one of those numbers, write it in `WHATSAPP_ROUTE`.

The provider gets `TRUNK_CALLER_ID` in `P-Asserted-Identity`, and never the number of the person on WhatsApp. What is
shown to whoever picks up is up to the provider: many only accept numbers of your account.

Asterisk ends a call through this line after one hour, and YapYeti ends those of WhatsApp much earlier: see
[What to know](#what-to-know). Calls do not come in through this line.

**The line is used without registering.** This Asterisk sends no `REGISTER`: your provider has to take calls with the user and
password of each call, or by your IP address. If it asks for registration, use
[an Asterisk of your own](#use-the-asterisk-you-already-have).

Apply it with `docker compose up -d --build`. When you update from an earlier version, `--build` is what brings the new
code. Asterisk starts again: the calls that are up are cut, and the phones take a while to register.
It does not start with a pattern that leaves the country open, such as `_XXXXXXXXX`, `_9XXXXXXXX` or `_00XXXXXXXXXXX`,
even if it did before: its log names `TRUNK_ALLOWED`. Write the country, as in `_34911XXXXXX` or `_0034911XXXXXX`.

Then read [Open it to your network](#open-it-to-your-network): the provider has to reach the voice ports.

## Transfer a call to a phone

> **Not verified with a real phone line**, only with a simulated provider.

The person on WhatsApp goes on with whoever was speaking while the phone rings. When it is answered, that one leaves and
the two people hear each other. If nobody answers, nothing changes for them.

1. Fill in the SIP line as above, and apply it with `docker compose up -d --build`. The number has to be in
   `TRUNK_ALLOWED`, with the country code and without `+`. **Transfers always dial the number without `00` or `011`**: if your
   patterns have them, add one without the prefix too, such as `_34911XXXXXX`. If your provider does not take numbers like that,
   transfers need [an Asterisk of your own](#use-the-asterisk-you-already-have) that adds it.
2. Put the same number in the list of the instance, with the **global** key: `POST /voip/settings/{instance}` and
   `{ "limits": { "transferDestinations": [{ "type": "phone", "number": "15550100001" }] } }`. Both lists are empty by
   default, and a number that is missing in either of them is not dialled.
3. Ask for it during the call, from your own system:

   ```bash
   curl -X POST http://localhost:8080/voip/transfer/support \
     -H 'apikey: <instance key>' -H 'content-type: application/json' \
     -d '{"sessionId": "<WHATSAPP_CALL>", "target": {"type": "phone", "number": "15550100001"}}'
   ```

   `WHATSAPP_CALL` is a variable of the channel in the dialplan, and the `callId` of the API works too. A dialplan stops
   at `Dial`, so it can only tell your system the id before that. Pressing keys on the phone or transferring from it
   (REFER) does not ask for a transfer.

[Transfers](README.md#transfers) has the answers, the reasons and the limits per call, day and person.

**It costs money.** Your provider charges for this call on top of anything else, so set a spending limit there too.

- The call to the phone ends with the WhatsApp call, and no later than the time that call had left.
- Asterisk itself applies that time, so the line is cut even if the connector dies. It counts from when the phone is
  answered: in that case it can last as much longer as it took to answer, some 35 seconds at most.
- A voicemail that picks up counts as an answer.
- The provider is asked for the number as it is written, without `+`. Refusals other than busy or no answer come back as
  `unavailable`, and the log of the connector says why.
- The provider gets `TRUNK_CALLER_ID`, not the number of the person on WhatsApp, and decides what the phone shows.
- If no sound at all comes from the provider for a minute, Asterisk hangs up: the phone may be gone.
- If whoever was speaking hangs up before the phone is answered, the whole call ends. They have to wait.

## Open it to your network

By default everything listens on `127.0.0.1`. Docker opens its ports **past** the usual firewall rules of Linux (`ufw`),
so limit who can reach them in the firewall of your router or cloud provider.

| Setting | Port | Open it for |
|---|---|---|
| `CONNECTOR_LISTEN` | TCP 8097 | YapYeti on another machine. Prefer a proxy with TLS |
| `SIP_LISTEN` | 5060 | SIP phones on other devices, and a SIP line over UDP |
| `RTP_LISTEN` | UDP 10000 to 10039 | The voice of those phones, the SIP line and Retell |
| `SIP_PUBLIC_ADDRESS` | | The address of this machine that they use |

For a phone on the local network, set the last three to the address of this machine there. For a provider on the
internet, set `RTP_LISTEN` (and `SIP_LISTEN`, for a line over UDP) to `0.0.0.0` and `SIP_PUBLIC_ADDRESS` to your public
address, and let in **only the addresses of the provider**. SIP phones here use no encryption: over the internet, use a
VPN.

**Behind a home or office router**, letting the ports in is not enough: forward them to this machine too (UDP 10000 to 10039,
and 5060 for a line over UDP). Without it the call is answered and nobody hears anything. Here too, let in **only the addresses of the provider**: through 5060
somebody else could try the password of the extension and make calls that you pay. If your router cannot limit it, do not
forward 5060.

`SIP_PUBLIC_ADDRESS` goes to everybody who speaks with this Asterisk. With a public address, a phone of the local network may
get no voice. This comes from reading the settings: **not verified**. If you need both, give the phone a VPN or use an Asterisk
of your own.

Asterisk's own port 8088 controls the PBX and is never published. Leave it like that.

## Use the Asterisk you already have

It needs `chan_websocket` with messages in JSON: **20.18, 22.8, 23.2 or later**. Add `ASTERISK_URL` (for example
`http://10.0.0.5:8088`), `ASTERISK_USER` and `ASTERISK_CONTEXT` to `.env`, with the password of that user in
`ASTERISK_PASSWORD`, and start only the connector:

```bash
docker compose up -d --build --no-deps connector
```

`EXTENSION_PASSWORD` is not used then, but it cannot be empty. In your Asterisk:

- `http.conf`: `enabled=yes`, on an address that only the connector reaches.
- `ari.conf`: a user with `read_only=no`. The connector needs `res_ari_channels` and `res_ari_asterisk`.
- `extensions.conf`: a context (`from-whatsapp` by default) with the extension `s`. It gets the variables
  `WHATSAPP_DIRECTION`, `WHATSAPP_INSTANCE` and `WHATSAPP_CALL`. To show the number of the other person, copy the
  `WHATSAPP_NUMBER_` line of `asterisk/conf/extensions.conf`.
- For [transfers](#transfer-a-call-to-a-phone), copy `[whatsapp-transfer-answered]` from there and write
  `[whatsapp-transfer]`, with `app_stack` loaded. Without that context, transfers fail with `unavailable`. One extension
  for each number that may be dialled, and **no other**:

  ```ini
  [whatsapp-transfer]
  exten => 15550100001,1,GotoIf($[0${WHATSAPP_MAX_MS} < 1 | 0${WHATSAPP_MAX_MS} > 3600000 | 0${WHATSAPP_RING_SECONDS} < 1 | 0${WHATSAPP_RING_SECONDS} > 60]?limits)
   same => n,Set(CALLERID(all)=15550100000)
   same => n,Dial(PJSIP/${EXTEN}@your-line,${WHATSAPP_RING_SECONDS},iU(whatsapp-transfer-answered^${CHANNEL(uniqueid)})L(${WHATSAPP_MAX_MS}))
   same => n,Set(GLOBAL(WHATSAPP_TRANSFER_${CHANNEL(uniqueid)})=${DIALSTATUS})
   same => n,Hangup()
   same => n(limits),Set(GLOBAL(WHATSAPP_TRANSFER_${CHANNEL(uniqueid)})=NOLIMITS)
   same => n,Hangup()
  exten => i,1,Set(GLOBAL(WHATSAPP_TRANSFER_${CHANNEL(uniqueid)})=NOTALLOWED)
   same => n,Hangup()
  ```

  Keep the options of `Dial`: `L` cuts the call if the connector dies, `i` ignores redirects, which would dial numbers
  that are not in the list, and `U` tells the connector that somebody answered. If a phone is answered and hears nothing
  until it is hung up, `app_stack` or `[whatsapp-transfer-answered]` is missing. Do not add `t` or `T`, and give the endpoint of the line
  `allow_transfer=no`, `send_pai=yes` and an `rtp_timeout`. In the `system` section of `pjsip.conf`, `timer_t1=200` and `timer_b=12800`
  make a provider that is down fail as `unavailable`: by default it looks like a phone that nobody picks up.

## What to know

- **Five minutes per call.** YapYeti hangs up after 300 seconds. To change it, set `VOIP_MAX_CALL_SECONDS` there,
  up to 3600.
- **If YapYeti disappears** without closing, the connector notices in 30 seconds at most and hangs up in Asterisk. To
  change it, write in its `.env` half of that time in `PING_INTERVAL_MS`, from 100 to 600000 milliseconds.
- **Delay.** Late audio is hidden by a cushion of 120 ms. After a stall of about a second or more, the oldest
  of what the person said meanwhile is dropped, so the conversation does not stay late. In a shorter one nothing is
  lost, but several add up: once the voice is a second late, it skips to the present, without a silence.
- **Spare CPU.** On a machine short of CPU, Asterisk plays slower than real time and the delay grows until that same
  second, so words are lost now and then. The connector log says how much was `dropped` in each call.
- **A machine that does not freeze.** Some virtual servers stop completely for a moment, even with free CPU, and every
  voice on them is cut. Measure yours for a minute, better with calls going on:

  ```bash
  docker run --rm -v "$PWD/e2e/freezes.mjs:/freezes.mjs:ro" node:24-alpine node /freezes.mjs 60
  ```

  A good one says `0 freezes`, or very few. If it freezes, no setting here helps: move the calls to another machine.
  Some freeze one core at a time, and this only sees the core it runs on, so start several at once.
- **Limits of Asterisk.** The connector respects its flow control (`MEDIA_XOFF`, `MEDIA_XON`) and cuts messages under
  its 65,500 bytes.
- **Tones** pressed on the phone work inside the PBX, but do not reach WhatsApp.
- **Calls at once.** YapYeti allows one per instance (`maxConcurrentCalls`) and ten on the
  whole server (`VOIP_MAX_CONCURRENT_CALLS`): see [Limits](README.md#limits). The Asterisk of the example takes 20, two
  ports each. While a phone rings for a transfer, that call takes two of them. To change that, edit `rtp.conf`, `asterisk.conf` and `docker-compose.yaml` together.
- Asterisk keeps no record of the calls, and its log leaves out the steps of the dialplan: they would show keys and
  numbers.

## Try it without WhatsApp

`e2e/run.mjs` runs the whole path with a simulated WhatsApp and measures the voice. How to start it is in the file.

## Sources

- [WebSocket channel](https://docs.asterisk.org/Configuration/Channel-Drivers/WebSocket/) and
  [its source](https://github.com/asterisk/asterisk/blob/22/channels/chan_websocket.c)
- [ARI channels](https://docs.asterisk.org/Asterisk_22_Documentation/API_Documentation/Asterisk_REST_Interface/Channels_REST_API/)
