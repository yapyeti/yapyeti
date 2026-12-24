# WhatsApp calls with a Vapi assistant

> **Not verified with the real service.** It was tested against a simulated Vapi made from its documentation, read on
> 23 December 2026. Make a test call before relying on it.

The connector in `tools/voip-vapi-connector/` creates one Vapi call per WhatsApp call and joins the audio of both. It
speaks version 1 of the [connector protocol](connector-protocol.md).

## Set it up

You need Docker, a Vapi account with an assistant, and its **private** API key. Vapi charges for the calls.

1. In the folder of YapYeti, make the `.env` of the connector:

   ```bash
   cd tools/voip-vapi-connector &&
   { [ -f .env ] || install -m 600 .env.example .env; }
   ```

   If it shows an error, solve it before you go on: the next orders are for that folder. Fill in `CONNECTOR_TOKEN`, with
   `openssl rand -hex 24`, `VAPI_API_KEY` and `VAPI_ASSISTANT_ID`.

   If your account is in the [EU region](https://docs.vapi.ai/security-and-privacy/eu-region) of Vapi, set also
   `VAPI_URL=https://api.eu.vapi.ai`. The regions are separate: a key works only in its own.

2. Start it:

   ```bash
   docker compose up -d --build
   ```

3. Point YapYeti to it. Write this in the `.env` of YapYeti:

   ```bash
   VOIP_ENABLED=true
   VOIP_BRIDGE_URL=ws://127.0.0.1:8098/call
   VOIP_BRIDGE_TOKEN=the same as CONNECTOR_TOKEN
   ```

   With Docker, use the address [below](#if-yapyeti-runs-in-docker) and apply it with `docker compose up -d` in the folder of
   YapYeti: `docker compose restart` does not read `.env` again. Without Docker, start YapYeti again.

   **If the instance has a connector of its own**, such as the echo of [Try it](README.md#try-it), that one goes on being used.
   Clear it with `POST /voip/settings/{instance}` and `{ "connector": { "url": "" } }`.

4. Say who can be called, with the global key: `POST /voip/settings/{instance}` and
   `{ "limits": { "allowedDestinations": ["15550100000"] } }`. Until then, nobody can. See
   [Limits](README.md#limits).

5. Place a call with `POST /voip/place/{instance}` and `{ "number": "...", "bridge": true }`. For the calls you
   receive, see [Answer the calls you receive](README.md#answer-the-calls-you-receive): until you turn it on, nobody answers
   them.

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
`ws://yapyeti-voip-vapi-connector-1:8098/call`. When you change the address of a connector, change it also in the instances
that have it as their own and in `VOIP_CONNECTOR_ALLOWED_HOSTS`, if you use them.

### On different machines

Put a proxy with TLS in front and use `wss://`.

## What it does

| Moment | With Vapi |
|---|---|
| Incoming call | `POST /call` before WhatsApp answers. If Vapi refuses, the call is not answered |
| Outgoing call | `POST /call` when the person answers, so a call that nobody answers creates nothing. They wait for Vapi for a moment |
| The person answers | Opens the audio. What the person says meanwhile is kept and sent |
| WhatsApp hangs up | Sends `{"type":"end-call"}` and closes, as documented |
| The assistant hangs up | Vapi closes; its last words are said and WhatsApp is hung up |
| An incoming call that is not answered in the end | Opens the Vapi call and ends it |

The request is:

```json
{
  "assistantId": "...",
  "transport": {
    "provider": "vapi.websocket",
    "audioFormat": { "format": "pcm_s16le", "container": "raw", "sampleRate": 16000 }
  }
}
```

## What to know

- **Five minutes per call.** YapYeti hangs up after 300 seconds. To change it, set `VOIP_MAX_CALL_SECONDS` there,
  up to 3600.
- **One call at a time.** YapYeti allows one per instance (`maxConcurrentCalls`) and ten on the whole server
  (`VOIP_MAX_CONCURRENT_CALLS`). See [Limits](README.md#limits).
- **If YapYeti disappears** without closing, the connector notices in 30 seconds at most and ends the Vapi call. To
  change it, write in its `.env` half of that time in `PING_INTERVAL_MS`, from 100 to 600000 milliseconds.
  When you stop the connector, it waits up to 17 seconds to end the ones it has.
- **Interruptions.** Vapi does not document how the WebSocket says that the person interrupted, nor a message to empty
  the voice already sent. The connector cannot send `clear`, so up to half a second of the old sentence can still be
  heard, or all of it if Vapi sends whole sentences ahead of time.
- **Pace.** Vapi does not document how fast it sends. The connector delivers the voice as it is spoken and keeps up to
  five minutes waiting.
- **Tones and transfers.** WhatsApp has no tones here. A transfer made by the assistant does not reach WhatsApp.
- **Who calls.** The number of the other person is not sent to Vapi.
- **One assistant per connector.** For another one, start a second connector with its own settings and port.
- Models that need 24 kHz on this transport (Vapi names GPT-Live) do not work: WhatsApp audio is 16 kHz.
- `docker compose logs` shows each call with the bytes passed and dropped. Keys, numbers and the address of the audio
  are never written.

## Sources

- [WebSocket transport](https://docs.vapi.ai/calls/websocket-transport)
- [Create call](https://docs.vapi.ai/api-reference/calls/create) and its [schema](https://api.vapi.ai/api-json)
- [Call features](https://docs.vapi.ai/calls/call-features)
