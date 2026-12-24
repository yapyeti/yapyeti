# Webhook delivery

## Order

The events of one chat of one instance are sent in the order they happened, each one after the server took the one before,
also when one of them is tried again. Chats and instances do not wait for each other, and neither do the instance webhook and the global one. An event
without a chat, such as `connection.update`, or with a list of them, such as `chats.update`, keeps the order with the others of its type.

An event has **10 seconds** from the moment it starts to be sent. If the server did not take it by then, the next one of
the chat goes too, and starts its own 10 seconds. So while a server is slow or down, a chat lets one more event go every
10 seconds, and an event that is tried again can arrive after later ones. When that matters, order by `date_time`, which
says when the event happened, in UTC. Two events of the same millisecond have the same `date_time`.

The webhook of the instance also has the header `X-Timestamp`: when the event started to be sent, in milliseconds since 1970
(UTC, 13 digits). It comes after `date_time`, much later if the event had to wait. Neither of the two changes
when the event is tried again. The global webhook does not have this header.

An event can arrive twice, for example when the server took it but its answer was lost. Use the id of the message to
recognise it.

## The key inside

By default every event has the **key of the instance** in `apikey`, also those of the global webhook, the queues and the
WebSocket. Whoever has it can read and send the messages of that account. So send the events only to servers that you trust, with
HTTPS, and do not write their body in a log. With `AUTHENTICATION_EXPOSE_IN_FETCH_INSTANCES=false` it goes as `null`, and
`/instance/fetchInstances` stops showing the keys.

**With the official API of Meta that key is the access token of Meta itself**, and several numbers can share it: see
[The token of an instance](official-channels.md#the-token-of-an-instance). Turn it off there, unless the receiver needs it.

## Addresses of your own network

An event for `localhost`, a private address or another container is **not sent**, and it is not kept to try again. When you save the
address, the answer has `warnings`; later only the log says it. `OUTBOUND_ALLOW_PRIVATE_NETWORK=true` allows them:
[the README](../README.md#receive-messages) says what else it opens. `WEBHOOK_GLOBAL_URL`, which the server sets, is not refused.

An address that redirects with `301`, `302` or `303` loses the event: write the final one.

## Answer

Only the status counts: 2xx means delivered. The rest of the answer is not read.

Any other status, or no answer in 30 seconds, is tried again: up to 10 attempts, the first after 5 seconds and each one later
than the one before, up to 5 minutes. **`400`, `401`, `403`, `404` and `422` are not tried again**, and that event is lost: while
your server is not ready, answer `503`. The variables `WEBHOOK_RETRY_*` and `WEBHOOK_REQUEST_TIMEOUT_MS` change all this.

## Limits

The events that wait are kept in memory. When the API stops, they have up to 7 seconds to leave. The ones that do not are
lost, and the log says how many.

| Variable | Default | What it limits |
| --- | --- | --- |
| `WEBHOOK_PENDING_MAX_EVENTS` | `5000` | Events that wait, for each webhook of an instance |
| `WEBHOOK_PENDING_MAX_MB` | `128` | Memory for them. All the webhooks of all the instances together have four times as much |

The webhook of the instance and the global one are counted apart, so one that hangs does not drop the events of the other.
Past a limit the oldest events are dropped, first the ones that are not being sent. The newest one of each webhook always
stays, whatever its size, so the memory can go over the limit by those. The log says how many and of which
webhook, never their content.

## Database

An event needs the settings of its instance, which are in the database. If it is down, the event waits, within the same
limits, and is sent when the database is back.
