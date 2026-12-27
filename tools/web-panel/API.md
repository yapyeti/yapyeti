# What the panel gives to its page

For who makes the page. The service of `tools/web-panel` has the users, the key of the instance and all that talks to YapYeti; the
page only talks to this service. To change how the panel looks, change the files of `page/`: nothing here has to change.

- **Every route starts with `/api/`** and answers JSON, except the events and the files. The session is a cookie that the page cannot
  read. There is no key, address of WhatsApp nor secret in any answer.
- **Times are milliseconds** since 1970, as in `new Date(at)`. **A field that is not known is not there**, unless it says `null`.
- **The page needs the same origin.** It cannot load anything from other servers, nor have code or styles inside the HTML: the
  `Content-Security-Policy` refuses them. New files of the page (fonts, images) go in the list `FILES` of `panel.mjs`.
  The browser keeps the fonts and the images for an hour, and asks for the rest each time.

## Everything that others write is text

A message, a name, the name of a file and what a contact is called are chosen by whoever writes to the account. They can have HTML
inside, and they come as they are. **Put them on the page as text (`textContent`), never as HTML.** Make links only of what starts
with `http://` or `https://`, with `rel="noopener noreferrer nofollow"`. The page refuses to turn text into HTML
(`require-trusted-types-for`), so by mistake it fails, and does not run.

## The two roles

|Role|What it can do|
|---|---|
|`owner`|Everything, also connect WhatsApp: the QR, the code and the restart|
|`team`|The chats, to answer and the state. To connect, it gets `403 ownerOnly`|

The service checks the role of each request. To hide a button is only for comfort.

## Routes

