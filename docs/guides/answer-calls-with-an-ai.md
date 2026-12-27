# Answer calls with an AI

At the end, whoever calls your WhatsApp number speaks with your voice agent. First you try it with an echo, which costs nothing and
needs no provider: with it you know that the calls work before you add the agent.

You need:

- YapYeti running with Docker, and an instance called `support` [linked to WhatsApp](link-a-number.md). It has to be a WhatsApp Web
  account: the official channels have no calls here.
- A server that reaches WhatsApp over UDP, ports 3478 and 3480.
- A **second phone** with WhatsApp, to call from it. Its number is `15550100001` here: change it for yours, with its country code and
  only digits.
- For the last part, a voice agent of your own or of a provider.
- A terminal in the folder of YapYeti. Use the same one until the end.

The answers of this page show only the fields to look at. `...` is a value that will be another one.

## Answer with an echo

1. Start the example **connector**, which is the program that listens and speaks in the call. This one repeats what it hears, one
   second later:

   ```bash
   TOKEN=$(openssl rand -hex 24)
   docker run -d --name voice-echo --network yapyeti-connectors \
     -v "$PWD/tools/voip-connector-example:/source:ro" -e HOST=0.0.0.0 -e CONNECTOR_TOKEN="$TOKEN" \
     node:24-alpine sh -c 'cp -r /source /app && cd /app && npm install && npm start'
   ```

   ```bash
   docker logs voice-echo
   ```

   ```text
   connector on port 8096
   ```

   The first time it downloads its packages: if the line is not there yet, look again in some seconds.

2. Turn on the calls, and let the instances use that connector. Change these lines in `.env`:

   ```env
   VOIP_ENABLED=true
   VOIP_CONNECTOR_ALLOWED_HOSTS=voice-echo:8096
   ```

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

3. Give the connector to the instance, and say whose calls it answers. **Only the numbers of the list are answered**; the others keep
   ringing on the phone:

   ```bash
   curl -X POST http://localhost:8080/voip/settings/support \
     -H "apikey: $KEY" -H 'content-type: application/json' \
     -d '{"connector": {"url": "ws://voice-echo:8096/", "token": "'"$TOKEN"'"}, "bridge": true, "autoAnswer": true, "autoAnswerMode": "list", "autoAnswerNumbers": ["15550100001"], "autoAnswerDelayMs": 3000}'
   ```

   ```json
   {"settings": {"autoAnswer": true, "autoAnswerNumberCount": 1, "bridge": true, "connector": {"source": "instance", "tokenSet": true}}}
   ```

4. From the second phone, call the number of `support`. It rings for three seconds, it is answered, and you hear yourself one second
   after you speak. Hang up, and look at how the call went:

   ```bash
   curl -X POST http://localhost:8080/voip/history/support \
     -H "apikey: $KEY" -H 'content-type: application/json' -d '{"limit": 1}'
   docker logs voice-echo
   ```

   ```json
   {"calls": [{"direction": "incoming", "peerNumber": "15550100001", "status": "ended", "activeAt": "..."}]}
   ```

   `activeAt` is when it was answered. With `null`, nobody answered it: see [below](#if-it-does-not-work).

## Put your agent in place of the echo

Choose where your agent is, and follow its guide. All of them end with an address and a token for `.env`:

| Where your agent is | Guide | What has been tried |
|---|---|---|
| LiveKit | [voip-livekit-bridge](../../tools/voip-livekit-bridge/README.md) | With the real WhatsApp and a real LiveKit, a part of it: its guide says which |
| Vapi | [WhatsApp calls with a Vapi assistant](../voice/vapi.md) | **Not verified with the real service** |
| Retell | [Retell](../voice/retell.md), through Asterisk | **Not verified with the real service** |
| A program of yours | [Connector protocol](../voice/connector-protocol.md), starting from the [echo](../../tools/voip-connector-example/README.md) | The echo, with a simulated WhatsApp |

The connector of the instance is used before the one of `.env`. When the new one is in `.env` and applied, take the echo out. If
YapYeti answers `The audio bridge is not set up`, `VOIP_BRIDGE_URL` is not applied yet:

```bash
curl -X POST http://localhost:8080/voip/settings/support \
  -H "apikey: $KEY" -H 'content-type: application/json' -d '{"connector": {"url": ""}}'
docker rm -f voice-echo
```

```json
{"settings": {"autoAnswer": true, "bridge": true, "connector": {"source": "server"}}}
```

Call again. Now the agent has to speak.

## Before it answers everybody

- **Whoever calls can make you pay.** With `"autoAnswerMode": "all"` it answers anybody, and your provider charges for each minute. The
  limits are one call at a time, 50 answered calls a day, 10 of them from the same person and 3 in an hour, and 5 minutes each. Set
  yours: [Limits](../voice/README.md#limits).
- **Say at the start that a machine speaks**, and that the call is recorded if it is. YapYeti says neither. Find out what the law that
  applies to you asks for.
- **Do not give the agent the key of the instance.** To hand the call over to a person, use
  [transfers](../voice/README.md#transfers), with their own list.
- **If the connector is down, the call is not answered**: it keeps ringing on the phone.

To call other people from your program, see [Try it](../voice/README.md#try-it): nobody can be called until you allow the number.

## If it does not work

| What you see | Why, and what to do |
|---|---|
| `VoIP is disabled: set VOIP_ENABLED=true` | Step 2 is not applied: write it in `.env`, and `docker compose up -d --wait` |
| `connector.url must be wss://` | `VOIP_CONNECTOR_ALLOWED_HOSTS` does not have `voice-echo:8096`, or it is not applied |
| It answered, and after some calls it only rings | It answers the same person three times in an hour, and does not say it in the log. Wait, or call from another phone of the list |
| It rings and nobody answers | `docker compose logs --since 5m api` says why. If it names `autoAnswerNumbers`, the number is written in another way: take it from `peerNumber` in the history, and do step 3 again |
| `The voice connector did not take the call` | The connector is not running, or its token is another one. In a new terminal `$TOKEN` is empty: do the steps 1 and 3 again, after `docker rm -f voice-echo` |
| It answers and nothing is heard | The server does not reach WhatsApp over UDP: open the ports 3478 and 3480 to go out |

[When a call goes wrong](../voice/README.md#when-a-call-goes-wrong) goes on from here.
