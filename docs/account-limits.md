# When WhatsApp limits an account

WhatsApp can restrict an account for some time, and count how many new chats it starts. A restricted account, or one with no new
chats left, cannot write to somebody new. The API tells you what WhatsApp says about it: whether the account is restricted, until
when, and how many new chats it has left.

They are the limits of WhatsApp. The ones that you set yourself are in [Send limits](send-limits.md).

It is for the instances of WhatsApp Web (Baileys).

**Not tested with the real WhatsApp.** What is asked and how the answer is read come from the code of WhatsApp Web, and the tests
use a simulated WhatsApp.

## Ask

```bash
curl "$URL/settings/accountLimits/$INSTANCE" -H "apikey: $KEY"
```

```json
{
  "restriction": {
    "status": "restricted",
    "type": "DEFAULT",
    "endsAt": "2026-01-15T10:00:00.000Z",
    "checkedAt": "2026-01-13T10:00:00.000Z",
    "reason": null
  },
  "newChats": {
    "status": "available",
    "limit": 30,
    "used": 12,
    "left": 18,
    "renewsAt": "2026-01-20T10:00:00.000Z",
    "checkedAt": "2026-01-13T10:00:00.000Z",
    "reason": null
  }
}
```

| `restriction` | What it says |
|---|---|
| `status` | `restricted`, `none` or `unknown` |
| `type` | Why, as WhatsApp writes it, such as `BIZ_QUALITY`. `null` if it does not say it |
| `endsAt` | When it ends. `null` in a restricted account: WhatsApp did not say it |

| `newChats` | What it says |
|---|---|
| `status` | `available`. `running_out`: WhatsApp warns that few are left. `reached`: none is left. `unknown` |
| `limit`, `used` and `left` | How many people it can start to talk to, how many it already has, and how many are left |
| `renewsAt` | When WhatsApp starts to count again |

Both have `checkedAt`, the last time that WhatsApp said something about it, and `reason`, why it is not known.

**`unknown` is not "no limit".** It is what comes when WhatsApp does not answer or answers without saying it. It also comes when
WhatsApp says that it is not counting the new chats of the account, which it can start to do at any moment. A number that is `null`
is not known either.

While the instance is not connected, a limit that WhatsApp gave is still shown until its date, and everything else is `unknown`.

## How often WhatsApp is asked

You can call the route as often as you like. WhatsApp is not asked each time, because a question that WhatsApp Web would not
make can count against the number:

* Nothing is asked when an instance connects, nor on a timer.
* The first time that you want to know it, WhatsApp is asked. Then, at most every 6 hours, also when it did not answer.
* An hour after the last question is enough when there is a sign of a change: the date that WhatsApp gave has passed, or it refused
  a message with a code that it gives to restricted accounts, and to others.
* What WhatsApp tells on its own is kept, and saves the question.
* A limit that it gives without a date counts for 6 hours.
* If it answers that there are too many requests, the sends of the instance stop, as with
  [any other warning](send-limits.md#refused-sends).

It is kept in memory. After a restart it is unknown until you ask, and if another number is linked to the instance, it starts again.

## Know when it changes

The event is `ACCOUNT_LIMITS_UPDATE`, and it arrives as `account.limits.update`:

```bash
curl -X POST "$URL/webhook/set/$INSTANCE" -H "apikey: $KEY" -H 'Content-Type: application/json' \
  -d '{"webhook":{"enabled":true,"url":"https://example.com/webhook","events":["MESSAGES_UPSERT","ACCOUNT_LIMITS_UPDATE"]}}'
```

This replaces the settings of the webhook: include the events and the headers that you already use. WebSocket, RabbitMQ, NATS,
SQS, Kafka and Pusher take the same name in their `events`.

`data` is the answer of the route, and `changed` says which of the two it is about, `restriction` or `newChats`:

```json
{
  "event": "account.limits.update",
  "instance": "support",
  "data": {
    "changed": "restriction",
    "restriction": { "status": "restricted", "type": "DEFAULT", "endsAt": "2026-01-15T10:00:00.000Z", "checkedAt": "2026-01-13T10:00:00.000Z", "reason": null },
    "newChats": { "status": "unknown", "limit": null, "used": null, "left": null, "renewsAt": null, "checkedAt": null, "reason": "WhatsApp has not said it" }
  }
}
```

It comes when WhatsApp says something different from the last time, on its own or because it was asked. It does not come when you ask
for the first time and there is no limit. If WhatsApp stops counting the new chats after they ran out, it comes with `unknown`. **That
a date has passed does not come**: keep `endsAt` and `renewsAt`, and ask after them.

**An update turns it on for nobody who has their events saved.** These do get it:

* Whoever saves the settings again without `events`, which means all of them, and whoever creates an instance with a webhook
  or another way and no `events`. If you create one for each customer, name the events that you want.
* The programs that listen to all the instances with `WEBSOCKET_GLOBAL_EVENTS=true`, which has no list. It comes with its own
  name, so a program that does not listen to it does not notice.

What the server sends for all the instances needs its variable, `false` if you do not write it:
`WEBHOOK_EVENTS_ACCOUNT_LIMITS_UPDATE`, `RABBITMQ_EVENTS_ACCOUNT_LIMITS_UPDATE`, `NATS_EVENTS_ACCOUNT_LIMITS_UPDATE`,
`SQS_GLOBAL_ACCOUNT_LIMITS_UPDATE`, `KAFKA_EVENTS_ACCOUNT_LIMITS_UPDATE` or `PUSHER_EVENTS_ACCOUNT_LIMITS_UPDATE`.

## Stop writing to new people meanwhile

It is off until you turn it on, with `stopNewChats` in the [send limits](send-limits.md) of the instance. Send the other values too,
because each request replaces them all:

```bash
curl -X POST "$URL/settings/sendLimits/$INSTANCE" -H "apikey: $KEY" -H 'Content-Type: application/json' \
  -d '{"perMinute":10,"perDay":200,"unknownPerDay":3,"typingMs":3000,"stopNewChats":true}'
```

While WhatsApp says that the account is restricted, or that it has no new chats left, what goes to somebody new answers `429` with
the reason, and nothing is sent. It has `Retry-After` when WhatsApp gave a date. It does not use up your own limits.

* **It only holds back what goes to somebody new**: a person who has not written to the account, and for whom WhatsApp has not
  given it a permission to write. The rest goes on: the people who have written, the groups, the channels, the status, and to delete,
  edit or react to a message that is already there. WhatsApp has its own list of who is new, so a message that leaves can still be
  refused by it.
* **What is not known does not stop anything.** With the option on, a message to somebody new asks WhatsApp when it is not known, as
  often as the route does.
* **A message that is waiting its turn is looked at again** before it leaves, without asking WhatsApp. One refused then has already
  used your limits.
* **It ends on its own**, on the date of WhatsApp, when WhatsApp lifts it, or after 6 hours if it gave no date and does not say it
  again. There is nothing to resume: `resumeSending` is for the [stop](send-limits.md#refused-sends) that comes when WhatsApp warns
  of too many messages.
* An instance without send limits needs them to use it.
