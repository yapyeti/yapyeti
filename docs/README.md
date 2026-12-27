# Documentation of YapYeti

YapYeti is a REST API for WhatsApp, based on Evolution API 2.4.0. Its code is available under Apache 2.0 with
[additional conditions](../README.md#license).

## What do you want to do?

The ones of `guides/` go step by step: what you need, what you should see after each step, and what to do if you do not see it.

| I want to | Guide |
|---|---|
| Install it | [Install it with Docker](../README.md#install-it-with-docker), or [without it](../README.md#without-docker) |
| Link a number | [Link a number](guides/link-a-number.md), with a QR code or with a code of eight characters |
| Send and receive messages | [Send and receive messages](guides/send-and-receive.md) |
| Receive events on my server | [Receive events on your server](guides/receive-events.md) |
| Answer calls with an AI | [Answer calls with an AI](guides/answer-calls-with-an-ai.md) |
| Connect my PBX | [WhatsApp calls in an Asterisk PBX](voice/asterisk.md), or a SIP phone |
| Call and answer from a page | [A phone in the browser](voice/browser-phone.md), with the microphone of the computer |
| Read the chats and answer from a page | [A panel in the browser](web-panel.md), with a user for each person |
| Use it from my code | [Use it from your code](guides/use-it-from-your-code.md): TypeScript, Python or any other language |
| Give it to an AI | [The WhatsApp of YapYeti for an AI](../tools/mcp-server/README.md): it reads one account, and writes only to whom you allow |
| Come from Evolution API | [Move from Evolution API](from-evolution-api.md): copy, steps, check and way back |
| Put it in production | [Put it in production](production.md): the keys, the network, the copies and the limits |
| Update it, or go back | [Update](operations.md#update) |

- **Something does not work**: look for the message in [Problems and what to do](troubleshooting.md).
- **You want to change the code**: [CONTRIBUTING](../CONTRIBUTING.md) sets it up, and
  [How a version is tested](testing/README.md) says what a change has to pass.

## Look something up

Every route, with its fields and examples, is in `/docs` of your own server.

**The server**

- [Run it day by day](operations.md): copies, updates, logs, disk, and what to do when a number disconnects.
- [API reference](api.md): `/docs`, `/openapi.json` and what `GET /` says.
- [The client for TypeScript](../sdk/typescript/README.md): the API as methods with types.
- [A panel in the browser](web-panel.md): people sign in, read the chats and answer. It is a first version.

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
- Where they can go: [a phone in the browser](voice/browser-phone.md), [Asterisk or a SIP phone](voice/asterisk.md),
  [Vapi](voice/vapi.md), [Retell](voice/retell.md),
  [LiveKit](../tools/voip-livekit-bridge/README.md) or [your own connector](voice/connector-protocol.md). Vapi, Retell
  and the line of a SIP provider are **not verified with the real services**, nor is a part of the bridge of LiveKit.
