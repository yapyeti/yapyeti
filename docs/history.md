# The history of an account

For WhatsApp Web (Baileys) instances.

## When you link the phone

A new instance asks WhatsApp for the whole history. With `"syncFullHistory": false` it asks for less, but WhatsApp can still send
recent messages, and they are saved. To save none, write `DATABASE_SAVE_DATA_HISTORIC=false` before you link it. The instances
that already existed keep what they had, and `POST /settings/set/{instance}` changes it for the next time that it is linked. What
to send, and when, is decided by WhatsApp.

What is saved depends on these variables, all `true` by default: `DATABASE_SAVE_DATA_INSTANCE`, `DATABASE_SAVE_DATA_HISTORIC`,
`DATABASE_SAVE_DATA_CHATS`, `DATABASE_SAVE_DATA_CONTACTS` and, for the new messages, `DATABASE_SAVE_DATA_NEW_MESSAGE`.

`GET /instance/historyStatus/{instanceName}` says how it goes, in `history`, which is `null` when there is nothing to say:

| Field | Meaning |
|---|---|
| `pending` | Batches that wait or are being read |
| `received`, `saved`, `discarded`, `failed` | Messages. The discarded ones are repeated, not valid, or of a kind that is not saved |
| `errors` | Batches or chats that failed |
| `progress` | The last percentage that WhatsApp said, or `null` |
| `updatedAt` | When the last batch was read |

The counters start again with the server. `progress` at 100 with `pending` at 0 means that this part is over: another one can
still come. Look at `failed` and `errors` before you rely on the result, because WhatsApp does not send a lost batch again.

## Later, for one chat

```bash
curl -X POST http://localhost:8080/chat/fetchHistoryOnDemand/support \
  -H 'apikey: <instance key>' -H 'content-type: application/json' \
  -d '{"chat": "15550100001", "count": 50}'
```

It asks the phone for the messages before the oldest one that is saved, or before `messageId`. `count` goes from 1 to 50.

- The answer only says that it was asked for. The messages come later, like the rest of the history, if the phone is on.
- It answers `404` if there is no saved message to start from.
- It needs `DATABASE_SAVE_DATA_HISTORIC=true`, and Chatwoot off in that instance.
- Wait at least five seconds between two requests of the same instance.
