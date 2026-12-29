# Log the conversations and calls in a CRM

> **Not tested with a real HubSpot account, nor the whole way from WhatsApp to a real Twenty.** It was tested with a real YapYeti, a
> simulated WhatsApp and two simulated CRMs: a HubSpot made from its documentation, and a Twenty made from the source code of its
> version 2.75.0, both as they were on 26 December 2026. The part that writes in Twenty was also tried alone with a real one, empty and
> on a server of our own, and not with its cloud. What is not known yet, [of HubSpot](#what-is-not-known-yet-about-hubspot) and
> [of Twenty](#what-is-not-known-yet-about-twenty), says what to look at. Start with [the check of the key](#check-the-key), which
> only reads.

The connector in `tools/crm-connector/` reads the WhatsApp conversations and calls of one instance, looks for each person in
the CRM by their phone, creates the contact if it is not there, and leaves each conversation and each call in it, once.

It has HubSpot, [Twenty](#twenty), and a [signed notice](#a-signed-notice-for-n8n-make-zapier-or-your-own-program) for everything
else. It does not send messages, and it does not use the webhook of the instance, which is still yours.

## Set it up

You need Docker, the key of the instance (not the global one) and an account of HubSpot. With Twenty, the first step and the
variables of the second are [others](#twenty), and the rest is the same.

1. In HubSpot, make a service key: **Development**, **Keys**, **Service keys**, **Create service key**. Give it
   `crm.objects.contacts.read` and `crm.objects.contacts.write`, and nothing else.

2. In the folder of YapYeti, make the `.env` of the connector:

   ```bash
   cd tools/crm-connector &&
   { [ -f .env ] || install -m 600 .env.example .env; }
   ```

   If it shows an error, solve it before you go on: the next orders are for that folder. Fill in `YAPYETI_URL`,
   `YAPYETI_INSTANCE`, `YAPYETI_API_KEY`, `HUBSPOT_ACCESS_TOKEN`, and `CONNECTOR_TOKEN` with `openssl rand -hex 24`. Set
   `TIME_ZONE` to yours, such as `Europe/Madrid`: it is the hour that people will read.

3. Say from when, in `LOG_SINCE`. Empty is from the first time that it starts, and nothing from before is logged. It cannot be
   changed later.

4. If YapYeti runs in Docker on the same computer, join its network:

   ```bash
   ls docker-compose.override.example.yaml &&
   { [ -f docker-compose.override.yaml ] || cp docker-compose.override.example.yaml docker-compose.override.yaml; }
   ```

   If you already had a `docker-compose.override.yaml` there, it is not replaced: add to it the lines of the example. It takes the
   place of `YAPYETI_URL`.

5. [Check the key](#check-the-key), and start it:

   ```bash
   docker compose up -d --build
   ```

A conversation appears in the CRM when it is over: 30 minutes without messages, or what `QUIET_MINUTES` says. A call, about a
minute after it ends.

**Without Docker** you need Node.js 24. In the folder of the connector, `node build-sdk.mjs` prepares the client of YapYeti, and
`node --env-file=.env connector.mjs` starts it.

**For another instance**, start another connector with its own file, such as `.env.sales`:
`SETTINGS=.env.sales docker compose -p yapyeti-crm-sales up -d --build`. Never start two for the same instance: each one has its
own memory, and everything would be logged twice.

### Check the key

This only reads. It creates and changes nothing in the CRM, and does not show what it reads:

```bash
docker compose run --rm --build connector node check.mjs
```

```text
hubspot (api.hubapi.com, account 123456), only reading:
  ok  read the contacts
  ok  read the logged messages
  ok  read the logged calls
Nothing was written, so it is not known whether this key can write.
```

Without Docker, `node --env-file=.env check.mjs`. It needs only the key of the CRM: YapYeti can be off.

## Twenty

In its cloud, or in a server of your own. Nothing of your Twenty has to change: no field, no object and no app.

1. In Twenty, make a key: **Settings**, **Developers**, **API Keys**, **Create API key**. Its role has to read and create
   people, notes and the links between them. Only for [erasing a person](#erase-a-person), it also has to **destroy** notes and the
   lines of the timeline (`timelineActivities`), and to **delete** people if you use `--contact`. All of it reaches the people, the
   notes and the history of the whole workspace, and in Twenty who can create can also edit: keep the key as you keep the one of an
   administrator. The **Admin** role can, and also much more.
   A role only for this is better: in the cloud, that needs the Organization plan. It has to see every person: one that sees only some
   would create again the ones that it does not see.

2. In the `.env` of the connector:

   ```bash
   CRM=twenty
   TWENTY_API_KEY=
   # Only for a server of your own. Empty: the cloud, https://api.twenty.com
   TWENTY_URL=https://crm.example.com
   ```

**A Twenty in your internal network**, or without `https`, is refused until you allow its host and its port, and nothing else of that
network:

```bash
TWENTY_URL=http://twenty.internal:3000
OUTBOUND_ALLOWED_HOSTS=twenty.internal:3000
```

With `http` the key goes without encryption: only for a network that is yours.

**If Twenty runs in Docker on the same computer**, give the two of them a network of their own. The one that Twenty has by default also
reaches its PostgreSQL and its Redis, and the connector needs neither. With the `docker-compose.yml` of Twenty, in a
`docker-compose.override.yaml` next to it:

```yaml
services:
  server:
    networks:
      default:
      crm:
        aliases: [twenty-server]

networks:
  crm:
    name: twenty-crm
```

And in the `docker-compose.override.yaml` of the connector, together with what it already has:

```yaml
services:
  connector:
    networks: [default, yapyeti, twenty]

networks:
  twenty:
    external: true
    name: twenty-crm
```

Start Twenty again first, which makes the network. The address is `http://twenty-server:3000`, and it has to be allowed as
`twenty-server:3000`. Do not use `server`: the key could go to any other program of those networks with that name.
If the connector does not join the network of YapYeti, take `yapyeti` out of the list.

`TWENTY_APP_URL` is the address where people open Twenty, for `record`. It is only needed in the cloud, such as
`https://your-company.twenty.com`, or if it is not the one of `TWENTY_URL`.

**What it logs.** Each conversation and each call is a note of the person, `WhatsApp conversation` or `WhatsApp call, incoming`. The
date of the note is the one when it was logged: the real one is its first line. The calls are notes too because the object of the
calls of Twenty only exists since its version 2.72, of 16 December 2026, and has no place for a text.

**Whose it is.** It looks in all the numbers of each person, and not only in the main one. Somebody in the bin is not found, and is
created again. If you merge two people, what comes next goes to the one that stays, if it has the number.

**Once.** The note and its link to the person are two requests. The connector chooses the identifiers of both, always the same ones for
the same conversation: if something is cut between them, it waits two minutes, asks again, and Twenty says that it already has the
note. What was missing is added, and nothing is repeated. Until then, the note is in Twenty without a person.

**How fast.** One request each second, of the 100 a minute that Twenty gives to a whole workspace. A server of your own can change that
limit. A new person with one conversation takes four requests: some 900 new people an hour.

| `problems.crm` says | What to do |
|---|---|
| `Twenty answered 401 …` | The key expired, was deleted, or is of another Twenty. Write a new one in `.env` and `docker compose up -d` |
| `Twenty answered 403 …` | The role of the key lacks something, or the workspace is suspended |
| `The role of this key cannot read the people that it creates …` | Let it read all the people, and start the connector again. Each start with that role creates one person without a conversation: with more than one, [choose which](#when-it-is-not-known-who-it-is) |
| `Twenty answered 402 …` or `409 …` | What the plan of the workspace includes is used up. It tries again each hour |
| `Twenty answered 429 …` | Somebody used all the requests of this minute. Nothing to do |
| `Twenty answered 404` | It is not Twenty who answers, but a proxy in front of it: Twenty is down, or `TWENTY_URL` is not its address |
| `Twenty answered 5…`, or that it does not answer | Twenty is down. Nothing to do |

**To erase a person** deletes for ever the notes that the connector logged of them, also the ones that were in the bin of Twenty or were
left without a person, because somebody deleted them halfway. The notes of others stay. What can remain:

- **The person, in the bin**, with `--contact`. Twenty does not say whether somebody joined them with another person, and from the bin
  they can come back. That is why the answer then says `mayRemain: true`. Look at them there soon, and bring them back or delete
  them for ever: Twenty deletes by itself what has been in its bin for 14 days, or for what the workspace says.
- **What somebody did with the text in Twenty**: a copy in another note, a task or a file is not of the connector.
- **A change to a note just before it is deleted.** Twenty writes its timeline later, in a queue: in a second, or in much more if the
  queue is long. A line that comes while the connector deletes, or later, can stay, and nothing says so.
- **What a note said, in the database of Twenty, if somebody edited it and it was then deleted for ever** before you erased the person:
  by hand, or by Twenty when it empties its bin. Twenty no longer says of which note that history is, does not show its text, and
  refuses to look for it by its text. The connector cannot tell it from the history of other notes and leaves it. `textMayRemain` in
  `status` goes up by one for each of those notes, and the log says `A note was already gone from Twenty`. In doubt it also says it, such
  as when Twenty deleted the note and its answer did not arrive. There is one case that it does not see: the note was edited and deleted
  for ever before the connector knew that it was written, so the connector wrote it again.
- **The event log of a server with ClickHouse**, which Twenty does not need and few have: it copies there what is created and deleted,
  and the connector does not reach it.

**The timeline** of Twenty has a line for each note that is created, linked or edited, and keeps it when the note is deleted. What the
connector writes leaves only a title there, `WhatsApp conversation` or `WhatsApp call`, but if somebody edits the note, its line has
the text that there was before and after. That is why the connector also deletes the lines of each note, and it is the only thing for
which the key needs to destroy `timelineActivities`.

**Without that permission the person is not erased**, and the connector does not say that they are: their notes and their lines stay in
Twenty, with their text, `toRemove` in `status` does not go down to 0, and the log says why. The rest goes on. It is the same if the key
cannot destroy the notes. Change the role, and what was left is taken out by itself, in a day at most.
[The check](#check-the-key) does not see it, because it only reads. The log of the connector says which of these it is:

| The log says | What the role lacks |
|---|---|
| `the role of this key cannot destroy notes` | To see the notes, or to destroy them |
| `… cannot destroy notes with their timeline (timelineActivities), and what it keeps is still in Twenty` | To destroy the lines of the timeline |
| `A note is still in Twenty, and the role of this key cannot see it to destroy it` | A rule of the role hides that note. Twenty answers that it is not there, and its link to the person says that it is |

With such a rule, a note that is in the bin or without a person has no link to be seen, and **it is taken for deleted**: the log
says that it was already gone. A line of the timeline that a rule hides stays too, and nothing says so. Do not hide notes nor their
timeline from this key.

It was made for Twenty 2.75.0. An old one links the notes in another way: [the check](#check-the-key) then says `NO` in the links, and
the connector writes nothing.

## What it logs

| In WhatsApp | In HubSpot |
|---|---|
| A conversation | A WhatsApp message in the activity of the contact, with the date of the first message and all of them inside |
| A call | A call, with who called, how it ended and how long it lasted |
| Somebody new | A contact with their name in WhatsApp and their phone |

In Twenty, [the first two are notes](#twenty).

- **A conversation is cut** at 200 messages, 20,000 characters or 24 hours, and goes on in another one.
- **What arrives late** (the phone was off) is logged apart, with its real date. It looks up to seven days back.
- **Each entry ends with a reference**, `Ref. yy-…`. Do not delete it: it is how the connector knows that it is already there.
- **An ad.** If the person came from an ad of Facebook or Instagram, the entry says its title and its `ctwaClid`.
- **Files** are only mentioned, such as `[Photo]`, with their caption. Groups, statuses, channels and recordings are never logged.
- **An edited or deleted message** is logged as it is when the conversation ends. In one of more than half an hour, a change to its
  oldest messages is seen only once an hour. What is already in the CRM does not change.
- **Who says it.** `←` is what the person writes, and `→ Us` what your account sends. A person can call themselves "Us", but not
  change the arrow.

`LOG_TEXT=false` logs when it was and how many messages, without what they say. `LOG_CONVERSATIONS` and `LOG_CALLS` turn off each
part: when you turn one on again, what happened meanwhile is logged too. What was already waiting to be written goes out as it was.
The rest of the settings are explained in `tools/crm-connector/.env.example`.

The text that goes to the CRM is in English, except the messages.

## When it is not known who it is

**Several contacts with the same phone.** It does not choose. What that person writes waits, up to 30 days, for somebody to
say which one it is:

```bash
docker compose exec connector node ctl.mjs waiting
docker compose exec connector node ctl.mjs decide 15550100200 1234
```

The second one says that this phone is of the contact `1234`. With `new` in place of `1234`, it is none of them, and the
connector creates it. If you join the contacts in the CRM, it finds out by itself in an hour.

The same happens in two more cases:

- **The number in the CRM has no `+` and could be of another country.** If the ones without it are of yours, say it in
  `HOME_COUNTRY_CODE`. Empty, it is the country of the WhatsApp account.
- **The number changed hands**: WhatsApp says that it is of another person now, and the CRM can still have it in the
  contact of the first one. If the first one was also waiting, they have no `phone` in the list: use their `id`, as in
  `decide person:12 1234`.

**A person without a phone.** WhatsApp sometimes gives only a private identifier. What they write waits until their phone is known,
up to 30 days.

## How it goes

```bash
docker compose exec connector node ctl.mjs status
```

| Field | What it is |
|---|---|
| `logged`, `waiting` | What is in the CRM, and what is not yet |
| `toDecide` | People who wait for [somebody to choose](#when-it-is-not-known-who-it-is) |
| `peopleWithoutPhone` | People whose phone is not known |
| `problems` | What is wrong now with YapYeti or with the CRM. `null` is that nothing is |
| `failing`, `errors` | What the CRM refused three times or more, and why. It is tried less and less, once a day at least |
| `toRemove` | What is left to take out of the CRM of people who were erased |
| `textMayRemain` | How many of the entries that were taken out can have left their text in the CRM, where the connector does not reach it. It does not go down, and 0 does not prove that nothing is left: see [Twenty](#twenty) |

`node ctl.mjs record 15550100200`, in the same way, gives the address of the record of a person.

| `problems.crm` says | What to do |
|---|---|
| `HubSpot answered 401` | The key expired, or was replaced. Write the new one in `.env` and `docker compose up -d` |
| `HubSpot answered 403 …` | The key lacks one of the permissions that come next. Add it to the key |
| `HubSpot answered 429 … DAILY` | The account used all its requests of today. It tries again each hour |
| `HubSpot answered 5…`, or that it does not answer | HubSpot is down. Nothing to do |

[With Twenty](#twenty), these are others.

Nothing is lost meanwhile: what is waiting is written when it works again. If HubSpot may have written something and its answer
did not arrive, the connector waits two minutes, looks for the reference in the contact, and writes it only if it is not there.

## Erase a person

```bash
docker compose exec connector node ctl.mjs erase 15550100200 --contact
```

It deletes what the connector knows of them and what it logged in the CRM. With `--contact`, also their contact, only if the connector
created it and nobody joined it with another one, which [Twenty does not say](#twenty). What they wrote before is not logged again; what
they write from then on is.

- HubSpot keeps what is deleted in its recycling bin for up to 90 days. To delete it for ever, do it in HubSpot.
  [Twenty](#twenty) deletes the entries for ever, and the contact goes to its bin.
- YapYeti still has the messages. Delete them there too.
- If it answers `mayRemain: true`, something can still be in the CRM: look for the person there. Either the CRM did not answer when
  the contact was created, and it is not known whether it is of the connector; or the contact is also of another person;
  or it goes to [the bin of Twenty](#twenty); or, in HubSpot, something was logged in a contact that is no longer there.
  It says so only once: the second time, it no longer knows the person.
- If they write again before their contact is deleted, the contact stays, with only what is new.
- If it answers `formerOwners`, the number was of other people before, and they are not erased. If it is one of them who
  asks, use the number that it gives in place of the phone: `erase person:12`.
- `toRemove` in `status` is 0 when it is done. If `textMayRemain` in `status` went up meanwhile, which the answer to
  `erase` cannot know yet, [the text of an entry can remain](#twenty).

## A signed notice, for n8n, Make, Zapier or your own program

With `CRM=webhook`, each conversation and each call goes with a `POST` to `WEBHOOK_URL`, and whoever receives it does the rest:

```json
{
  "id": "yy-0123456789abcdef0123",
  "type": "conversation",
  "instance": "support",
  "contact": { "phone": "15550100200", "name": "Ana" },
  "startedAt": "2026-03-10T09:00:00.000Z",
  "endedAt": "2026-03-10T09:02:00.000Z",
  "title": "WhatsApp conversation",
  "text": "10 Mar 2026, 09:00 to 09:02 (UTC)\n1 received, 1 sent\n…",
  "conversation": { "received": 1, "sent": 1 },
  "ad": null
}
```

A call has `type` `call`, and `call` with `direction`, `outcome`, `durationMs` and `ownNumber`. When a person is erased, one with `type`
`removed` says in `removed` what to take out.

- **Leave out the repeated ones by `id`.** If your answer does not arrive, the same notice comes again with the same `id`.
- **Answer 2xx** in less than 20 seconds, and only when you have it. Anything else is tried again.
- **Check the signature.** `x-yapyeti-signature` is `sha256=` and the HMAC-SHA256, in hexadecimal and with `WEBHOOK_SECRET`, of
  the header `x-yapyeti-timestamp`, a dot, and the body as it arrived. Refuse the ones of more than five minutes ago.
- **Only some fields**, with your names: `WEBHOOK_FIELDS={"phone":"contact.phone","note":"text"}`. `id` and `type` always go, and
  `removed` in the ones that have it.
- **An address of your internal network** has to be allowed in `OUTBOUND_ALLOWED_HOSTS`, as `n8n:5678`.

Here the connector cannot look for the contact: to find it, to create it and to choose between two is up to whoever receives it.

## What it keeps

Its memory is a file in the volume `yapyeti-crm_memory`: the phone and the name of each person, the identifiers of what it logged,
and the text of what is still waiting. The text is deleted when it is logged, and the identifiers of the messages after a month.

**Do not delete it.** Without it, everything since `LOG_SINCE` is logged again, and **who was erased comes back** with what YapYeti
still has of them. In Twenty, what is already there is found by its identifier and is not repeated, except some conversations: the
ones logged when only the phone of the person was known, and not yet their private identifier (LID); and the ones that are now cut in
another place, because something of them had arrived late or `QUIET_MINUTES` changed. The people that it had created are no longer its
own, so `--contact` leaves them. Who was erased comes back all the same.
The log of the connector has no phones, names, messages or keys.

**It is of one account of the CRM.** With the key of another one, such as when you go from a test account to the real one, start with
another memory: `docker compose down -v` deletes this one. If the key is of another account of HubSpot, or of another workspace of
Twenty, the connector writes nothing, and `status` says so. A new key of the same account needs nothing.

**And of one address.** With another `TWENTY_URL`, although it is the same Twenty, the connector does not start with the memory that it
had. Choose the address that will stay before the first start.

## What it costs to YapYeti

It asks for the last 35 minutes each 30 seconds, for the last day each hour, and for the last week each day. After each page
it rests 4 times what it took, 10 seconds at most, and after each round 20 times what YapYeti took to answer in all of it, 5 minutes at
most: a busy server is asked less.

Measured with 200,000 messages in one instance and another 200,000 in the same PostgreSQL, on a computer with a lot of other work:
a page of 100 took 0.1 to 0.2 seconds, and 0.6 the worst one. MySQL was not measured.

## Another CRM

What knows of each CRM is one file, such as `tools/crm-connector/src/adapters/hubspot.mjs`. Another CRM is another file next to it, and
nothing else of the connector changes: `tools/crm-connector/src/contract.mjs` says what it has to do and the steps, and
`test/unit/crm-connector-contract.test.ts` checks that it does it. `tools/crm-connector/src/rest.mjs` already has the key in a header, the
address of each installation, the limit of requests and the reading of errors.

## What is not known yet about HubSpot

Its documentation does not say it, or it can only be seen with an account:

- **What an expired key answers**, except that it is a `401`. The same for a record that is no longer there, which is taken to be a `404`.
- **What a duplicated contact answers.** The pages only speak of the ones with the same email, which the connector never sends. Two
  contacts with the same phone are allowed, and [somebody chooses](#when-it-is-not-known-who-it-is).
- **Whether the key can ask which account it is of.** If not, the connector works and says so in its log.
- **What permissions the messages and the calls need.** The reference gives the same long list for every route. The two of the contacts
  are the ones that it uses in its examples.
- **How the search finds a phone** written in an unusual way. The connector asks for the number without its country code, as the
  page of the search says, and compares the whole number itself.
- **How long a new entry takes to be found** in its contact. The connector gives it two minutes, in `CRM_SETTLE_SECONDS`.
- **How the text looks**, with its line breaks, in the activity of the contact.

So the first time, use a test account, or log one conversation and one call of your own, and look at both in the contact.

## What is not known yet about Twenty

On 28 December 2026 the adapter, which is the part of the connector that asks Twenty, was tried with a real Twenty 2.75.0: empty, on a
server of our own, with invented people. It did what this page says: it finds a number that is not the main one, shows each message in its
line and as plain text, repeats nothing after a cut, takes numbers of Mexico, Brazil, Argentina and Ivory Coast, knows a key that is
wrong, expired or taken back, and waits when the requests are used up. To erase deletes the notes for ever, also from the bin, and the
lines of the timeline that had their text. A key that can no longer see nor destroy the notes, or that can destroy them and not their
timeline, is answered `403` and says so. Of a note that was edited and then destroyed by hand, two lines stay, and Twenty shows neither
what they said nor of which note they are.

What was **not** tried:

- **The whole way**, from a message of WhatsApp to a note in a real Twenty.
- **Its cloud**, with its limits and its plans.
- **A Twenty that is in use**, with many people, its own fields, or other programs that write in it.
- **A role with only what [this page asks for](#twenty).** The one that was tried could read and edit everything, and destroy only the
  notes and the timeline.
- **A role with rules that hide some records**, which is for a paid plan. What this page says of it is deduced from its code.
- **Another version.** The connector knows a repeated note by the message of the error. If that message changes, a note that was cut
  halfway is shown in `errors`, and is not repeated.
- **Which other numbers it refuses.** A number that it takes for impossible stays in `errors`. The connector takes out the 1 that WhatsApp
  puts after the 52 of Mexico, that Twenty would refuse.

`test/crm/twenty-with-docker.sh` is what was run. It starts an empty Twenty with its official images, tries each of these things, and
deletes everything at the end. It needs Linux with Docker 28, and never uses a Twenty that you already have.

## Sources

Pages of HubSpot, read on 26 December 2026, for the version `2026-09` of its API:

- [Service keys](https://developers.hubspot.com/docs/apps/developer-platform/build-apps/authentication/account-service-keys) and
  [permissions](https://developers.hubspot.com/docs/apps/developer-platform/build-apps/authentication/scopes)
- [Use the APIs of objects](https://developers.hubspot.com/docs/api-reference/latest/crm/using-object-apis): the errors for a
  missing permission and for a wrong field, and the recycling bin
- [Search](https://developers.hubspot.com/docs/api-reference/latest/crm/search-the-crm) and
  [contacts](https://developers.hubspot.com/docs/api-reference/latest/crm/objects/contacts/guide)
- [Messages](https://developers.hubspot.com/docs/api-reference/latest/crm/objects/communications/guide) and
  [calls](https://developers.hubspot.com/docs/api-reference/latest/crm/activities/calls/guide)
- [Associations](https://developers.hubspot.com/docs/api-reference/latest/crm/associations/associate-records/guide)
- [Limits](https://developers.hubspot.com/docs/developer-tooling/platform/usage-guidelines) and
  [errors](https://developers.hubspot.com/docs/api-reference/error-handling)
- [Details of the account](https://developers.hubspot.com/docs/api-reference/latest/account/account-information/guide), for the
  address of a record

Of Twenty, its [source code](https://github.com/twentyhq/twenty/tree/twenty/v2.75.0) in the version 2.75.0, of 23 December 2026, and
its [documentation of the API](https://docs.twenty.com/developers/extend/api).
