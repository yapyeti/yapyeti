# Send and receive messages

At the end you have read a message that arrived, answered it, quoted it and sent a photo, all with `curl`.

You need:

- YapYeti running, and an instance called `support` [linked to WhatsApp](link-a-number.md).
- A **second phone** with WhatsApp. Its number is `15550100001` here: change it for yours, with its country code and only digits.
- A terminal in the folder of YapYeti. Use the same one until the end.

The answers of this page show only the fields to look at. `...` is a value that will be another one.

## Receive

1. Read the global key from `.env`, and with it ask for the key of the instance, which is enough for the rest:

   ```bash
   KEY=$(grep '^AUTHENTICATION_API_KEY=' .env | tail -1 | cut -d= -f2- | tr -d "\"'")
   INSTANCE_KEY=$(curl -s "http://localhost:8080/instance/fetchInstances?instanceName=support" -H "apikey: $KEY" \
     | sed -n 's/.*"businessId":[^{}]*"token":"\([^"]*\)".*/\1/p')
   test -n "$INSTANCE_KEY" && echo "I have the key"
   ```

   ```text
   I have the key
   ```

   If it does not say it, look first at whether you are in the folder of YapYeti. If you are, this server does not show the keys of the
   instances: write in this terminal `export INSTANCE_KEY=` and the `hash` that you got when you created it.

2. From the second phone, write to the number of `support`: *Is my order ready?* Write first from there: a new account can only
   write to three people a day who have not written to it.

3. Ask for the last message that arrived:

   ```bash
   curl -X POST http://localhost:8080/chat/findMessages/support \
     -H "apikey: $INSTANCE_KEY" -H 'content-type: application/json' \
     -d '{"where": {"key": {"fromMe": false}}, "offset": 1}'
   ```

   ```json
   {"messages": {"records": [{"key": {"id": "...", "fromMe": false}, "message": {"conversation": "Is my order ready?"}}]}}
   ```

   `offset` is how many messages come in each page, and `page` which one. To know of each message when it arrives, instead of
   asking, see [Receive events on your server](receive-events.md).

## Send

1. A text:

   ```bash
   curl -X POST http://localhost:8080/message/sendText/support \
     -H "apikey: $INSTANCE_KEY" -H 'content-type: application/json' \
     -d '{"number": "15550100001", "text": "Hello from YapYeti"}'
   ```

   ```json
   {"key": {"id": "...", "fromMe": true}, "status": "PENDING"}
   ```

   It takes three seconds: the other person sees *typing…* meanwhile. `PENDING` says that it left, and not that it arrived: look at
   the second phone. The event `MESSAGES_UPDATE` tells later when it arrives and when it is read.

2. An answer that quotes the message. The first command keeps its `id`:

   ```bash
   MESSAGE_ID=$(curl -s -X POST http://localhost:8080/chat/findMessages/support \
     -H "apikey: $INSTANCE_KEY" -H 'content-type: application/json' \
     -d '{"where": {"key": {"fromMe": false}}, "offset": 1}' \
     | sed -n 's/.*"key":{[^}]*"id":"\([^"]*\)".*/\1/p')
   curl -X POST http://localhost:8080/message/sendText/support \
     -H "apikey: $INSTANCE_KEY" -H 'content-type: application/json' \
     -d '{"number": "15550100001", "text": "Yes, it leaves today", "quoted": {"key": {"id": "'"$MESSAGE_ID"'"}}}'
   ```

   ```json
   {"key": {"id": "..."}, "message": {"conversation": "Yes, it leaves today"}, "contextInfo": {"stanzaId": "..."}}
   ```

   On the second phone, the answer comes with the question above it. The first command takes the last message that arrived, from
   anybody: if somebody else wrote meanwhile, write the `id` of the one that you want in `MESSAGE_ID`.

3. A photo of this computer. Put one in this folder with the name `photo.png`, or change the name:

   ```bash
   curl -X POST http://localhost:8080/message/sendMedia/support \
     -H "apikey: $INSTANCE_KEY" \
     -F number=15550100001 -F mediatype=image -F caption='Your order' -F file=@photo.png
   ```

   ```json
   {"key": {"id": "..."}, "message": {"imageMessage": {"caption": "Your order"}}, "status": "PENDING"}
   ```

   `mediatype` can also be `video`, `audio` or `document`. If the file is already in a public address, send it in JSON, with that
   address in `media`: `/docs` has the example.

To write to a group, put its id, which ends in `@g.us`, in `number`. `GET /group/fetchAllGroups/{instance}` gives them.

## If it does not work

| What you see | Why, and what to do |
|---|---|
| `429`, with a `Retry-After` header | It is a [send limit](../send-limits.md) of the instance, and nothing was sent. Wait those seconds, or change the limit |
| `Connection Closed`, with `400` or `500` | The account is not linked at this moment: [Know that a number is connected](../operations.md#know-that-a-number-is-connected) |
| `400`, with `"exists":false` | That number is not on WhatsApp. Write it with its country code, without `+`, spaces or the zero in front |
| `400`, with `requires property` | A field is missing or the `content-type` header is |
| `401`, `Unauthorized` | The key is empty, it is the one of another instance, or there is no longer an instance with that name. In a new terminal, do step 1 again |
| The answer is good and nothing arrives | Look at `sendStop` and at the state in [Know that a number is connected](../operations.md#know-that-a-number-is-connected) |
| `findMessages` gives no records | The message had not arrived when you asked, or `DATABASE_SAVE_DATA_NEW_MESSAGE` is `false` |

**Do not send again because the answer did not arrive**: the message may have left. Look at the phone, or at `findMessages`, first.

[Problems and what to do](../troubleshooting.md) has the rest.
