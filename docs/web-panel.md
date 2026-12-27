# A panel in the browser

People open a page, sign in with a user and a password, see if WhatsApp is connected, read the chats and answer with text. It
is a small service apart, in `tools/web-panel/`: YapYeti does not change, and whoever does not want it does not install it.

> **It is a first version.** It is tested with a real Chromium and a YapYeti with a simulated WhatsApp. **It is not verified with a
> real account**, nor in Safari, Firefox or a mobile. The image of Docker is not verified either: the same steps, without Docker,
> are.

- **The key of the instance never reaches the browser.** The service keeps it, and asks the API.
- **One number for each panel.** For another instance, start a second panel with its own `.env`, port and name of project.
- **It only answers, with text.** It does not start chats with new numbers, nor send files.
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

With Node.js 24, in the folder of YapYeti. The second order makes the client that the panel uses:

```bash
cd tools/web-panel &&
npm ci --no-audit --no-fund &&
npx tsc -p ../../sdk/typescript &&
node user.mjs ana
```

Then start it with `npm start` and the variables of `.env.example` in its environment, for example with
`node --env-file=.env panel.mjs`. `YAPYETI_URL` is `http://127.0.0.1:8080` by default. `HOST` and `PORT` change where it
listens: by default, `127.0.0.1` and 8096.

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
| See if WhatsApp is connected, and with which number | Yes | Yes |
| The QR, the code and the restart of the connection | Yes | No |

Owners are the names of `PANEL_OWNERS`. **Whoever sees the QR can link the account to another phone**, so the service refuses it to
the rest, whatever the page shows.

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
- **It shows the 5,000 chats with something newest.**
- **Passwords.** Ten wrong ones from the same address, forty from the same IPv6 network, or fifty with the same name, stop that
  address, network or name for fifteen minutes. Behind a proxy without `TRUST_PROXY=true`, all the people share one address.
- **Each connection makes one request at a time**, as browsers and proxies do. One that sends the next before the answer is cut, and
  so is one that asks without `Host`, with `Expect`, or with a body in pieces (`Transfer-Encoding`).
- **The password of each person is checked once at a time.** If two devices sign in as the same person in the same instant, one has
  to try again. Four passwords are checked at once among all: while four different people sign in, the next one has to try again,
  and whoever knows a name can delay that person some seconds.
- **Each person has a limit**: ten pages open, 60 requests at once and then five a second, and 30 messages waiting. There are 200
  pages at most among all. A page that does not read what it is sent is cut.
- **YapYeti has to store the messages**, as it does unless somebody changed it: with `DATABASE_SAVE_DATA_NEW_MESSAGE=false` none is
  seen, and with `DATABASE_SAVE_MESSAGE_UPDATE=false` nobody knows if they were delivered or read.
- **Sessions last 12 hours** (`SESSION_HOURS`), and are in memory: when the service starts again, everybody signs in again, and the
  messages that were not sent are no longer there. To take somebody out, take their line out of `PANEL_USERS` and start it again.
- **When it stops, it waits** for the messages that are on their way, up to a minute and a half.

## If something fails

| What happens | Where to look |
|---|---|
| It does not start | `docker compose logs` says which setting. With `https`, `TRUST_PROXY` has to be `true` or `false` |
| It starts again and again, and the log says that it is the global key | `INSTANCE_KEY` has to be the key of the instance |
| The page says `refused` | `INSTANCE` and `INSTANCE_KEY`: YapYeti does not take them |
| The page says `unreachable` | `YAPYETI_URL`. In Docker, `127.0.0.1` is the container of the panel |
| It cannot sign in, with `otherOrigin` | `PANEL_URL` is not the address that is open |
| Nothing loads with several tabs open | Without HTTPS, a browser opens six connections, and each tab uses one all the time |
