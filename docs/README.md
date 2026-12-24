# Documentation of YapYeti

The [README](../README.md) installs it and sends the first message. Every route, with its fields and examples, is in `/docs` of
your own server.

**Install and run**

- [Move from Evolution API](from-evolution-api.md): copy, steps, check and way back.
- [Run it day by day](operations.md): copies, updates, logs, disk, and what to do when a number disconnects.
- [API reference](api.md): `/docs`, `/openapi.json` and what `GET /` says.

**Messages**

- [Send limits](send-limits.md): how much each account can send, and how to change it.
- [Webhook delivery](webhook-delivery.md): order, repeats, limits and the key that goes inside.
- [History](history.md): the old messages, when you link the phone and later.
- [Context of texts and catalog](message-context-and-catalog.md): quotes, mentions, ads and catalog errors.
- [Events through Pusher](pusher.md).

**Groups, communities and channels**

- [Communities](communities.md).
- [Channels, albums, pinned messages, call links and join requests](channels.md).
- [Official channels](official-channels.md): Meta and EvoHub, and who has their token.

**Calls**

- [Voice calls](voice/README.md): try them, limits, transfers, recordings and history.
- Where they can go: [Asterisk or a SIP phone](voice/asterisk.md), [Vapi](voice/vapi.md), [Retell](voice/retell.md),
  [LiveKit](../tools/voip-livekit-bridge/README.md) or [your own connector](voice/connector-protocol.md). Vapi, Retell
  and the line of a SIP provider are **not verified with the real services**, nor is a part of the bridge of LiveKit.
