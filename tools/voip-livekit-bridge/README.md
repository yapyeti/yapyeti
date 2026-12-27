# voip-livekit-bridge

A voice connector that takes a WhatsApp call from YapYeti (`/voip`, `"bridge": true`) to a LiveKit room with a voice
agent. It follows version 1 of the [connector protocol](../../docs/voice/connector-protocol.md).

## Set it up

> Verified in 3.0.0 with a real LiveKit server and the real WhatsApp: an incoming call that the agent answers, an outgoing
> call, and a transfer asked for with the API. **Not verified with a real one**: a transfer that the agent asks for, the
> reason of a failure in the log and the ping. Make a test call before relying on it.

You need a LiveKit server and, already running, a voice agent registered in it with a name (*explicit dispatch*). The bridge does
not bring any of the two.

1. In the folder of YapYeti, make a file that only you can read:

   ```bash
   [ -f livekit.env ] || install -m 600 /dev/null livekit.env
   ```

   Open it with an editor and write in it the keys of your LiveKit, and a token that you make with `openssl rand -hex 24`:

   ```bash
   LIVEKIT_API_KEY=...
   LIVEKIT_API_SECRET=...
   BRIDGE_TOKEN=...
   ```

2. With YapYeti already running with Docker, build the bridge and start it. Change the address and the name of the
   agent, which is `dynamic-agent` if you leave it out:

   ```bash
   docker build -t voip-livekit-bridge tools/voip-livekit-bridge
   docker run -d --restart unless-stopped --name voip-livekit --network yapyeti-connectors \
     -e LIVEKIT_URL=wss://livekit.example.com -e AGENT_NAME=dynamic-agent \
     --env-file livekit.env voip-livekit-bridge
   docker logs voip-livekit
   ```

3. Write this in the `.env` of YapYeti, with the same token, and apply it with `docker compose up -d`:

   ```bash
   VOIP_ENABLED=true
   VOIP_BRIDGE_URL=ws://voip-livekit:8095/call
   VOIP_BRIDGE_TOKEN=...
   ```

   **If the instance has a connector of its own**, such as the echo of [Try it](../../docs/voice/README.md#try-it), that one goes
   on being used. Clear it with `POST /voip/settings/{instance}` and `{ "connector": { "url": "" } }`.

4. Say [who can be called](../../docs/voice/README.md#limits), and place a call with `"bridge": true`. For the calls you receive,
   see [Answer the calls you receive](../../docs/voice/README.md#answer-the-calls-you-receive).

To use it in one instance only, set it as [its connector](../../docs/voice/README.md#the-connector-of-an-instance) and write
`VOIP_CONNECTOR_ALLOWED_HOSTS=voip-livekit:8095`: an instance cannot use an internal address without it. `AGENT_METADATA` is JSON
that goes with the dispatch, for example `{"agent_id":"..."}`.

## How it works

- Audio both ways is binary s16le, 16 kHz, mono PCM over the WebSocket.
- YapYeti connects before the call is answered. The bridge joins the room first and only then accepts the socket, so
  with LiveKit down the call is not picked up. The agent is asked for when somebody answers. This does not prove that
  there is an agent free: if none comes in 15 seconds, the call is hung up.
- Update the bridge and YapYeti in any order: the bridge also works with a YapYeti from before the protocol.
- It sends a ping every 15 seconds. If YapYeti disappears without closing, the call ends in LiveKit too, in 30 seconds at
  most. `PING_INTERVAL_MS` changes the 15 seconds, from 100 to 600000 milliseconds: with another value the bridge does not
  start.
- One room per call, `wa-<instance id>-<session id>`. The bridge joins as `sip_whatsapp_<session id>`: an agent that
  looks at this prefix can treat it as a phone call. LiveKit's own mark, `kind`, is not SIP here. When the call ends the room
  is deleted; when the agent leaves, the call is hung up.

YapYeti hides the stalls of the connection, and says how each call went:
[The voice of the agent](../../docs/voice/README.md#the-voice-of-the-agent).

## Transfer a call

The agent sends a reliable data message to the room, on the topic `transfer`:

```json
{ "id": "t1", "target": { "type": "whatsapp", "number": "15550100001" } }
```

The answers of YapYeti come back on the topic `transfer_status`, as they are in the
[protocol](../../docs/voice/connector-protocol.md#from-the-connector-to-yapyeti). The number has to be in
[`transferDestinations`](../../docs/voice/README.md#transfers). Better give the agent names, and turn them into numbers in
its code.

- **The agent has to stay in the room until `completed` or `failed`**: if it leaves before, the call is hung up. After
  `completed`, the bridge deletes the room.
- Anybody in the room who can send data can ask for it.
- Only to `whatsapp`. The bridge cannot dial, so a `phone` gets `failed` with `unavailable` after 5 seconds.
- A transfer that the agent asks for is not verified with a real LiveKit server. One asked for with the API is, with the
  real WhatsApp, in 3.0.0.

## The voice of the agent

When the agent leaves, YapYeti plays what is left of its voice and then hangs up.

Lab tool: no persistence, no metrics. Keep it on a private network: the token is the only check.

Recording is off by default. Tell the people on the call, and get the permission that your law asks for: the bridge gives no notice.
Set `record: true` together
with `bridge: true` on the YapYeti side to save a single mono WAV of the peer and the accepted
bridge replies. Each source queues up to two seconds. Excess audio or disk congestion can cause
gaps. YapYeti logs the dropped byte count at hangup. The WAV holds the agent's voice as it arrives, before the
cushion, so its gaps are not the ones the caller heard. It does not prove remote playback.
