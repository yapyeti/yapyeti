# Channels, albums, pinned messages, call links and join requests (Baileys)

Usual `apikey` header, Baileys instances only (400 on the others). Errors as in [communities.md](communities.md#errors).

The examples use these:

```bash
URL=http://localhost:8080
INSTANCE=support
KEY='the key of the instance'
```

## Channels

Routes `/newsletter/<name>/:instanceName`. `N` stands for `120363000000000003@newsletter`.

| Route | Example | Answer |
|---|---|---|
| POST `create` | `{"name":"Offers","description":"Every Monday"}` | Channel data |
| GET `find` | `?newsletterJid=N` or `?inviteCode=AbCdEfGhIjKlMnOpQrStUv` | Channel data, 404 if there is none |
| GET `messages` | `?newsletterJid=N&count=20` (1–100, optional `after`, a `serverId`, and `since` in unix seconds) | `{messages:[{id, serverId, timestamp, type, views, reactions, message}]}` |
| POST `follow` | `{"newsletterJid":"N"}` | `{newsletterJid, following}` |
| POST `unfollow` | `{"newsletterJid":"N"}` | `{newsletterJid, following}` |
| DELETE `delete` | `{"newsletterJid":"N"}` | `{newsletterJid, deleted}` |
| POST `publish` | `{"newsletterJid":"N","text":"We open on Monday"}` or `{"newsletterJid":"N","mediatype":"image","media":"https://example.com/poster.jpg","caption":"Poster"}` | The message sent |

* **`delete` is permanent:** WhatsApp has no way back, and afterwards `find` answers 404. This API first reads the channel,
  and answers 400 without sending anything if this account is not its owner; being an administrator is not enough.
  How WhatsApp marks the owner is untested on a real account: if it differs, nothing is deleted. `deleted: true` means
  that WhatsApp no longer finds it; `null`, that it did not refuse but this could not be confirmed. After `null`, or a
  504 with `outcomeUnknown: true`, check with `find` before repeating. `nothingSent: true` means nothing changed.
* `mediatype` is `image` or `video`, and `media` a URL or base64. Links in a text carry no preview.
* `messages` gives the latest posts, or the ones after `after`. Adding `since` gives instead the views and reactions
  that changed since then, with `message: null`. `since` without `after` is a 400: according to Baileys, WhatsApp does not answer it.
* A post without content, or one that cannot be read, has `message: null`. If WhatsApp does not answer in 15 seconds,
  `messages` ends with a 504 and code 408; it only reads, so it can be repeated.
* Posts are asked for as WhatsApp Web does, with a Baileys fix that no release has yet ([patches](../patches/README.md)).
  **Unverified against a real channel.**
* Creating channels has no cap. Posts, pins and albums go through the [send limits](send-limits.md) of the instance:
  a full quota is a 429 with `Retry-After`, and a suspended instance a 400. An album counts as one message.

## Albums

```bash
curl -X POST "$URL/message/sendAlbum/$INSTANCE" -H "apikey: $KEY" -H 'Content-Type: application/json' \
  -d '{"number":"34600000001","medias":[{"mediatype":"image","media":"https://example.com/1.jpg","caption":"Living room"},{"mediatype":"video","media":"https://example.com/2.mp4"}]}'
```

2 to 30 photos and MP4 videos, sent in order to a chat or group. All files are read first: if one cannot be read,
nothing is sent. Limits: 64 MB per file, 128 MB per album, 60 seconds per download.

It stops at the first file WhatsApp refuses or does not answer to. If any left, the answer is still 201, with those
in `messages` and `failure: {index, code, reason}`; the rest are not sent. **Check `failure`, and do not repeat the
whole album.** If only the announcement left, the request fails and the error carries its key in `album`.

The photos are stored and announced with `send.message`, but not copied to S3 nor added as base64 to the webhook.
`POST /chat/getBase64FromMediaMessage` returns them.

## Pinned messages

```bash
curl -X POST "$URL/message/pinMessage/$INSTANCE" -H "apikey: $KEY" -H 'Content-Type: application/json' \
  -d '{"key":{"id":"3EB0C5","remoteJid":"120363000000000002@g.us","fromMe":false,"participant":"34600000001@s.whatsapp.net"},"action":"pin","duration":"7d"}'
```

`action` is `pin` or `unpin`, `duration` is `24h`, `7d` (default) or `30d`. In a group, `key.participant` is
required for messages of others.

## Call links

```bash
curl -X POST "$URL/call/createLink/$INSTANCE" -H "apikey: $KEY" -H 'Content-Type: application/json' -d '{"startTime":1900000000}'
```

Voice calls only. If WhatsApp gives no link, Baileys may not report the code and the answer is a 502. `startTime` is optional, in unix seconds. Returns `{token, url}`.

## Requests to join a group

```bash
curl "$URL/group/joinRequests/$INSTANCE?groupJid=120363000000000002@g.us" -H "apikey: $KEY"
curl -X POST "$URL/group/updateJoinRequests/$INSTANCE" -H "apikey: $KEY" -H 'Content-Type: application/json' \
  -d '{"groupJid":"120363000000000002@g.us","action":"approve","participants":["34600000001"]}'
curl -X POST "$URL/group/updateJoinApproval/$INSTANCE" -H "apikey: $KEY" -H 'Content-Type: application/json' \
  -d '{"groupJid":"120363000000000002@g.us","mode":"on"}'
```

`updateJoinRequests` returns a `status` per person (`200` is done). Approving people has no cap.

## `confirmed`

Channel posts, album photos and pins wait up to 10 seconds for WhatsApp to accept the message, so a refusal comes
back as an error. `confirmed: false` means no answer came: the message may have been delivered, so do not repeat it
without checking.
