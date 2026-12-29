# Baileys send limits and human pace

Each account of WhatsApp Web has a limit of messages. A **new** instance starts with 10 a minute, 200 a day and 3 a day to people
who have not written to it before, and waits 3 seconds, typing, before each one. Past a limit the answer is `429` and nothing is
sent. The instances that come from an earlier version, or from Evolution API, have no limits until you set them.

They limit what goes out, and nothing else: they are not a promise about what WhatsApp will do with the account.

**What they do not count:** creating groups and communities, and adding or approving people. There is no limit there, so space them
out yourself.

To change them, send the four values, because each request replaces them all:

```bash
curl -X POST http://localhost:8080/settings/sendLimits/support \
  -H 'apikey: <instance key>' -H 'content-type: application/json' \
  -d '{"perMinute": 20, "perDay": 500, "unknownPerDay": 10, "typingMs": 3000}'
```

## The routes

InboundPeer stores a per-instance JID and alternate JID for incoming chats observed after
deployment. Instance deletion cascades to these records. On a miss, the service checks incoming Message keys and alternate JIDs for this instance.

Use the normal apikey header and the instance name in each path.

* GET /settings/sendLimits/:instanceName returns sendLimits and sendStop.
* POST /settings/sendLimits/:instanceName replaces the complete configuration. The body below
  shows the defaults for new Baileys instances. Integers only. Allowed ranges are 1–60 per minute,
  1–2000 per day, 0–100 unknown attempts per day, and 1–15000 milliseconds.
* POST /settings/resumeSending/:instanceName clears the stop after operator review.
  It does not reset counters, reconnect, pair or replay requests. Reconnect separately if required.

```json
{"perMinute":10,"perDay":200,"unknownPerDay":3,"typingMs":3000}
```

The service reserves attempts in rolling 60-second and 24-hour windows before network I/O.
Failures consume reservations. One status publication counts once across its transport batches, and one
album counts once through its album message. A previously unseen chat also uses the unknown quota until an
incoming message is observed; channels never do. An incoming message does not grant marketing consent.

`statusJidList` accepts up to 1000 recipients. `/baileys/sendNode` sends raw nodes, which no limit counts, so it
needs the global key.

## Refused sends

A full quota or queue returns HTTP 429 with the reason and a `Retry-After` header in seconds. Nothing was sent.
`/group/sendInvite` answers 200 when at least one number got the invite, and lists the others with their reason in `refused`. If the caller hangs up halfway through the list, it does not learn who
already got it, and repeating the request sends it to them again.
A suspended instance returns HTTP 400.
While the server starts, or an instance is on its way to its first connection, a send can return HTTP 503 with `nothingSent: true` and `Retry-After`: nothing was sent, and it can be
repeated. A 503 without them does not say so.

A rate warning from WhatsApp (`429` or `rate-overlimit`), including one received while reading group data,
pauses the sends and emits a connection.update event with stopped=true and the reason. The session and the
voice calls stay up. The pause ends with resumeSending. Two exceptions: WhatsApp itself closing the
connection with 429, and a refused pairing code, which happens before there is a session.
Closes with 401, 403 or 440 suspend the instance, and a manual connect clears them.
The existing 515 restart handshake is distinguished from a standalone 401 logout.

## Stop when WhatsApp limits the account

