# Put it in production

What to do before other people depend on it. Follow it in order: each part says how to know that it is done. Start with a YapYeti
[installed with Docker](../README.md#install-it-with-docker) that already [sends and receives](guides/send-and-receive.md), and a
terminal in its folder.

1. [Decide what number you put at risk](#1-decide-what-number-you-put-at-risk)
2. [Give out the right keys](#2-give-out-the-right-keys)
3. [Close the network](#3-close-the-network)
4. [Make copies, and restore one](#4-make-copies-and-restore-one)
5. [Set the limits of messages and calls](#5-set-the-limits-of-messages-and-calls)
6. [Watch it](#6-watch-it)
7. [Tell people](#7-tell-people)

## 1. Decide what number you put at risk

**WhatsApp can restrict or ban a number that is linked in this way**, and nothing here prevents it: not the limits, not the human pace,
not a small number of messages. So decide first what you lose if it happens tomorrow:

- Do not use the only number of a business, nor your own. Use one that you can replace.
- Write only to people who expect it. The others can report you.
- Have another way to reach your customers, and tell them which one it is.
- If you cannot lose the number, use the [official API of Meta](official-channels.md). It is the way that Meta supports, and it charges
  for messages.

If WhatsApp warns of too many messages, YapYeti stops the sends of that account, and does not start them again by itself:
`sendStop` says why. Find out what sent them before you go on. See [Send limits](send-limits.md#refused-sends).

## 2. Give out the right keys

There are two kinds, and they open very different things:

| Key | What it opens | Who has it |
|---|---|---|
| The global key, `AUTHENTICATION_API_KEY` | Every account, and creating and deleting them | You, and nobody else |
| The key of an instance, the `hash` of `instance/create` | Its account: reading, sending, its settings and its send limits, and also deleting it | The program that uses that account |

- **Change the global key** when somebody who had it leaves, or if it was in a message or a screenshot:

  ```bash
  NEW_KEY=$(openssl rand -hex 32)
  sed -i.bak "s/^AUTHENTICATION_API_KEY=.*/AUTHENTICATION_API_KEY=$NEW_KEY/" .env && rm .env.bak
  docker compose up -d --wait
  KEY=$(grep '^AUTHENTICATION_API_KEY=' .env | tail -1 | cut -d= -f2- | tr -d "\"'")
  ```

  The accounts link themselves again, which takes some seconds. Ask with the new key until it says `open`:

  ```bash
  curl http://localhost:8080/instance/connectionState/support -H "apikey: $KEY"
  ```

  ```json
  {"instance": {"instanceName": "support", "state": "open"}}
  ```

  From then on, the old one answers `Unauthorized`. **Whoever had it could also read the key of every instance**, and those are still
  good: if you do not trust them, do with each instance what the next point says, and look at where its webhook goes.

- **The key of an instance cannot be changed.** If somebody else has it, the only way is to delete the instance and create it again,
  which also deletes its messages. So keep it out of the logs, and out of every web page and app.
- **Events carry the key of the instance.** If the program that receives them does not need it, write
  `AUTHENTICATION_EXPOSE_IN_FETCH_INSTANCES=false`. The list of instances does not show the keys either: keep each `hash` when you create
  the instance. Your bots get the key too, unless `.env` has `CHATBOT_SEND_INSTANCE_TOKEN=false`, as `.env.example` does.
- `.env` has the password of the database too. Only you should be able to read it:

  ```bash
  chmod 600 .env
  ls -l .env | cut -c1-10
  ```

  ```text
  -rw-------
  ```

## 3. Close the network

1. See what is open. Only the API should have an address, and it has to begin with `127.0.0.1`:

   ```bash
   docker compose ps --format '{{.Name}} {{.Ports}}'
   ```

   ```text
   yapyeti_api 127.0.0.1:8080->8080/tcp
   yapyeti_postgres 5432/tcp
   yapyeti_redis 6379/tcp
   ```

   With `0.0.0.0`, everybody who reaches the computer reaches the API. Docker opens its ports ahead of many firewalls, so do not count
   on the firewall to close it.

2. If other computers use it, put a proxy with HTTPS in front. [Open it to others](../README.md#open-it-to-others) has what it needs:
   the time of waiting, the size of the requests and the secrets of the official channels. If only your own servers use it, let only
   their addresses pass in the proxy.

3. Turn off what you do not use. Change these lines in `.env`. The first one is there with a `#` in front: take it out.

   ```env
   SERVER_DISABLE_DOCS=true
   OUTBOUND_ALLOW_PRIVATE_NETWORK=false
   ```

   The first one hides the list of routes. The second one is as it comes: with `true`, whoever has the key of an instance can make the
   server open addresses of your own network. If your webhook is in that network, you need it: then give keys only to people you trust.

   ```bash
   docker compose up -d --wait
   curl -s -o /dev/null -w '%{http_code}\n' http://localhost:8080/docs
   ```

   ```text
   404
   ```

4. From another computer, without your VPN, check that `http://` with the address of your server and `:8080` does not answer, and that
   your `https://` address does.

## 4. Make copies, and restore one

The database is not enough: **Redis has the only copy of the encryption keys of each session.** Without it, every number has to be linked
again.

1. Make one with [Make a copy](operations.md#make-a-copy). It has to end with `copy good`. The API stops meanwhile.
2. Take it out of the server, encrypted: it has the keys and the messages.
3. [Restore it](operations.md#restore-a-copy) once in another computer **without internet**. A copy that was never restored is not a copy,
   and two servers with the same session close it.
4. Do the first two every day, and before each [update](operations.md#update).

## 5. Set the limits of messages and calls

A program with an error can send the same message a thousand times. These limits are what stops it.

- **Messages.** See the ones of each account. `null` in `sendLimits` is an account without limits: the ones that come from Evolution API
  are like that:

  ```bash
  curl http://localhost:8080/settings/sendLimits/support -H "apikey: $KEY"
  ```

  ```json
  {"sendLimits": {"perMinute": 10, "perDay": 200, "unknownPerDay": 3, "typingMs": 3000}, "sendStop": null}
  ```

  Set what you really send, and little more. The four go together, because each request replaces them all. If the
  answer also had [`pace`](send-limits.md#human-pace), send it too, or it is turned off:

  ```bash
  curl -X POST http://localhost:8080/settings/sendLimits/support \
    -H "apikey: $KEY" -H 'content-type: application/json' \
    -d '{"perMinute": 10, "perDay": 100, "unknownPerDay": 3, "typingMs": 3000}'
  ```

  Creating groups and adding people to them have no limit. Your program has to space them out.

- **Calls**, if you use them. Nobody can be called until you say who, and only the global key can change it. Each provider charges by the
  minute, so set how many a day:

  ```bash
  curl -X POST http://localhost:8080/voip/settings/support \
    -H "apikey: $KEY" -H 'content-type: application/json' \
    -d '{"limits": {"allowedDestinations": ["15550100001"], "maxCallsPerDay": 20, "maxAnswersPerDay": 20}}'
  ```

  ```json
  {"settings": {"limits": {"allowedDestinations": ["15550100001"], "maxCallsPerDay": 20, "maxAnswersPerDay": 20}}}
  ```

  [Limits](voice/README.md#limits) has the rest. Put a limit of money in your provider too.

## 6. Watch it

- **That each number is linked.** The API can be healthy with every number disconnected. Leave the key of the instance, and not the
  global one, in a file that only you can read:

  ```bash
  install -m 600 /dev/null support.key
  curl -s "http://localhost:8080/instance/fetchInstances?instanceName=support" -H "apikey: $KEY" \
    | sed -n 's/.*"businessId":[^{}]*"token":"\([^"]*\)".*/apikey: \1/p' > support.key
  test -s support.key && echo "The key is in support.key"
  ```

  ```text
  The key is in support.key
  ```

  If it does not say it because you have hidden the keys, write `apikey: ` and the `hash` of the instance in that file.

  Run this from your monitoring every few minutes, for each instance:

  ```bash
  curl -s http://localhost:8080/instance/connectionState/support -H @support.key | grep -q '"state":"open"' &&
  echo "support is linked" || echo "support is NOT linked"
  ```

  ```text
  support is linked
  ```

  [Know that a number is connected](operations.md#know-that-a-number-is-connected) says what to do if not. Look also at `sendStop`, above:
  with something in it, the account receives and does not send.

- **The disk.** Docker does not limit its logs, and the messages stay until you delete the instance. So do the calls and
  the recordings, unless you set how many days to keep them. [Logs](operations.md#logs) and
  [What fills the disk](operations.md#what-fills-the-disk-and-what-stays-after-deleting) say how to limit each one.
- **The versions.** Read the [CHANGELOG](../CHANGELOG.md) before each [update](operations.md#update), and build the image again now and then
  to get the [security fixes of the system](operations.md#security-fixes-of-the-system).

## 7. Tell people

- **The people who write to you.** You keep their messages, their numbers and maybe their voice. Find out what the law that applies to you
  asks for, how long you can keep them, and how to delete those of one person:
  [what stays after deleting](operations.md#what-fills-the-disk-and-what-stays-after-deleting).
- **The people who call**, if a machine answers or the call is recorded. YapYeti gives no notice by itself.
- **The administrators of your system**, that it uses Evolution API. The [license](../README.md#license) asks for it, also in a closed
  project.

Something does not work: [Problems and what to do](troubleshooting.md).
