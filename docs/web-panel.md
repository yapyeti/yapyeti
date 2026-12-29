# A panel in the browser

People open a page, sign in with a user and a password, see if WhatsApp is connected, read the chats and answer with text. Each
person who writes has a card, with the labels and the notes of the team, and with the phone in the browser they can be called from
there. It is a small service apart, in `tools/web-panel/`:
YapYeti does not change, and whoever does not want it does not install it.

> **It is a first version.** It is tested with a real Chromium and a YapYeti with a simulated WhatsApp. **It is not verified with a
> real account**, nor in Safari, Firefox or a mobile. Its image of Docker is verified from nothing, updated from 3.1.0, with a
> copy put back, and with one call: the phone in its own container, the voice in both directions and a simulated YapYeti. The rest of
> the calls are tested without Docker.

- **The key of the instance never reaches the browser.** The service keeps it, and asks the API.
- **One number for each panel.** For another instance, start a second panel with its own `.env`, port and name of project.
- **It only writes text, and only in a chat that is there.** It does not start chats with new numbers, not even with who calls, nor
  send files.
- **It calls and answers only if you also have [the phone in the browser](voice/browser-phone.md)**: see
  [Calls inside the panel](#calls-inside-the-panel).
- **The labels and the notes stay in the panel.** Neither WhatsApp nor YapYeti has them, and the person does not see them. They are
  not the labels of WhatsApp Business. See [where they are kept, and how to copy them](#labels-and-notes).
- **It does not show buttons, lists nor polls**, nor what somebody chose in them. In their place it says so, and to look in WhatsApp
  on the phone. It shows text, photos, sound, places, contacts and reactions, and gives videos and documents to download.

## Set it up

You need Docker and an instance. It does not need to be linked to WhatsApp yet: an owner can do it from the panel.

1. In the folder of YapYeti, make the `.env` of the panel:

   ```bash
   cd tools/web-panel &&
   { [ -f .env ] || install -m 600 .env.example .env; }
   ```

   If it shows an error, solve it before you go on: the next orders are for that folder. Fill in `YAPYETI_URL`, `INSTANCE` and
   `INSTANCE_KEY` with the key of that instance. **With the global key it does not start.**

2. Make a user. It asks for a password of 12 characters or more, and gives a line without it:

   ```bash
   docker build -t yapyeti-web-panel -f Dockerfile ../.. &&
   docker run --rm -it yapyeti-web-panel node user.mjs ana
   ```

   Put the line in `PANEL_USERS`, and `ana` in `PANEL_OWNERS`. For more people, separate the lines with commas.

3. Start it. **If YapYeti runs in Docker on this machine**, it has to be running already, and both share a network:

   ```bash
   ls docker-compose.override.example.yaml &&
   { [ -f docker-compose.override.yaml ] || cp docker-compose.override.example.yaml docker-compose.override.yaml; } &&
   docker compose up -d --build
   ```

   If you already had a `docker-compose.override.yaml` there, it is not replaced: add to it the lines of the example. The
   network is `yapyeti-connectors`; for another one, write its name in `.env` as `EVOLUTION_NETWORK`.

4. Open `http://localhost:8096` on the same computer, and sign in.

### Without Docker

With Node.js 22 from 22.24, 24 from 24.24, or any from 26.15, in the folder of YapYeti. The ones before go on reading what
comes from a connection that the panel has already closed, and whoever reaches its port, without a password, can fill the
memory.

The second order makes the client that the panel uses:

```bash
cd tools/web-panel &&
npm ci --no-audit --no-fund &&
npx tsc -p ../../sdk/typescript &&
node user.mjs ana
```

The user that starts it has to be able to write in this folder: the labels and the notes go in `data`, or where `DATA_DIR` says.

Then start it with `npm start` and the variables of `.env.example` in its environment, for example with
`node --env-file=.env panel.mjs`. `YAPYETI_URL` is `http://127.0.0.1:8080` by default. `HOST` and `PORT` change where it
listens: by default, `127.0.0.1` and 8096.

### Update it

In the folder of YapYeti. The labels and the notes stay, and everybody signs in again:

```bash
git pull &&
cd tools/web-panel &&
docker compose up -d --build
```

**If you start the panel with a `docker-compose.yaml` of your own**, give it the volume of the one that is here,
`cards:/panel/data`. Without a folder where it can write, it does not start.

### Open it to other computers

Put a proxy with HTTPS in front of the port 8096. With [Caddy](https://caddyserver.com), which gets the certificate by itself:

```text
panel.example.com {
    reverse_proxy 127.0.0.1:8096
}
```

In the `.env` of the panel, and then `docker compose up -d`:

```env
PANEL_URL=https://panel.example.com
TRUST_PROXY=true
```

- `PANEL_URL` has to be exactly the address that people open. From any other, the page cannot sign in.
- With another proxy, add the address of whoever connects at the end of `X-Forwarded-For`, as Caddy and nginx
  (`$proxy_add_x_forwarded_for`) do, and let answers stay open: the one with the new messages never ends, with something new every
  15 seconds.

## The two roles

| | Owner | Team |
|---|---|---|
| Read the chats and answer | Yes | Yes |
| See the cards, and make, change and delete notes and labels | Yes | Yes |
| Delete at once all that is written of a person | Yes | No |
| See if WhatsApp is connected, and with which number | Yes | Yes |
| The QR, the code and the restart of the connection | Yes | No |
| See and change [who can be called](#who-can-be-called) | Yes | No |

Owners are the names of `PANEL_OWNERS`. **Whoever sees the QR can link the account to another phone**, so the service refuses it to
the rest, whatever the page shows.

## Labels and notes

**Card**, in a chat, opens the one of that person: the name, the number, the labels, and the notes with who wrote them and when.
Groups have none. In the list of chats, the button of the label leaves only who has it, and the box looks for a name or a number
among all the chats that the panel has.

- **Two people at once do not write over each other.** If somebody changed a note while you were changing it, the panel shows both
  texts, and you choose: save yours over it, save yours as another note, or leave it. Nor is a note deleted if somebody changed it
  after you read it: the panel shows it as it is now, and asks again. Only **Delete everything about this customer**, of an owner,
  does not look at that.
- **Everybody of the team can change and delete the notes and the labels of the others**, and each note says who wrote it and who
  changed it last. There is no history: what is deleted is not recovered.
- **To delete a label takes it off everybody.** The page says of how many people before.
- **A note has up to 10,000 characters**, and a person up to 1,000 notes. There are 200 labels at most, of 40 characters. All of it
  takes up to 1 GB of disk: from there on the panel says that it cannot save.
- **Do not write passwords or card numbers in a note**: they are kept without encryption.

### Who is who

The card is of the person and not of the chat. WhatsApp can know somebody by the number and by a private address, and the two are
one card as soon as it says, with a message, that they are the same.

- **If a number changes hands**, or WhatsApp contradicts itself, the panel no longer knows who is who. It separates the two
  addresses, each one keeps what was written with it, and the card says that the notes may be about who had the number before.
- **Whoever changes to another number has another card.** WhatsApp does not say that it is the same person.

### Where they are kept, and how to copy them

In one file, `cards.sqlite`: in Docker, in the volume `cards` of the panel; without Docker, in the folder `data` of
`tools/web-panel`. The copy of YapYeti does not have it. It is still there after a restart, an update and `docker compose down`.
**`docker compose down -v` deletes it.**

**It has names, numbers and notes, without encryption.** Only the user of the panel can read it, and the copy is as private as it.

To make a copy, in `tools/web-panel`. The panel stops for as long as it takes:

```bash
export COPY="$HOME/yapyeti-panel-$(date +%Y%m%d-%H%M%S).tgz"
(
  set -e
  umask 077
  docker compose stop panel
  docker compose run --rm -T --no-deps panel tar -czf - -C data . < /dev/null > "$COPY"
  tar -tzf "$COPY" > /dev/null
  tar -tzf "$COPY" | grep cards.sqlite > /dev/null
  echo "copy good: $COPY"
)
docker compose up -d
```

If it does not say `copy good`, there is no copy. To put one back, write its name in the first line. **It deletes the labels and the
notes that there are now**, unless the copy is cut or is of something else: then it stops before touching anything.

```bash
export COPY="$HOME/yapyeti-panel-YYYYMMDD-HHMMSS.tgz"
(
  set -e
  tar -tzf "$COPY" > /dev/null
  tar -tzf "$COPY" | grep cards.sqlite > /dev/null
  docker compose stop panel
  docker compose run --rm -T --no-deps panel sh -c 'rm -f data/cards.sqlite* && tar -xzf - -C data' < "$COPY"
  docker compose up -d
  echo restored
)
```

Without Docker, stop the panel, copy the whole folder `data`, and start it. To put a copy back, do the same the other way round,
with the user that starts the panel. **Do not copy it while the panel runs**: the copy can be half written.

The file is of one instance. With another one in `INSTANCE`, the panel does not start: give each one its own folder.

### Delete what there is of a person

An owner opens the card, and at the end of it **Delete everything about this customer**. The notes, the labels, the name and the
number leave the file, and the panel cannot bring them back. The team can delete the notes one by one, and take off the labels: with
the last one, the name and the number leave too.

- **Look for the number too.** Who has two addresses that the panel does not know to be the same person, or that it separated, has two
  cards, and each one is deleted on its own.
- **The copies that you made before still have it**, and so do the ones that your server makes of its disk. Delete them too, or put
  that person in a list to delete after a restore.
- **The chat stays**, as it is of YapYeti and of WhatsApp.
- The log says who of the team deleted a card, and not of whom.

## Calls inside the panel

With it, whoever has the panel open hears that somebody calls, sees who, and answers there, with the card of that person beside. A chat
and a card have the button **Call**. The calls are made by [the phone in the browser](voice/browser-phone.md), which stays as it is:
the panel is one more of its users. **Without these settings there is nothing of calls in the panel.**

1. [Set up the phone](voice/browser-phone.md#set-it-up), for the same instance, and make a call with its own page. What does not work
   there will not work here.

2. Make a user of the phone only for the panel, with a password of 16 characters or more that nobody has to remember. In the folder of
   YapYeti:

   ```bash
   cd tools/voip-browser-phone &&
   docker run --rm -it yapyeti-voip-phone node user.mjs panel
   ```

   Add the line to `PHONE_USERS`, with a comma, in the `.env` of the phone, and apply it with `docker compose up -d`. It signs out
   whoever is in the phone.

3. In the `.env` of the panel:

   ```env
   PHONE_PAGE_URL=https://phone.example.com
   PHONE_SERVICE_URL=http://phone:8100
   PHONE_USER=panel
   PHONE_PASSWORD=
   ```

   `PHONE_PAGE_URL` is the `PHONE_URL` of the phone, **exactly**, or `http://localhost:8100` if it is empty there: the phone only lets
   in who comes from its own address. `PHONE_SERVICE_URL` is where the panel reaches it. `http://phone:8100` is for both in Docker on this
   machine, each one with its `docker-compose.override.yaml`; without Docker it is `http://127.0.0.1:8100`.

4. Apply it with `docker compose up -d` in `tools/web-panel`, and look at `docker compose logs`: when somebody opens the panel it says
   `the phone inside the panel: ready`.

What to know of the calls:

- **The browser only gives the microphone in `https`, or in `localhost`.** From another computer or a mobile, the panel needs
  [an address with HTTPS](#open-it-to-other-computers), and the proxy has to let WebSockets through, as Caddy does. nginx needs
  `proxy_http_version 1.1` and the headers `Upgrade` and `Connection`.
- **Press something in the page after you open it.** Until then the browser does not let it sound, and a call is only seen: it says so,
  with a button.
- **It rings for everybody**, also in the page of the phone and in the mobile of the account. The first who answers has the call. **To
  decline is for everybody too**, and for who calls. If YapYeti cannot decline it, it goes on ringing, and the page of who pressed says
  so after ten seconds.
- **For the phone, all the team is one user.** Its limits are shared: ten calls a minute (`CALLS_PER_MINUTE`), one call at once, and the
  calls of a day and the numbers that can be called, which are in [YapYeti](voice/README.md#limits). An owner changes
  [who can be called](#who-can-be-called). One person can use up the calls for the rest. While somebody talks, whoever answers another call is told that the line is busy, and it goes on ringing.
- **There is no history of calls.** A missed one is told in the pages that are open, until each person closes it. So is one that
  somebody answered in the panel, if whoever called gave up before they could talk. Whoever comes in later, or was without a network
  or without the phone while it rang, has to look in the mobile. Write in a note what matters.
- **Who calls and never wrote also has a card**: what you write in it stays, and it is found by the number. You can call them, and not
  write to them until they write. It is the same with somebody whose messages YapYeti does not have.
- **A call can outlive the session**, one hour at most. When it ends, the person signs in again, and writes the note in the card.
- **Update or stop the panel without anybody talking**: it cuts the calls that go through it. So does to sign out, in any tab of that
  session.
- The log says who of the team called, answered or declined, and not with whom.

### Who can be called

At first nobody can. An owner chooses it in the panel, and it counts from the next call, also in the page of the phone:

- **Only these numbers**, those of a list.
- **Any number.** Whoever signs in to the phone can then call anyone from this WhatsApp, and **calling strangers can make WhatsApp
  restrict the number**.

The panel only has the key of its instance, so whoever runs the server lets it change this, once:

1. Update YapYeti first, and then the panel. An older YapYeti only lets the panel show it.

2. With the **global** key and the name of the instance, `support` here:

   ```bash
   curl -X POST http://localhost:8080/voip/settings/support \
     -H 'apikey: <global key>' -H 'content-type: application/json' \
     -d '{"limits": {"instanceCanChange": true}}'
   ```

   It changes nothing of who can be called. To let the panel choose more calls at the same time than there are now, send also
   `"instanceMaxConcurrentCalls": 3`, the most that can be chosen. The phone in the browser has one line for all, so it only helps other programs.

3. In the panel, an owner opens the menu, at the top, and **Call settings**. There they choose **Only these numbers** or **Any
   number**, which asks once if they are sure, and add and remove numbers, with the country code. The list is kept while any number can
   be called, and is there when they go back to it. It holds 1,000 entries, and any number counts as one: with a full list, remove one
   first.

To do the same without the panel, with the key of the **instance**:

```bash
# Any number, and back to the list
curl -X POST http://localhost:8080/voip/limits/support \
  -H 'apikey: <instance key>' -H 'content-type: application/json' -d '{"add": ["*"]}'
curl -X POST http://localhost:8080/voip/limits/support \
  -H 'apikey: <instance key>' -H 'content-type: application/json' -d '{"remove": ["*"]}'

# A number more, and one less
curl -X POST http://localhost:8080/voip/limits/support \
  -H 'apikey: <instance key>' -H 'content-type: application/json' \
  -d '{"add": ["15550100001"], "remove": ["15550100000"]}'
```

- **Any program that has the key of that instance can change it too**, not only the panel. Give the permission only if you trust all of
  them, such as a bot or n8n.
- **It gives nothing else.** With that key nobody can give themselves the permission, nor change the calls of a day or how long they last:
  those [limits](voice/README.md#limits) still count with any number.
- To take the permission away, send `"instanceCanChange": false` with the global key. What was chosen stays as it is: to close it, send
  also `"allowedDestinations": []`.
- The team does not see the list nor change it. If a call is refused, the page tells them to ask an owner, and gives an owner the button
  to change it.
- Each change is in the log of the panel, with who made it, and in that of YapYeti. Of a number there are only its last digits.

## What to know

- **A new message is on the page in about three seconds** (`POLL_SECONDS`). The service asks the API once for all the pages, and
  only while one is open. The webhook of the instance is not touched.
- **To open a chat does not mark it as read.** The button does, and so does to answer. The other person sees it, and YapYeti also
  takes as read all that came before in that chat. If the answer does not go out, the chat is not marked.
- **A message can take a minute to go out**, as YapYeti spaces them: see [Send limits](send-limits.md). It goes out even if the page is
  closed.
- **“It may have been sent.”** If the answer is lost, nobody knows whether the message left. The panel says so and does not send it
  again: look at the phone, and decide.
- **A person with two addresses is one chat.** WhatsApp can know somebody by the number and by a private address. The panel puts both
  in one when a message, or WhatsApp, says that they are the same. If that is ever contradictory, they stay apart.
- **If a bot answers in the same instance**, it answers in the same chats. The panel does not stop it.
- **Files.** Up to 20 MB. Photos in JPEG, PNG or WebP, and sound, are seen in the page. Everything else is only to download, whatever the
  message says that it is. The panel does not look for viruses.
- **The number and the name are data of the other person.** Whoever signs in sees them, and the messages. They are not in the log of
  the service, which does have the user who signs in and who connects WhatsApp.
- **Everybody of the team sees what the others are sending**, and with which user.
- **It shows the 5,000 chats with something newest**, and among them it looks for a name or a number. Whoever has labels or notes is
  also found when their chat is older. The first search after a start reads them all from YapYeti: with 5,000, some seconds.
- **Passwords.** Ten wrong ones from the same address, forty from the same IPv6 network, or fifty with the same name, stop that
  address, network or name for fifteen minutes. Behind a proxy without `TRUST_PROXY=true`, all the people share one address.
- **Each connection makes one request at a time**, as browsers and proxies do. One that sends the next before the answer is cut, and
  so is one that asks without `Host`, with `Expect`, or with a body in pieces (`Transfer-Encoding`).
- **The password of each person is checked once at a time.** If two devices sign in as the same person in the same instant, one has
  to try again. Four passwords are checked at once among all: while four different people sign in, the next one has to try again,
  and whoever knows a name can delay that person some seconds.
- **Each person has a limit**: ten pages open, 60 requests at once and then five a second, 30 messages waiting, and three lines of calls. There are 200
  pages at most among all. A page that does not read what it is sent is cut.
- **YapYeti has to store the messages**, as it does unless somebody changed it: with `DATABASE_SAVE_DATA_NEW_MESSAGE=false` none is
  seen, and with `DATABASE_SAVE_MESSAGE_UPDATE=false` nobody knows if they were delivered or read.
- **Sessions last 12 hours** (`SESSION_HOURS`), and are in memory: when the service starts again, everybody signs in again, and the
  messages that were not sent are no longer there. Who is on a call can finish it, for one more hour at most. To take somebody out, take their line out of `PANEL_USERS` and start it again.
- **When it stops, it waits** for the messages that are on their way, up to a minute and a half.

## If something fails

| What happens | Where to look |
|---|---|
| It does not start | `docker compose logs` says which setting. With `https`, `TRUST_PROXY` has to be `true` or `false` |
| It does not start, and the log says `DATA_DIR cannot be used` | The reason comes after it: the folder is not of the user of the panel, another panel is using it, or it is of another instance |
| It says that the panel cannot save anything | The disk is full, `cards.sqlite` has 1 GB, or the folder of `DATA_DIR` can no longer be written. The log has the reason |
| It starts again and again, and the log says that it is the global key | `INSTANCE_KEY` has to be the key of the instance |
| The page says `refused` | `INSTANCE` and `INSTANCE_KEY`: YapYeti does not take them |
| The page says `unreachable` | `YAPYETI_URL`. In Docker, `127.0.0.1` is the container of the panel |
| It cannot sign in, with `otherOrigin` | `PANEL_URL` is not the address that is open |
| It does not start, and the log says `For the phone inside the panel, set also` | The four settings of the phone go together, or the three of the service, the user and the password stay empty |
| It says that the panel cannot sign in to the phone | `PHONE_USER` and `PHONE_PASSWORD`, and `PHONE_PAGE_URL`, which has to be the `PHONE_URL` of the phone. The panel tries again after five minutes, or when it starts again |
| It says that the phone does not answer | `PHONE_SERVICE_URL`, and that the phone runs. In Docker, that both have their `docker-compose.override.yaml` |
| It says that calls to this number are not allowed | An owner changes [who can be called](#who-can-be-called) |
| **Call settings** only shows who can be called | Whoever runs the server has to [allow it](#who-can-be-called), or YapYeti has to be updated |
| It rings, and to answer or to call says that the line could not be opened | The proxy does not let the WebSocket through, or `PANEL_URL` is not the address that is open |
| Nothing loads with several tabs open | Without HTTPS, a browser opens six connections, and each tab uses one all the time |
