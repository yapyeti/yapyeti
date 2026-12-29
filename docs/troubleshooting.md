# Problems and what to do

Look for the message as it appears. `...` is a part that changes. Some messages are in Portuguese: they are here as the server writes
them.

- [Install and start](#install-and-start)
- [Keys and addresses](#keys-and-addresses)
- [Link a number](#link-a-number)
- [Send](#send)
- [Receive events](#receive-events)
- [Calls](#calls)

If yours is not here, the log of the last minutes usually says it:

```bash
docker compose logs --since 10m api
```

**Before you show a log to anybody, take out the phone numbers and the keys.** If it is a fault of YapYeti, open an
[issue](https://github.com/yapyeti/yapyeti/issues). A security problem is not an issue: see [SECURITY.md](../SECURITY.md).

## Install and start

[If it does not start](../README.md#if-it-does-not-start) has the ones of the first time: the key, the port, the password of the database and
the build. Besides:

| What you see | Cause | What to do |
|---|---|---|
| `AUTHENTICATION_API_KEY is not set` | Without Docker, `.env` has no key | Write one: `openssl rand -hex 32` |
| You changed `.env` and nothing changes | `docker compose restart` does not read it | `docker compose up -d --wait` |
| `unhealthy` after an update, and the log goes on | It is migrating a large database | Do not stop it. See [Update](operations.md#update) |
| `Migration failed`, with the name of a migration | It stopped halfway | [If the migration stops halfway](operations.md#if-the-migration-stops-halfway) |
| `CACHE_REDIS_ENABLED=true without CACHE_REDIS_URI` | The keys of the sessions are not in Redis: a restart can lose them | Write the address of Redis in `CACHE_REDIS_URI` |

## Keys and addresses

| What you see | Cause | What to do |
|---|---|---|
| `Unauthorized` | The key is empty, or wrong, or of another instance. Creating instances and changing the limits of the calls need the global one | In a new terminal it is empty: `test -n "$KEY" && echo "there is a key"` |
| `The "..." instance does not exist` | The name in the address is wrong | `GET /instance/fetchInstances`, with the global key, has them all |
| `Cannot POST /...` | The route or the method is wrong | Look for it in `/docs` |
| `requires property "..."` | A field is missing, or the header `content-type: application/json` is | Add it |
| `Not allowed by CORS` | You call from a web page that is not in `CORS_ORIGIN` | Call from your server: in a page, everybody sees the key |
| `413`, from nginx | The proxy passes 1 MB | `client_max_body_size`, in [Open it to others](../README.md#open-it-to-others) |

## Link a number

| What you see | Cause | What to do |
|---|---|---|
| `This name "..." is already in use.` | There is already an instance with that name | Use it, with `GET /instance/connect/{instance}`, or choose another name |
| `The code has not arrived yet` | WhatsApp has not given it | Ask again in some seconds. After a minute, check that the server reaches `web.whatsapp.com` |
| `The connection with WhatsApp closed (reason 401)` | The phone took this device out | Ask for a new code with `GET /instance/connect/{instance}` |
| `The connection with WhatsApp closed (reason 403)` | WhatsApp does not let this account in. YapYeti does not try again by itself | Open WhatsApp on the phone, and read what it says of the account. When it works there, `GET /instance/connect/{instance}` |
| `The connection with WhatsApp closed (reason 440)` | Another server or session uses this account | Close the other one first. **Never run two with the same session** |
| `The connection with WhatsApp closed (reason 408)` | The server, or its proxy, does not reach WhatsApp | Check the internet, the DNS and the [proxy](../README.md#with-a-proxy) |
| `The list of proxies could not be used` | `PROXY_HOST` is the address of a list, and it does not answer or is not valid | Correct it. The account does not connect without its proxy |
| The phone refuses the QR code | It changes every 45 seconds | Save it again, and scan it at once |
| `connecting` that does not end | Nobody has scanned the code | `GET /instance/connect/{instance}` gives the one of now |
| A new instance disappears | `DEL_INSTANCE` has a number: the minutes after which a new instance that nobody linked is deleted | `DEL_INSTANCE=false` |

## Send

| What you see | Cause | What to do |
|---|---|---|
| `429`, `Limite de mensagens sem contato prévio em 24 horas` | The limit of new people in 24 hours: 3 in a new account | Let them write first, or change `unknownPerDay` in [Send limits](send-limits.md) |
| `429`, `Limite de mensagens em 60 segundos` | The limit of one minute | Wait what `Retry-After` says |
| `429`, `Limite de mensagens em 24 horas` | The limit of 24 hours | The same |
| `429`, `Fila de envio cheia` | Too many requests at once | Send them one after another, and wait what `Retry-After` says |
| `400`, `Envio suspenso: ...`, with `429` or `rate-overlimit` | WhatsApp warned of too many messages, and YapYeti stopped the sends | Find out what sent them. Then `POST /settings/resumeSending/{instance}` |
| `400`, `Envio suspenso: ...` or `Conexão suspensa: ...`, with `401`, `403` or `440` | WhatsApp closed the session | Find out why, in [Link a number](#link-a-number). Then `GET /instance/connect/{instance}`, which also lets it send again |
| `400`, with `"exists":false` | That number is not on WhatsApp | Write it with its country code, without `+`, spaces or the zero in front |
| `503`, `is not loaded yet` or `is not connected yet`, with `"nothingSent":true` | The server has just started, or the instance has not connected since. Nothing was done | Repeat it after the seconds of `Retry-After`. If it goes on, look at `GET /instance/connectionState/{instanceName}` and at its proxy. Another `503` can come after the message left: look at the chat first |
| `Connection Closed`, with `400` or `500` | The account is not linked at this moment | [Know that a number is connected](operations.md#know-that-a-number-is-connected) |
| `points to a private or internal network address` | The file to send is in your own network | Send the file itself, as in [the guide](guides/send-and-receive.md#send), or in base64 |
| `400`, `The host "..." could not be resolved` | The name in the address of the file is wrong, or the server has no DNS | Correct it, or send the file itself |
| `500`, `connect ECONNREFUSED`, with a file | Nobody answers in the address of the file | Open that address from the server |
| No answer in 30 seconds | Your program, or the proxy, gives up too soon: a message can wait for its turn for almost a minute | Wait more than 60 seconds. Before you repeat it, look at whether it left |

## Receive events

| What you see | Cause | What to do |
|---|---|---|
| `is of an internal network` in `warnings`, or `O endereço é interno` in the log | The address is in a private network | [Receive messages](../README.md#receive-messages) says how to allow it, and what else that opens |
| `is not one of enum values` | The name of an event is wrong | Capital letters and `_`, as in `MESSAGES_UPSERT` |
| `O endereço do webhook redireciona` in the log | Your address redirects, and the event is lost | Write the final one, with `https://` |
| `Erro não recuperável` in the log, with a status | Your server answered `400`, `401`, `403`, `404` or `422`, and that event is not sent again | Correct your server. While it is not ready, answer `503` |
| `Todas as tentativas falharam` in the log | YapYeti gave that event up. A line above says why: `Erro não recuperável`, `O endereço é interno`, or the last of the tries | With `Tentativa 10/10 falhou`, check that your server is on, that this one reaches it, and what it answers |
| Nothing arrives, and the log says nothing | The webhook is off, or it does not have that event | `GET /webhook/find/{instance}` says what it has: `enabled`, the address and the events |
| The same event comes twice | Your answer was lost or late | Keep `data.key.id`, and leave out the repeated ones |

## Calls

[When a call goes wrong](voice/README.md#when-a-call-goes-wrong) goes through a call from the start. These are the messages:

| What you see | Cause | What to do |
|---|---|---|
| `VoIP is disabled: set VOIP_ENABLED=true` | The calls are off | Write it in `.env`, and `docker compose up -d --wait` |
| `WhatsApp is not connected` | The account is not linked, or it is still connecting after a restart | Wait until `state` is `open` |
| `allowedDestinations: calls to the number ending in ... are not allowed on this instance` | Nobody can be called until you say who | [Limits](voice/README.md#limits), with the global key, or [from the panel](web-panel.md#who-can-be-called) |
| `connector.url must be wss://, unless its host is in VOIP_CONNECTOR_ALLOWED_HOSTS` | The connector is in your own network | Add its name and port to that variable |
| `The audio bridge is not set up: set VOIP_BRIDGE_URL` | `bridge` is on, and there is no connector | Give one to the instance, or to the server |
| `The voice connector did not take the call: ...` | The connector is off, or it refused the token | Look at its log. In Docker, `127.0.0.1` is the container itself: use the name of the other one |
| `Call ... is not ringing` | It ended, or somebody answered it on the phone | Nothing |
| `is not in autoAnswerNumbers` in the log | The number of who calls is not in the list, or is written in another way | Take it from `peerNumber` in the [history](voice/README.md#call-history) |
