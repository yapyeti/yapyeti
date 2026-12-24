# Text context and catalog errors (Baileys)

The examples use these:

```bash
URL=http://localhost:8080
INSTANCE=support
KEY='the key of the instance'
```

## Quotes, mentions, forwards and ads in texts

Stored rows and the `messages.upsert` and `send.message` webhooks keep the whole context of a text in
`contextInfo`: `stanzaId`, `participant` and `quotedMessage` for a quote, `mentionedJid`, `isForwarded`
and `forwardingScore`, and `externalAdReply` for an ad or a link preview.

```json
{
  "messageType": "conversation",
  "message": { "conversation": "yes" },
  "contextInfo": {
    "stanzaId": "3EB0C5",
    "participant": "34600000000@s.whatsapp.net",
    "quotedMessage": { "conversation": "are you coming tomorrow?" }
  }
}
```

* `contextInfo.participant` is the author of the quoted message, not the sender. The sender is
  `key.participant` in groups and `key.remoteJid` elsewhere.
* The link previews this API adds also travel in `externalAdReply`. A real ad carries `sourceType`,
  `sourceId` or `ctwaClid`. The text given to Chatwoot and the chatbots does not change.
* Preview images (`jpegThumbnail`, `thumbnail`) are left out: their bytes would make Pusher and SQS drop the text.
* Integrations that already read quotes now get them for texts too: Chatwoot replies carry `in_reply_to`
  and `in_reply_to_external_id`, and n8n receives `quotedMessage`.
* Since 3.0.2, photos, audios, videos, documents and the rest have their context in `contextInfo` too. It also stays where
  WhatsApp puts it, in `message.<type>Message.contextInfo`.
* Messages stored before this version keep the context they had.

## Catalog and collections

`isBusiness` comes only from the business profile. When WhatsApp refuses the catalog, the answer is still
200 and the reason goes in `catalogError` (`collectionsError` in `getCollections`). Products read before
the failure are kept.

```bash
curl -X POST "$URL/business/getCatalog/$INSTANCE" -H "apikey: $KEY" -H 'Content-Type: application/json' \
  -d '{"number":"34600000000"}'
```

```json
{
  "wuid": "34600000000@s.whatsapp.net",
  "numberExists": true,
  "isBusiness": true,
  "catalogLength": 0,
  "catalog": [],
  "catalogError": { "code": 405, "reason": "not-allowed" }
}
```

Catalogs and collections are read as WhatsApp Web does, over HTTPS and through the proxy of the instance if it has one:

| Account | Server | Access |
|---|---|---|
| Another business | `graph.whatsapp.com` | None of the instance |
| The instance itself | `graph.facebook.com` | A token of the account, which Baileys asks WhatsApp for |

Baileys 7.3.0 used the WhatsApp connection, and WhatsApp answered that with `GraphQL server error: Bad Request`. The
same error is reported upstream on an account that can create products. The fix comes from Baileys, but no release has it yet
([patches](../patches/README.md)).
**Unverified against real accounts.** `getCatalog` reads up to five pages, and stops at the first one whose cursor it
cannot read, so a long catalog may come incomplete.
The whole read takes 45 seconds at most: past them, `catalogError` has code 408, with the products read so far.

If the profile itself cannot be read, the request fails with that error instead of answering `isBusiness: false`.
The same applies to `POST /chat/fetchBusinessProfile`, which used to answer 500 for every failure:

| WhatsApp answer | HTTP |
|---|---|
| Rejected (4xx) | 400, or 404 and 429 for those two codes |
| WhatsApp server error | 502 |
| Connection closed / no answer | 503 / 504, with `outcomeUnknown: true` |

```json
{
  "status": 400,
  "error": "WhatsApp Error",
  "response": { "message": ["Error fetching business profile", { "code": 403, "reason": "forbidden" }] }
}
```