Off by default. With `"stopNewChats": true` in the configuration, nothing goes to somebody new while WhatsApp says that the account
is restricted or has no new chats left: it answers 429, and the rest goes on. Posting a body without it turns it off. See
[When WhatsApp limits an account](account-limits.md#stop-writing-to-new-people-meanwhile).

## The "typing…" and "recording…" indicator

It works the same with and without `pace`, and also for `/chat/sendPresence`, the `delay` of a message and the
built-in bots. The API sends the stanzas of WhatsApp Web (public code of 2026-12-22, revision 1060394055):

1. Online (`available`).
2. Subscription to the presence of the person. Groups have none.
3. The notice, to the LID of the person when the instance knows it and to the number otherwise. It is repeated every
   10 seconds while it lasts.
4. `paused`, and offline (`unavailable`), also when the send fails or is cancelled.

WhatsApp stopped showing the notices that carry a `from` attribute, which Baileys 7.3.0 adds. Our patch removes it.
Seen on a real iPhone on 2026-12-22 by sending these stanzas by hand, both to the LID and to the number.

WhatsApp does not answer these notices, so a successful request does not prove that the phone showed them.

**Online only while typing.** While a linked device is online, the phone of the account may not notify new messages.
So the instance goes offline when the last notice ends. Each notice lasts 2 minutes at most, even with a longer
`delay` or a bot whose provider does not answer. With `alwaysOnline` on, the instance stays online.

A status set with `/instance/setPresence` wins over `alwaysOnline` until the next connection. `/chat/sendPresence`
with `available` only lasts for its `delay`, because WhatsApp has no online status per chat; `unavailable` does not
turn off an instance that has to stay online. If its caller hangs up, the notice ends.

Contacts allowed to see it can see the instance online meanwhile, and the subscription can raise `presence.update`
webhooks about the person.

## Human pace

Off by default, also for new instances. Turn it on per instance by adding `pace` to the configuration. An empty
object uses the values below, and any subset overrides them. Posting a body without `pace` turns it off.

```json
{"perMinute":10,"perDay":200,"unknownPerDay":3,"typingMs":3000,
 "pace":{"readMinMs":1000,"readMaxMs":4000,"charsPerSecond":5,"variationPct":30,
         "typingMinMs":1500,"typingMaxMs":20000,"shortMinMs":800,"shortMaxMs":2500,
         "gapMinMs":1000,"gapMaxMs":3000,"maxQueueMs":30000}}
```

With `pace`, `typingMs` is ignored. Only one send per instance is active at a time:

1. Gap since the last send, when it went to another chat (`gapMinMs` to `gapMaxMs`).
2. Mark the unread messages of the chat as read and wait according to the length of the last one
   (`readMinMs` to `readMaxMs`). The time since that message arrived is discounted, down to a glance of
   0.2–0.6 s. With nothing new to read, wait `shortMinMs` to `shortMaxMs`.
3. Go online, subscribe to the person and show the indicator:

| Message | Indicator | Duration |
|---|---|---|
| Text | typing | length / `charsPerSecond` ± `variationPct`, `typingMinMs` to `typingMaxMs`, with pauses in long texts |
| Voice note | recording | length of the audio, same variation and maximum |
| Photo, document, poll, buttons, others | typing | `shortMinMs` to `shortMaxMs` |
| Reaction, edit, deletion, votes, status, channels | none | `shortMinMs` to `shortMaxMs`, no reading wait |

4. Send. The next one starts when the delivery ends, or after 30 seconds if it does not answer. The instance goes
   offline at that point, unless `alwaysOnline` is on.

### What the pace overrides

* **`delay` of the request:** ignored. Many integrations send a fixed one, and adding both would wait twice.
* **`/chat/sendPresence` and the typing indicator of the built-in bots:** ignored, so two chats never show it at once.
  The online status still works.
* **`readMessages` setting:** messages are read when the chat is answered, not on arrival. Chats that are
  never answered stay unread. `readStatus` is unchanged.

### Waiting times and callers

`maxQueueMs` (0–120000) limits the planned wait ahead of a request. Beyond it, the request gets 429 at once,
without using quota. If the sends ahead take longer than planned, a request already accepted gets the 429 one
second after `maxQueueMs`; that one did use quota. The slowest accepted request takes about `maxQueueMs` + 27 seconds (gap 3, reading 4,
typing 20) plus the delivery: **about 57 seconds with the defaults**. Set the timeout of the caller and of any
proxy above that; 60 seconds is a common proxy default.

Measured with replies of 160 characters, simulated transport and clock:

| Measure | Result |
|---|---|
| Replies per minute, one after another | about 3 |
| Third reply requested at the same time, `maxQueueMs` 30000 | refused with 429 in all 20 rounds, `Retry-After` up to 17 s |
| Third reply requested at the same time, `maxQueueMs` 60000 | sent after about 58 s on average, 64 s at most |
| Slowest accepted reply, `maxQueueMs` 30000 | 44 s |

* **The caller hangs up while waiting:** the send is cancelled, so a retry does not deliver it twice. This covers
  `/message`, `/chat`, `/newsletter`, `/group/sendInvite` and `/group/updateParticipant` on any instance with limits, with or without `pace`. Do not close the connection early if you want the message to leave. Once the
  message is handed to WhatsApp it cannot be cancelled.
* **The conversation changes while waiting:** `messages.upsert` reports what the contact writes or the owner
  answers from the phone. The caller can then hang up to cancel. Sends of the built-in bots have no caller
  and are not cancelled.
* **Built-in bots and Chatwoot:** nobody retries for them, so they wait up to 10 minutes for their turn and for
  the per-minute quota. A full daily quota still loses the reply, and the log says so.
  With `pace`, a bot waiting for the per-minute quota keeps its turn, so requests behind it can get a late 429.
* **The session reconnects while waiting:** the send fails with HTTP 400 and uses quota. Nothing was sent.
* **Restart:** nothing is stored for later or sent again, so waiting replies of the built-in bots are lost. On a
  stop signal, waiting requests get an error saying the message was not sent, and messages already handed to
  WhatsApp have 8 seconds to answer their caller. On a hard kill the connection is cut.
