# Requests to join a group

When joining a group needs approval, whoever opens its link waits until an administrator answers. The API tells you at that
moment, and you admit or reject the person with one request. Nobody gets in on their own, unless you
[write rules](#accept-with-rules) for it.

It is for the instances of WhatsApp Web (Baileys), and the account has to be an administrator of the group. Without
being one, the notice can still arrive (WhatsApp Web ignores it), and answering it fails.

**Not tested with the real WhatsApp.** What the notice reads and what the order sends come from the code of WhatsApp Web, and
the tests use a simulated WhatsApp.

## Turn the notice on

The event is `GROUP_JOIN_REQUEST`, and it arrives as `group.join.request`:

```bash
curl -X POST "$URL/webhook/set/$INSTANCE" -H "apikey: $KEY" -H 'Content-Type: application/json' \
  -d '{"webhook":{"enabled":true,"url":"https://example.com/webhook","events":["MESSAGES_UPSERT","GROUP_JOIN_REQUEST"]}}'
```

This replaces the settings of the webhook: include the events and the headers that you already use. WebSocket, RabbitMQ, NATS,
SQS, Kafka and Pusher take the same name in their `events`.

**An update turns it on for nobody who has their events saved.** These do get it:

* Whoever saves the settings again without `events`, which means all of them, and whoever creates an instance with a webhook
  or another way and no `events`. If you create one for each customer, name the events that you want.
* The programs that listen to all the instances with `WEBSOCKET_GLOBAL_EVENTS=true`, which has no list. It comes with its own
  name, so a program that does not listen to it does not notice.

What the server sends for all the instances needs its variable, `false` if you do not write it:
`WEBHOOK_EVENTS_GROUP_JOIN_REQUEST`, `RABBITMQ_EVENTS_GROUP_JOIN_REQUEST`, `NATS_EVENTS_GROUP_JOIN_REQUEST`,
`SQS_GLOBAL_GROUP_JOIN_REQUEST`, `KAFKA_EVENTS_GROUP_JOIN_REQUEST` or `PUSHER_EVENTS_GROUP_JOIN_REQUEST`.

With `groupsIgnore` in the settings of the instance it is not sent, like the other events of groups.

## What arrives

One event for each person:

```json
{
  "event": "group.join.request",
  "instance": "support",
  "data": {
    "id": "120363000000000002@g.us",
    "action": "created",
    "participant": "100000000000002@lid",
    "participantPn": "15550100001@s.whatsapp.net",
    "name": "Alex",
    "method": "invite_link",
    "author": "100000000000002@lid",
    "authorPn": "15550100001@s.whatsapp.net",
    "communityJid": null,
    "timestamp": 1700000000,
    "notificationId": "1234567890",
    "reason": null
  }
}
```

| Field | What it says |
|---|---|
| `id` | The group, or the community |
| `action` | `created`: they ask to join. `revoked`: they no longer do, or WhatsApp did not say who ended it. `rejected`: another person turned them down. With [rules](#accept-with-rules), also `approved` and `needs_review` |
| `participant` | The person. Use it as it is to answer |
| `participantPn` | Their phone, or `null` if WhatsApp did not say it and it is not known here |
| `name` | The name they chose, or `null`. Anybody can choose any name |
| `method` | `invite_link`: by the link. `non_admin_add`: a member added them. `linked_group_join`: from the community. `null`: WhatsApp did not say it, and then WhatsApp Web takes it as the link |
| `author` and `authorPn` | Who did it: the person, the member who added them, or the administrator who rejected them. `null` if WhatsApp did not say it |
| `communityJid` | The community that they come from, when WhatsApp says it |
| `timestamp` | When it happened, in unix seconds |
| `notificationId` | The same if the event arrives twice. With `participant` and `action`, it tells one event from the next |
| `reason` | With `needs_review`, why the rules leave this person to you. If not, `null` |

Once a person is in, `GROUP_PARTICIPANTS_UPDATE` tells it, with `add`.

## Answer

```bash
curl -X POST "$URL/group/updateJoinRequests/$INSTANCE" -H "apikey: $KEY" -H 'Content-Type: application/json' \
  -d '{"groupJid":"120363000000000002@g.us","action":"approve","participants":["100000000000002@lid"]}'
```

`action` is `approve` or `reject`. `participants` takes the `participant` of the event, the `jid` of the list below, or phones.

```json
{
  "allDone": false,
  "participants": [
    {
      "jid": "100000000000002@lid",
      "lid": "100000000000002@lid",
      "phoneNumber": "15550100001@s.whatsapp.net",
      "status": "500",
      "done": false,
      "reason": "The group is full"
    }
  ]
}
```

**The answer is `201` also when WhatsApp refuses somebody**, because it can admit some and refuse others. Look at `allDone`, or at
`done` for each person:

| `done` | `status` | What happened |
|---|---|---|
| `true` | `200` | With `approve`, the person is in. With `reject`, the request is gone |
| `true` | `409` | With `approve`, they were already in, for example after an answer that did not reach you |
| `false` | The code of WhatsApp | It refused, and `reason` says why |
| `null` | `unknown` | WhatsApp did not name this person in its answer. Read the list before trying again |

`lid` and `phoneNumber` are the two addresses of the person, or `null` when one is not known. `jid` is the one that you asked with,
as the API writes it: a phone comes with `@s.whatsapp.net`, and in Argentina, Mexico and Brazil it can lose its optional digit.
Somebody asked for twice, by phone and by `@lid`, comes once if the API knows that both are the same person. If WhatsApp names
somebody that the API cannot match with whom you asked for, they come at the end, with the address that WhatsApp gives.

When WhatsApp refuses the whole order, the answer is an error, and its `advice` says what to do. `400` with the code `401` or `403`
means that the account is no longer an administrator. With `504` or `503` it may have been done: read the list before
repeating it. The API sends the order once and never repeats it.

Approving with this request has no limit of its own, and WhatsApp punishes adding people in bulk: space them out. The button of
WhatsApp Web that approves everybody sends 50 in each order, and a longer one may not be answered in the 15 seconds that the API
waits.

## Accept with rules

The server can accept on its own whoever meets what you write. **It is off until you turn it on**, and in doubt it accepts nobody:

```bash
curl -X POST "$URL/group/joinRules/$INSTANCE" -H "apikey: $KEY" -H 'Content-Type: application/json' \
  -d '{"enabled":true,"perDay":20,"rules":[{"groupJid":"120363000000000002@g.us","phonePrefixes":["57"]}]}'
```

Whoever asks to join that group from then on, with a phone of Colombia, gets in, up to 20 people in 24 hours. The others wait for
you, as before, and so does whoever was already waiting.

| Field | What it does |
|---|---|
| `enabled` | Turns the rules on or off |
| `perDay` | The most people that WhatsApp is asked to accept in 24 hours, from 1 to 100, in all the groups together. Whoever WhatsApp refuses counts too. You have to choose it |
| `secondsBetween` | The seconds between one person and the next, from 5 to 3600. 60 if you do not say it |
| `rules` | Each one with its `groupJid`, which can be a community, and `phones`, `phonePrefixes` or both. Up to 100 |
| `phones` | The phones that get in, with country code and digits only. Up to 5000 in each rule, and 10,000 in all of them |
| `phonePrefixes` | How the phones that get in begin: `"57"`, or `"3491"` for one area |

A rule with `phones` and `phonePrefixes` asks for both. With several rules for one group, meeting one is enough. What you do not
send stays as it was: `{"enabled":false}` turns the rules off and keeps them, and `{"rules":[…]}` changes the rules, all of them,
and nothing else. `GET /group/joinRules` shows them, with whom they asked for in the last 24 hours, in `lastDay`.

### What you are told

The notice of whoever asks arrives at once, as always. For the groups with rules, a second one says what the rules did, with the
same data and another `action`:

* `approved`: the person is in.
* `needs_review`: the person is for you, and `reason` says why. The rules do not look at this request again.

Turn on [the event](#turn-the-notice-on): without it, the rules work and nobody tells you who is waiting. The second notice does
not come if, while somebody waits their turn, you turn the rules off or take away those of their group, you turn on
`groupsIgnore`, you log out the instance or the server stops: [the list](#who-is-waiting) has them.

### When it accepts nobody

The rules leave the person to you when:

* WhatsApp does not say their phone, or it meets no rule. Only the phone that WhatsApp gives with the request at that moment lets
  somebody in. One known here from before can leave them for you, if it meets no rule.
* A member proposed them, or WhatsApp does not say how they came: they may not know about it.
* The rules already asked for them once in that group, or an administrator rejected them or took them out of it. This is known
  since the group has a rule: whoever was turned away before can get in. After a disconnection, the rules first wait for WhatsApp
  to send what it kept, and what it does not send is not known here.
* You took them out of a community with this API: it takes them out of its groups too, so this counts in every group with rules.
  When it is done in another device, it counts in the groups that WhatsApp names.
* The limit of the day is reached, more than 100 people are waiting, the sends of the instance are suspended, or it is disconnected.
* WhatsApp does not give the list of requests, which the rules read before each order.

**The rules stop on their own** when WhatsApp does not answer an order, asks to go slower, or refuses it for something that is not
about that person, such as a full group. They also stop when the server cannot store whom an administrator turned away, because
they could let them in. `stopped` says why, and whoever asks from then on is for you, in every group. Look at the reason and at the
phone first, and then turn them on again with `{"enabled":true}`.

A phone says which country gave the number, and not who has it or where they are. If somebody must not get in by mistake, do not
write a rule for that group. With `groupsIgnore` in the settings of the instance, nobody is told who asks and the rules cannot be
turned on.

## Who is waiting

```bash
curl "$URL/group/joinRequests/$INSTANCE?groupJid=120363000000000002@g.us" -H "apikey: $KEY"
```

`requests` has `jid`, `phone_number`, `request_method` and `request_time`, as WhatsApp gives them. Use it for who asked while the
instance was disconnected for long, or before you turned the notice on. After a reconnection, the notices of what happened
meanwhile can come before the `GROUP_PARTICIPANTS_UPDATE` of the same time: the list says who is still waiting.

To choose whether joining needs approval, use
[`POST /group/updateJoinApproval`](channels.md#requests-to-join-a-group).

## Communities

The routes are `GET /community/joinRequests` and `POST /community/updateJoinRequests`, with `communityJid`, and answer the same.

There is no other event: WhatsApp Web reads the requests of a community and those of a group in the same notification, so those of a
community come in this one, with the community in `id`. **This is read in its code, and not verified with a real community.** If
somebody asks to join a group from its community, `id` is the group and `communityJid` the community.

## The two addresses of a person

WhatsApp knows a person by a private id, which ends in `@lid`, and by their phone. The order carries the `@lid` and, if it is
known, the phone. When the phone is not known, only the `@lid`. A group that still goes by phones gets the phone alone, if the
API has read that group in the last hour: it does not ask WhatsApp for it, and without knowing it sends both.

This is what WhatsApp Web sends to whom WhatsApp has already turned it on: to the rest, the phone alone, in every group. For
whoever has a user name, it sends the name in place of the phone, and the API does not.

The phone is the one that came in the event, in the list or in a message: WhatsApp is not asked for it. A number can change
hands, so answer with the `participant` of the event better than with a phone.
