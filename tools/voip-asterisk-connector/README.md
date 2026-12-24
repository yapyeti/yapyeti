# voip-asterisk-connector

Takes the WhatsApp calls of YapYeti to an Asterisk PBX: a SIP phone, a phone number through your SIP line, or a
Retell agent.

- Set it up: [docs/voice/asterisk.md](../../docs/voice/asterisk.md) and, for Retell, [docs/voice/retell.md](../../docs/voice/retell.md).
- `connector.mjs` is the connector. `asterisk/` is the example PBX.
- `e2e/run.mjs` places a call on the API, rings a real SIP phone, transfers the call to another one and measures the
  voice at both ends.
