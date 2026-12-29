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

A message, a name, the name of a file and what a contact is called are chosen by whoever writes to the account, and the notes and
the labels by whoever is in the team. They can have HTML inside, and they come as they are. **Put them on the page as text (`textContent`), never as HTML.** Make links only of what starts
with `http://` or `https://`, with `rel="noopener noreferrer nofollow"`. The page refuses to turn text into HTML
(`require-trusted-types-for`), so by mistake it fails, and does not run.

## The two roles

|Role|What it can do|
|---|---|
|`owner`|Everything, also connect WhatsApp (the QR, the code and the restart), delete all that was written of a person, and choose who can be called|
|`team`|The chats, to answer, the state, the labels and the notes. For the rest it gets `403 ownerOnly`|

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
|`POST /api/search`|team|`{label, query, after}` → [the chats that somebody looks for](#to-find-somebody), 50 at a time|
|`GET /api/chats/:id/messages?before=`|team|[A conversation](#a-conversation), from the newest message back|
|`POST /api/chats/:id/messages`|team|`{id, text}` → [sends a text](#sending)|
|`POST /api/chats/:id/read`|team|Marks the chat as read. The other person sees it|
|`GET /api/chats/:id/files/:messageId?as=`|team|[The file](#files) of a message|
|`GET /api/chats/:id/card?before=`|team|[The card](#the-card-of-a-person) of a person: labels and notes|
|`DELETE /api/chats/:id/card`|owner|Deletes for ever all the notes and the labels of a person|
|`POST /api/chats/:id/notes`|team|`{id, text}` → adds [a note](#a-note)|
|`POST /api/chats/:id/notes/:noteId`|team|`{text, version}` → changes it|
|`DELETE /api/chats/:id/notes/:noteId?version=`|team|Deletes it|
|`POST /api/chats/:id/labels/:labelId`|team|Puts a label on a person → `{labels}`|
|`DELETE /api/chats/:id/labels/:labelId`|team|Takes it off → `{labels}`|
|`GET /api/labels`|team|`{labels}`: [the labels](#labels) that there are|
|`POST /api/labels`|team|`{name}` → makes one. With a name that there is already, it gives that one|
|`POST /api/labels/:id`|team|`{name, version}` → renames it|
|`DELETE /api/labels/:id?version=`|team|Deletes it, and takes it off everybody|
|`GET /api/sends`|team|`{sends}`: the [sends](#sending) of every chat that wait or were not sent|
|`DELETE /api/sends/:id`|team|Takes away a send that was not sent, or that is not known|
|`POST /api/connection/connect`|owner|`{}` or `{number}` → [the QR or the code](#connecting-whatsapp)|
|`POST /api/connection/restart`|owner|Restarts the connection. The state comes as an event|
|`POST /api/phone/decline`|team|`{id}` → `202`: declines a call for everybody, also for who calls|
|`GET /api/calls/allowed`|owner|[Who can be called](#who-can-be-called)|
|`POST /api/calls/allowed`|owner|One change of it → how it is after|

`POST` and `DELETE` need nothing special from a page of this service: the browser adds the `Origin` that is checked.

Besides these there is [the line of a call](#the-line-of-a-call), which is a WebSocket.

## Loading, in this order

1. `GET /api/session`. Without a user, show the login.
2. Open `GET /api/events` with `EventSource`.
3. When `ready` comes, load the chats, the labels, and the open conversation with its card if there is one. **From `ready` on, no new message is missed.**
   Loaded before, one that comes in between would be lost.
4. After that, apply each event over what is there: `chat` by its `id`, `message` by its `id`, `send` by its `id`. **Keep the ones that
   come while something loads or is saved, and apply them again over the answer**, which can be from a moment before them.

If the network is cut, `EventSource` connects again by itself and `ready` comes again: load everything again, as in step 3.

**`EventSource` stops for good with an answer that is not 200** (`readyState` is `CLOSED`): too many pages, or the session is over.
Then ask for `GET /api/session` after some seconds and start again.

## Events

|Event|Data|What to do|
|---|---|---|
|`status`|[The state](#the-state), whole|Replace the one that there is. It is the first event, and comes again with each change|
|`ready`|`{}`|Load the chats, the labels, and the open conversation with its card|
|`message`|`{chatId, message}`|A new [message](#a-message), or one that changed: its state, or it was edited or deleted. Put it by its `id`. The changes are only looked for in the 64 newest messages of the account: an older one is as it is now when its chat is loaded again|
|`chat`|[A chat](#chats)|Put it by its `id`, in the place of its `at`. It can be a chat that was not in the list yet. Without `at`, only its `labels` are new, and the rest stays as it was. If it was not there, it does not go in the list: it is somebody with labels or notes and without a chat|
|`joined`|`{chatId, oldId}`|Two chats were the same person: see [below](#one-person-two-chats)|
|`send`|[A send](#sending)|Put it by its `id`. With `state: "discarded"`, take it away|
|`note`|`{chatId, note}`|[A note](#a-note) of a person that is new, or changed. With `isDeleted`, take it away: it only has its `id`, and `by`, who deleted it|
|`labels`|`{labels}`|[The labels](#labels) that there are, all of them: one was made, renamed or deleted, or its `people` changed|
|`forgotten`|`{chatId}`|An owner deleted all the notes and the labels of a person|
|`reload`|`{}`|Many things changed at once, such as old chats that came, or this page did not read as fast as they came. Load again as with `ready`|
|`phone`|`{line, rings}`|[The phone](#calls), whole. Only if there is one inside the panel: it comes before `ready`, and with each change|
|`ringEnd`|`{id, reason, number, chat}`|A call no longer rings. [Why](#who-calls)|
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
  "labels": ["h0TzUTlyRaB6bD8k"],
  "unread": 2,
  "at": 1798290317000,
  "last": { "type": "text", "text": "See you tomorrow", "isMine": false }
}
```

- **`id`** only works while the service runs. After a restart it is another one: do not store it, nor put it in a link to share.
- Without `name`, show `number`. Without both, WhatsApp hides the number: “Hidden number”.
- A group has no `number`, and has no `name` until WhatsApp says it.
- `labels` are the ids of [its labels](#labels). A group has none.
- `unread` can be 1 with more of them, if YapYeti gave no count.
- `last` is the last message, with its `text` cut at 200 characters. In a group it can have `author`.
- They are the 5,000 with something newest. The rest is in YapYeti and in the phone.
- There are no channels nor statuses. There are no pictures of people: WhatsApp has them in its servers, and the page does not go there.

### To find somebody

`POST /api/search` with `{"label": "<id>", "query": "<text>"}` gives, among all the chats that the service knows, the ones with that
label, and with that text in the name or in the number. It takes one of the two, or both. The answer is as the one of the chats, and
`after` has the `next` of the one before.

- It is a `POST` because proxies write the addresses in their log, and there would be the names and the numbers of people.
- The page has only the first chats, so it cannot look for the rest by itself. The first time, the service may still have to read them,
  and it takes longer.
- `query` has 120 characters at most. Capitals and accents are the same as without them. It is compared with the number if it only
  has digits, spaces and signs.
- **With `label` or `query` there can be people without a chat**: they have labels or notes, and WhatsApp has no messages of them, or
  they are too old. They come at the end, without `at` nor `last`. Their card opens the same, and their conversation is empty.

### One person, two chats

WhatsApp can know a person by the number and by a private address, and YapYeti keeps a chat for each. The service puts both in one
when it is sure that they are the same person, which can be some time after both were in the list. Then `joined` comes, and next a
`chat` with everything together: take away `oldId`, and **if the open one is any of the two, load `chatId`**, which now also has the messages
of the other. Asking for something with `oldId` keeps working. Load the card again too: it has the notes and the labels of both.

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

## The card of a person

`GET /api/chats/:id/card` → `{"chat", "isDoubtful", "notes", "next"}`. It is what the team writes of a person: it stays in the panel, and
neither YapYeti nor WhatsApp has it. **Groups have none**: `400 onlyPeople`.

- `chat` is [the chat](#chats) as it is now, with its `labels`.
- `notes` are 50 at most, the newest first. If `next` is not `null`, `?before=<next>` gives older ones.
- **`isDoubtful`** says that WhatsApp gave this number, or this private address, to more than one person. The notes can be of who had it
  before, so say it.
- **Somebody who changes number is somebody else here**, with another card: WhatsApp does not say that it is the same person.

### A note

```json
{
  "id": "0b8a4a5e-3b8e-4f0e-9c1c-5f1f6a7c0d11",
  "text": "She prefers the mornings",
  "version": 2,
  "by": "ana",
  "at": 1798290317000,
  "changedBy": "leo",
  "changedAt": 1798293917000
}
```

- **`id` is yours**, as the one of [a send](#sending): with the same one, a note is not added twice. If the person changes the text
  before trying again, use another `id`: with the one of before, the note stays with its first text.
- `by` and `changedBy` are the user who was in: they cannot be chosen. The last two are not there if nobody changed it.
- **To change or delete a note, send the `version` that the person was reading.** If somebody changed it meanwhile, nothing changes, and
  the answer is `409 changedBefore` with `note`, as it is now. Show it beside what the person wrote, and let them decide: to write over
  it, send the `version` of that `note`.
- If somebody deleted it meanwhile, to change it answers `404 noNote`: offer to save the text as a new note.
- Keep what the person wrote until the answer is `200`: the service has nothing of a note that it did not save.
- To repeat a change after a lost answer is safe: with the text that it already has, it answers `200`.

### Labels

`GET /api/labels` → `{"labels": [{"id", "name", "version", "people"}]}`, by name. `people` is how many have it.

- A name has 40 characters at most, in one line. Two that only differ in capitals or accents are the same one.
- To rename or delete one takes its `version`, as with the notes. The answer `409 changedBefore` has `label`, as it is now.
- A chat can have, for a moment, the `id` of a label that is not in `labels`: do not show it.
- They are not the labels of WhatsApp Business: nothing changes in the phone.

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
|`notStarted`|YapYeti has no messages with that person: they only called, or theirs are gone or never came. The panel starts no chats, so do not show where to write when a conversation comes empty and its `chat` has no `last`|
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

## Calls

If whoever has the server set a phone, the panel calls and answers with it: it is the service of `tools/voip-browser-phone`, which
makes the calls and has their limits. The panel is one user of it, and its password never reaches the page. **Without the event
`phone` there is none**: show nothing of calls.

### Who calls

```json
{
  "line": "ready",
  "rings": [{ "id": "3EB0A9C5", "number": "15550100001", "chat": { "id": "ocbWe_rjuRXeDoSVF2oOMW", "name": "Ana" } }]
}
```

- `rings` are the calls that nobody answered yet, the oldest first. **It comes again with what is found out meanwhile**: put it over
  the one before.
- `chat` is [the chat](#chats) of who calls, with its labels. **Who never wrote has one too**, without `at`: their card opens and takes
  notes, also after the call. It is not there until it is known who it is, or if WhatsApp hides it. Without `number` nor `chat`, show
  “Hidden number”.
- `reason` of `ringEnd`: `missed`, they stopped calling; `taken`, somebody of the team answered; `elsewhere`, it was answered in the
  phone of the account; `declined`; or another one, which says nothing to a person. The page that answered gets it too.
- **After a `taken` a `missed` or an `elsewhere` of the same `id` can come**: whoever called gave up before the one who answered could
  hear them, or the phone of the account had it first. If YapYeti refuses the answer and they are still there, it is again in `rings`.
- **Nobody says that a decline failed**: it goes on in `rings`. The phone waits for YapYeti up to half a minute, and meanwhile whoever
  answers is told `taken`.
- **The panel keeps no list of calls.** A `missed` that comes with no page open is not told later.

|`line`|What it means|
|---|---|
|`ready`|People can call. Rings come with any other value too|
|`connecting`|A moment, at the start|
|`offline`|WhatsApp is not connected|
|`disabled`, `noConnector`|YapYeti has the calls off, or the instance has no connector|
|`unreachable`, `refused`|The phone does not reach YapYeti, or it does not take its key|
|`lost`|The panel does not reach the phone. It tries again by itself|
|`noEntry`|The phone does not let the panel in: its user or its password|

### The line of a call

`new WebSocket('wss://<the same address>/api/phone/line')`, **one for each call**. When it closes, the call ends. It has to be the
page of this service: another origin gets `403`. The browser does not say why one is refused: say that it could not be opened.

- **Open the microphone before**, so nobody is called by a person who cannot speak.
- The first message says what for: `{"type": "dial", "own": 1, "number": "15550100001"}`, or
  `{"type": "answer", "own": 1, "id": "3EB0A9C5"}` with the `id` of a ring. `own` is a number of the page, and comes back in what is
  about this call. To end it, `{"type": "hangup"}`.
- `{"type": "call", "own": 1, "state": "calling"}` comes back, and then `ringing`, `active` and `ended`, with the `reason`: the texts
  are in `ended` of `tools/voip-browser-phone/page/texts.js`.
- **Who answers late gets no `call`**, but `{"type": "ringEnd", "id": "3EB0A9C5", "reason": "taken"}`, or `missed` if they had hung up:
  close the line. With the reason `yours`, the call goes on. The other types, such as `line` and `ring`, are the ones of the page of the
  phone, and the events already have them.
- **The voice goes in binary**, both ways, once it is `active`: PCM of 16 bits and 16 kHz, one channel, in pieces of 1,280 bytes.
  `tools/voip-browser-phone/page/sound.js` does it, with the microphone and the tones.
- **Something comes each three seconds** (`beat`). If eight pass without anything, the network is cut: end the call.
- **Two texts for each line**, the one that asks for the call and the one that ends it: with a third one it closes. So does it after five
  seconds without a call.
- A session that is over does not cut a call that is on: it lasts one more hour at most, and opens no other line. To sign out does, in
  every tab.

### Who can be called

`GET /api/calls/allowed`, only if the panel has a phone, inside it or in its own page:

```json
{ "isOff": false, "isAnyone": false, "numbers": ["15550100001", "1444*"], "atOnce": 1, "most": 1, "canChange": true }
```

|Field|What it is|
|---|---|
|`isOff`|YapYeti has the calls off, and the rest says nothing|
|`isAnyone`|Any number can be called. `numbers` is the list that is kept meanwhile|
|`numbers`|The only ones that can be called. With `*` at the end, all that begin so: they are only made through the API of YapYeti, and can be removed here|
|`atOnce`, `most`|The calls at the same time, and the most that can be chosen. Whoever runs the server can have set `atOnce` over it|
|`canChange`|`true`; `false`, whoever runs the server has not allowed it; `null`, this YapYeti is older and cannot|

`POST /api/calls/allowed` takes **one** of `{isAnyone}`, `{add}`, `{remove}` and `{atOnce}`, and answers as the `GET`. Ask the person to
confirm `{"isAnyone": true}`. There is no event of this: ask for it each time that its page opens, and after an error.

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
    "allowed": null,
    "phone": null
  }
}
```

- **`notice` has to be on the page, where an owner sees it.** It is a condition of the [license](../../LICENSE).
- `yapyeti` is `null` if its version cannot be read. The notice stays.
- `links.phone` is the page of the phone in the browser, if whoever has the server set one. Open it in another tab. With the phone
  [inside the panel](#calls) it is `null`.
- `links.allowed` explains how to let the panel change [who can be called](#who-can-be-called). It is `null` if the panel has no phone.

## Errors

An error has the status and `{"error": "<code>"}`, `note` or `label` if it is `changedBefore`, and `retryAfter` in seconds if it is worth trying later. The texts are of the page.

|Status|`error`|What happened|
|---|---|---|
|400|`badRequest`|Something is missing, or is not as this document says|
|400|`noText`|The message, the note or the name of the label is empty|
|400|`labelTooLong`|The name of a label has more than 40 characters|
|400|`onlyPeople`|A group has no card|
|400|`badNumber`|The number has something else than digits, or no prefix|
|401|`wrongPassword`|The user or the password. It does not say which one|
|401|`signedOut`|Nobody is in, or the session is over|
|403|`ownerOnly`|It is for owners|
|403|`otherOrigin`|The request comes from another page, or `PANEL_URL` is not the address of this one|
|403|`fileBlocked`|The file has the key of the instance inside|
|404|`noChat`|That chat is not known. After a restart of the service, load the chats again|
|404|`noNote`, `noLabel`|It is no longer there, or that note is of another person|
|404|`noMessage`, `noFile`|That message is not in that chat, or has no file|
|404|`fileGone`|WhatsApp no longer has it. It may be in the phone|
|404|`noRing`|That call no longer rings|
|404|`noPhone`|There is no phone inside this panel or, for [who can be called](#who-can-be-called), none at all|
|404|`noRoute`|There is no such route|
|409|`changedBefore`|Somebody changed it meanwhile. It comes as it is now, and nothing was saved: see [a note](#a-note)|
|409|`labelExists`|Another label has that name|
|409|`tooManyLabels`, `tooManyNotes`|There are 200 labels, or 1,000 notes of that person|
|409|`sentBefore`|That `id` was used for another message|
|409|`stillSending`|It cannot be discarded yet|
|409|`disconnected`, `stopped`|Nothing can be sent now: see [the state](#the-state). In a restart, `disconnected` is that there is nothing to restart: connect|
|409|`codeRefused`|WhatsApp gave no code for that number|
|409|`limitsLocked`|Whoever runs the server has not allowed it, or no longer does|
|409|`limitsTooOld`|This YapYeti is older, and cannot let it be changed from here|
|409|`overTheMost`|More calls at the same time than `most`|
|409|`listFull`|There are 1,000 numbers that can be called|
|409|`whatsappClosed`|WhatsApp closed the connection and it is not tried again. `closed` of [the state](#the-state) can say why|
|413|`textTooLong`|A message or a note with more than 10,000 characters|
|413|`tooLarge`|The file has more than 20 MB|
|415|`notWhatItSays`|The file is not a photo or a sound that can be shown. It can be downloaded|
|429|`tooManyTries`|Too many passwords. `retryAfter` can be some minutes|
|429|`tooManyRequests`|This user asks for too much at once|
|429|`tooManyPending`|This user has 30 messages waiting or not sent. `GET /api/sends` says which, to discard some|
|500|`failed`|A fault of the panel. Its log says which|
|502|`failed`|YapYeti did not take the request|
|503|`busy`|Too much at once|
|503|`noPhone`|The phone does not answer now, and the call goes on ringing|
|503|`notSaved`|The disk of the panel did not take the note or the label, or the file has 1 GB. Nothing changed|
|503|`unreachable`|YapYeti does not answer|
|503|`refused`|YapYeti does not take the key, or the instance does not exist|
|503|`notLoaded`|The instance is stopped in YapYeti. Whoever has the server starts it|

## Limits

|What|How much|
|---|---|
|Open pages|10 for each user, 200 in all|
|Requests of a user|60 at once, and then 5 a second|
|Text of a message, or of a note|10,000 characters|
|Notes|1,000 of each person|
|Labels|200, of 40 characters|
|The file of the notes and the labels|1 GB|
|Lines of calls|3 for each user, 8 in all, and 10 opened a minute for each user. How many calls there are at once is of YapYeti: one, unless it is changed|
|Messages waiting or not sent|30 of each user, and 300 in all: then `busy`|
|Reading an answer|20 seconds without taking anything, or 5 minutes in all, and it is cut|
|File|20 MB|
|Session|12 hours, or `SESSION_HOURS`. It is in memory: a restart asks everybody for the password again|

With HTTP/1.1 a browser opens six connections to the same place among all its tabs, and each open panel uses one all the time. **With
six tabs, nothing else loads.** Behind a proxy with HTTP/2, which is what comes with HTTPS in almost all of them, this does not happen.