|Route|Role|What it does|
|---|---|---|
|`GET /api/session`|anybody|`{user, role}`, or `{user: null}` if nobody is in|
|`POST /api/login`|anybody|`{user, password}` → `{user, role}`. The session that this browser had ends, and its other pages connect again with the new one: ask `GET /api/session` when `ready` comes, as it can be of another person|
|`POST /api/logout`|anybody|Signs out, with all the pages of that session|
|`GET /api/events`|team|[What happens](#events), as it happens|
|`GET /api/about`|team|[Versions, links and the notice of the license](#about)|
|`GET /api/chats?after=`|team|[The chats](#chats), 50 at a time|
|`GET /api/chats/:id/messages?before=`|team|[A conversation](#a-conversation), from the newest message back|
|`POST /api/chats/:id/messages`|team|`{id, text}` → [sends a text](#sending)|
|`POST /api/chats/:id/read`|team|Marks the chat as read. The other person sees it|
|`GET /api/chats/:id/files/:messageId?as=`|team|[The file](#files) of a message|
|`GET /api/sends`|team|`{sends}`: the [sends](#sending) of every chat that wait or were not sent|
|`DELETE /api/sends/:id`|team|Takes away a send that was not sent, or that is not known|
|`POST /api/connection/connect`|owner|`{}` or `{number}` → [the QR or the code](#connecting-whatsapp)|
|`POST /api/connection/restart`|owner|Restarts the connection. The state comes as an event|

`POST` and `DELETE` need nothing special from a page of this service: the browser adds the `Origin` that is checked.

## Loading, in this order

1. `GET /api/session`. Without a user, show the login.
2. Open `GET /api/events` with `EventSource`.
3. When `ready` comes, load the chats, and the open conversation if there is one. **From `ready` on, no new message is missed.**
   Loaded before, one that comes in between would be lost.
4. After that, apply each event over what is there: `chat` by its `id`, `message` by its `id`, `send` by its `id`. **Keep the ones that
   come while something loads, and apply them again over the answer**, which can be from a moment before them.

If the network is cut, `EventSource` connects again by itself and `ready` comes again: load everything again, as in step 3.

**`EventSource` stops for good with an answer that is not 200** (`readyState` is `CLOSED`): too many pages, or the session is over.
Then ask for `GET /api/session` after some seconds and start again.

## Events

|Event|Data|What to do|
|---|---|---|
|`status`|[The state](#the-state), whole|Replace the one that there is. It is the first event, and comes again with each change|
|`ready`|`{}`|Load the chats and the open conversation|
|`message`|`{chatId, message}`|A new [message](#a-message), or one that changed: its state, or it was edited or deleted. Put it by its `id`. The changes are only looked for in the 64 newest messages of the account: an older one is as it is now when its chat is loaded again|
|`chat`|[A chat](#chats)|Put it by its `id`, in the place of its `at`. It can be a chat that was not in the list yet|
|`joined`|`{chatId, oldId}`|Two chats were the same person: see [below](#one-person-two-chats)|
|`send`|[A send](#sending)|Put it by its `id`. With `state: "discarded"`, take it away|
|`reload`|`{}`|Many things changed at once, such as old chats that came, or this page did not read as fast as they came. Load again as with `ready`|
|`beat`|`{}`|Each 15 seconds. If 40 pass without any event, the network is cut|
|`replaced`|`{}`|This user has more than 10 pages open, and this one was the oldest. Close `EventSource`, or it would push out another one|
|`signedOut`|`{}`|The session is over, or it was signed out in another tab. Close `EventSource` and show the login, without losing what was being written|

A new message comes in some 3 seconds: `POLL_SECONDS`, in the settings of the service.

### The state

```json
{
  "yapyeti": "ok",
  "whatsapp": "connected",
  "sending": "ok",
  "account": { "name": "Shop", "number": "15550100000" },
  "history": { "isArriving": true, "percent": 40 }
}
```

|Field|Values|
|---|---|
|`yapyeti`|`checking` for a moment at the start; `ok`; `unreachable`, it does not answer; `refused`, it does not take the key or the instance does not exist, and only whoever has the server can solve it|
|`whatsapp`|`connected`, `connecting`, `disconnected`. If `yapyeti` is not `ok`, it is what was known the last time, or it is not there|
|`sending`|`ok`, or `stopped`: WhatsApp gave a warning, and YapYeti sends nothing until somebody resumes it. It is not done from here: `links.sendLimits` of [About](#about) says how|
|`account`|The name and the number that are linked. Without `number`, none was linked yet|
|`history`|Whether the old chats are still coming, and how much came, from 0 to 100|
|`closed`|Only disconnected, and only if WhatsApp ended the session: `{reason, at}`. `loggedOut`, the phone is no longer linked; `replaced`, another program uses the account; `refused`, WhatsApp does not let it in, as with an account that is banned|

## Chats

`GET /api/chats` → `{"chats": [...], "next": "..."}`, the newest first. If `next` is not `null`, `GET /api/chats?after=<next>` gives
the ones that follow.

```json
{
  "id": "ocbWe_rjuRXeDoSVF2oOMW",
  "name": "Ana",
  "number": "15550100001",
  "isGroup": false,
  "unread": 2,
  "at": 1798290317000,
  "last": { "type": "text", "text": "See you tomorrow", "isMine": false }
}
```

- **`id`** only works while the service runs. After a restart it is another one: do not store it, nor put it in a link to share.
- Without `name`, show `number`. Without both, WhatsApp hides the number: “Hidden number”.
- A group has no `number`, and has no `name` until WhatsApp says it.
- `unread` can be 1 with more of them, if YapYeti gave no count.
- `last` is the last message, with its `text` cut at 200 characters. In a group it can have `author`.
- They are the 5,000 with something newest. The rest is in YapYeti and in the phone.
- There are no channels nor statuses. There are no pictures of people: WhatsApp has them in its servers, and the page does not go there.

### One person, two chats

WhatsApp can know a person by the number and by a private address, and YapYeti keeps a chat for each. The service puts both in one
when it is sure that they are the same person, which can be some time after both were in the list. Then `joined` comes, and next a
`chat` with everything together: take away `oldId`, and **if the open one is any of the two, load `chatId`**, which now also has the messages
of the other. Asking for something with `oldId` keeps working.

## A conversation

`GET /api/chats/:id/messages` → `{"chat", "messages", "sends", "next"}`.

- `messages` come the newest first, up to 64 for each address of the person, and fewer if they are very long.
- If `next` is not `null`, `?before=<next>` gives older ones. **One can come again: put them by `id`.** With `null`, here is where the
  stored messages start.
- `sends` are the ones that went out from the panel and are not finished, or finished a moment ago: see [Sending](#sending).
- **To open a chat does not mark it as read.** `POST /api/chats/:id/read` does, and so does to answer.

### A message

```json
{
  "id": "cmy4fmh2j000113icgmmtghna",
  "ref": "3EB068E511E48B9B357E06",
  "at": 1798290317000,
  "isMine": false,
  "type": "photo",
  "text": "Is it this one?",
  "file": { "type": "image/jpeg", "size": 48213, "canShow": true, "isTooLarge": false },
  "quoted": { "ref": "3EB0907EF070E8D2DB7239", "type": "text", "text": "Which one?" }
}
```

|Field|What it is|
|---|---|
|`id`|To put it in its place and to ask for its file|
|`ref`|The name that WhatsApp gives it. `quoted.ref`, `to` and the `ref` of a send point at it|
|`at`|In whole seconds, so several can have the same one. Then order them by `id`|
|`isMine`|Whether the account wrote it, from here, from the phone or from a bot|
|`state`|Only if it is ours: `sent`, `delivered`, `read` or `failed`. If WhatsApp refuses it in the first instant, YapYeti does not say it, and it stays as `sent`|
|`author`|Only in groups, and not if it is ours: `{name, number}`, or one of them, or none: “Hidden number”|
|`type`|See below. **Show one that is not in the list as `unsupported`**|
|`text`|The text, or what is written under a file|
|`isEdited`|`true` if it was edited|
|`quoted`|The message that it answers, with its text cut at 300 characters|

|`type`|Its own fields|
|---|---|
|`text`||
|`photo`, `sticker`|`file`|
|`voice`, `audio`, `video`|`file`, with `seconds`|
|`document`|`file`, with `name`|
|`location`|`location`: `{name, address, latitude, longitude}`|
|`contact`|`contacts`: a list of `{name, number}`|
|`reaction`|`text` is the emoji, and `to` the `ref` of its message. With an empty `text`, it was taken away. Each person has one for each message: the last one|
|`deleted`|Nothing. Who wrote it does not want it read|
|`unsupported`|Nothing. Buttons, lists, polls, what somebody chose in them, and any other kind. Say that it has to be seen in the phone|

## Files

`GET /api/chats/:id/files/:messageId` gives the file of a message, up to 20 MB. Ask for it when the person presses, and not for all of
them when a chat opens.

- **`file.canShow`** says if the page can show it: photos, stickers and sound. The service looks at the content: if it is not a JPEG,
  PNG or WebP, or a sound, it answers `415 notWhatItSays`, whatever the message says that it is.
- **Everything else is only to download**, with `?as=download`. It always comes as a file to save, and is never opened as a page.
- **Ask for it with `fetch` and use a blob**: `audio.src = URL.createObjectURL(await answer.blob())`. This way an error can be shown,
  and the sound can be moved in time.
- **A voice note that the browser does not know how to play** is asked for again with `?as=mp4`, which changes its format. It takes
  longer.
- `file.type` is what the sender says that it is. It is good to show, and not to decide anything.

## Sending

`POST /api/chats/:id/messages` with `{"id": "<yours>", "text": "..."}` answers `202` at once, with the send:

```json
{
  "id": "123c46d6-1334-4cb1-b47b-d6ecd7237c7c",
  "chatId": "ocbWe_rjuRXeDoSVF2oOMW",
  "by": "ana",
  "text": "It is",
  "at": 1798290318064,
  "state": "sending"
}
```

**It can take a minute**, as YapYeti spaces the messages. How it ended comes in the event `send`, to every page: the whole team sees
what each one is sending. The message goes out even if the page is closed.

|`state`|What it means|What the page offers|
|---|---|---|
|`sending`|It waits, or is on its way|Nothing. It cannot be stopped|
|`sent`|It is in WhatsApp. `ref` is the one of its [message](#a-message), which comes in an event a moment later|Show it once: hide the send when there is a message with that `ref`|
|`notSent`|**It is sure that it did not leave.** `error` says why, and `retryAt` from when it can be sent|Send again, or discard|
|`unknown`|**It may have left.** The answer was lost|Look at the phone. Only then, send again or discard|
|`discarded`|Somebody took it away|Take it away|

- **The service never sends anything again by itself.** To send again is a person who presses, with a new `id`.
- **`id` is yours**, from 16 to 64 letters, numbers, `-` and `_`: `crypto.randomUUID()`. With the same one a message is never sent
  twice, so if the answer to the `POST` is lost because of the network, repeat it with the same `id`. After a `401` do not repeat it:
  the service may have started again, and it no longer remembers. Show it as `unknown`.
- `notSent` and `unknown` stay in `sends`, for the whole team, until somebody calls `DELETE /api/sends/:id`. If the service starts
  again they are lost. `GET /api/sends` gives the ones of every chat, also to say in the list that a chat has one.
- **In a chat they go out in order.** If one is `notSent` or `unknown`, the ones that wait behind it do not go out either:
  `previousNotSent`.
- To send one again, send it first and take away the old one after: if it is refused, the text is not lost.
- When it is `sent`, the chat is marked as read.
- One that was `sending` and is no longer in `sends` when everything is loaded again, without a message with its text from then on, is
  `unknown`.
- **If the text is still in the box after a lost answer, to press again is the same message**: use the same `id` again, or it can go
  out twice. An answer without `error` is not from the service but from a proxy, and it is a lost answer too.

|`error` of a send|What happened|
|---|---|
|`minuteLimit`|The limit of messages in a minute|
|`dayLimit`|The limit of 24 hours, which protects the account|
|`strangersLimit`|The limit of new people in 24 hours|
|`queueFull`, `busy`|Too many messages are waiting|
|`stopped`|YapYeti has the sends stopped: `sending` of [the state](#the-state)|
|`notOnWhatsApp`|That number has no WhatsApp|
|`notInGroup`|The account is not in that group|
|`whatsappFailed`|WhatsApp did not answer before it was sent|
|`refused`|YapYeti does not take the key. Whoever has the server solves it|
|`unreachable`|YapYeti does not answer|
|`previousNotSent`|The one before in that chat was not sent, or it is not known|
|`panelStopped`|The panel was stopped before its turn|

The limits are of YapYeti, for each account: see [Send limits](../../docs/send-limits.md).

## Connecting WhatsApp

`POST /api/connection/connect`, only for an owner. It can take some seconds. It answers one of these:

|Answer|What to do|
|---|---|
|`{"state": "qr", "qr": "data:image/png;base64,..."}`|Show it, on white also with a dark theme|
|`{"state": "code", "code": "1A2B3C4D"}`|Show it: it is typed in the phone|
|`{"state": "waiting"}`|It is not ready yet. Ask again in 3 seconds|
|`{"state": "connected"}`|There is nothing to do|

- **The QR changes each 45 seconds.** While it is on the screen, ask again every 5. When the phone reads it, the event `status` says
  `connected`: stop asking.
- **To use a code, send the number**, with its prefix and only digits: `{"number": "15550100000"}`. While the answer is `waiting`,
  ask again with the same number. It can be asked for with a QR on the screen, and without a number the QR comes back. Another
  number gives another code.
- The QR links the whole account to whoever reads it. It only comes in this answer, never in an event.

## About

```json
{
  "panel": "0.1.0",
  "yapyeti": "3.0.2",
  "notice": "This system uses Evolution API",
  "links": {
    "documentation": "https://…/web-panel.md",
    "license": "https://…/LICENSE",
    "sendLimits": "https://…/send-limits.md",
    "phone": null
  }
}
```

- **`notice` has to be on the page, where an owner sees it.** It is a condition of the [license](../../LICENSE).
- `yapyeti` is `null` if its version cannot be read. The notice stays.
- `links.phone` is the page of the phone in the browser, if whoever has the server set one. Open it in another tab.

## Errors

An error has the status and `{"error": "<code>"}`, and `retryAfter` in seconds if it is worth trying later. The texts are of the page.

|Status|`error`|What happened|
|---|---|---|
|400|`badRequest`|Something is missing, or is not as this document says|
|400|`noText`|The message is empty|
|400|`badNumber`|The number has something else than digits, or no prefix|
|401|`wrongPassword`|The user or the password. It does not say which one|
|401|`signedOut`|Nobody is in, or the session is over|
|403|`ownerOnly`|It is for owners|
|403|`otherOrigin`|The request comes from another page, or `PANEL_URL` is not the address of this one|
|403|`fileBlocked`|The file has the key of the instance inside|
|404|`noChat`|That chat is not known. After a restart of the service, load the chats again|
|404|`noMessage`, `noFile`|That message is not in that chat, or has no file|
|404|`fileGone`|WhatsApp no longer has it. It may be in the phone|
|404|`noRoute`|There is no such route|
|409|`sentBefore`|That `id` was used for another message|
|409|`stillSending`|It cannot be discarded yet|
|409|`disconnected`, `stopped`|Nothing can be sent now: see [the state](#the-state). In a restart, `disconnected` is that there is nothing to restart: connect|
|409|`codeRefused`|WhatsApp gave no code for that number|
|409|`whatsappClosed`|WhatsApp closed the connection and it is not tried again. `closed` of [the state](#the-state) can say why|
|413|`textTooLong`|More than 10,000 characters|
|413|`tooLarge`|The file has more than 20 MB|
|415|`notWhatItSays`|The file is not a photo or a sound that can be shown. It can be downloaded|
|429|`tooManyTries`|Too many passwords. `retryAfter` can be some minutes|
|429|`tooManyRequests`|This user asks for too much at once|
|429|`tooManyPending`|This user has 30 messages waiting or not sent. `GET /api/sends` says which, to discard some|
|500|`failed`|A fault of the panel. Its log says which|
|502|`failed`|YapYeti did not take the request|
|503|`busy`|Too much at once|
|503|`unreachable`|YapYeti does not answer|
|503|`refused`|YapYeti does not take the key, or the instance does not exist|
|503|`notLoaded`|The instance is stopped in YapYeti. Whoever has the server starts it|

## Limits

|What|How much|
|---|---|
|Open pages|10 for each user, 200 in all|
|Requests of a user|60 at once, and then 5 a second|
|Text of a message|10,000 characters|
|Messages waiting or not sent|30 of each user, and 300 in all: then `busy`|
|Reading an answer|20 seconds without taking anything, or 5 minutes in all, and it is cut|
|File|20 MB|
|Session|12 hours, or `SESSION_HOURS`. It is in memory: a restart asks everybody for the password again|

With HTTP/1.1 a browser opens six connections to the same place among all its tabs, and each open panel uses one all the time. **With
six tabs, nothing else loads.** Behind a proxy with HTTP/2, which is what comes with HTTPS in almost all of them, this does not happen.
