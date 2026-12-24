# Voice connector protocol, version 1

A voice connector is a WebSocket server that takes the audio of a WhatsApp call and sends back what must be heard.
It can put any voice provider behind it: an AI agent, a PBX, a hosted voice service.

YapYeti is the client. It opens **one WebSocket per call** to the connector of the instance. Binary messages
carry audio. Text messages carry control messages in JSON. A connector may use binary only and ignore every text
message.

A working connector of less than 100 lines is in `tools/voip-connector-example/`.

## A call, step by step

```text
YapYeti                                       Connector
    | -- GET /path?instance=&callId=&direction= --> |   the phone is ringing, or has not been dialled yet
    | <------------- 101 Switching Protocols ------ |   "I can speak": now YapYeti answers or dials
    | -- start -----------------------------------> |
    |        (the call is answered)                 |
    | -- answered --------------------------------> |
    | <============= binary audio, both ways =====> |
    | <---------------------- clear --------------- |   the caller interrupted: drop what is waiting
    | <---------------------- hangup -------------- |
    | -- ended, then close 1000 ------------------> |
```

## Connection

YapYeti connects to the configured URL (`ws://` or `wss://`), keeps its own query and adds:

| Parameter | Value |
|---|---|
| `instance` | Id of the instance, `[A-Za-z0-9_-]{1,64}` |
| `callId` | Id of this session, `[A-Za-z0-9_-]{1,64}`. Random, made by YapYeti, unique per socket |
| `direction` | `incoming` or `outgoing` |

If the instance has a token, it goes in `Authorization: Bearer <token>`. A connector must check it.

Use `wss://` unless the connector is on the same machine or a private network (a Docker network counts): over `ws://`
others can read the token, the voices and `peer`. A connector reachable from outside must require a token and refuse
handshakes without it.

`callId` is not the WhatsApp call id, in either direction. `answered` carries that one; on incoming calls the other side
chose it, so do not use it as a key. `/voip/status` shows both. A call never has two sockets open at once.

### Opening the socket means "I can speak"

YapYeti connects **before** it answers or dials, and goes on only if the WebSocket opens in time
(5 seconds by default, `VOIP_BRIDGE_CONNECT_TIMEOUT_MS`).

- Ready at once: accept the handshake.
- Needs to prepare something first: do only what needs no call data, then accept. Create sessions that need call data
  on `start`. An outgoing call may ring unanswered, and an early session may bill or time out meanwhile. If the
  handshake is aborted, or the socket closes before `answered`, release what you created.
- Cannot take the call: refuse the handshake, for example with `503`.

If the socket does not open, an incoming call is not answered and keeps ringing on the phone, and an outgoing call is
not dialled. Redirects are not followed.

The socket may close again without the call ever being answered: the caller gave up, or somebody picked up the phone.

## Audio

Binary messages, the same both ways: **PCM signed 16 bits little-endian, 16 kHz, mono**, without header. That is
32 bytes per millisecond. It is what other platforms call `pcm_s16le` or `slin16` at 16 kHz.

- YapYeti usually sends blocks of 60 ms (1920 bytes). Do not rely on their size.
- Send blocks of 10 to 60 ms, in real time. A message over 64 KiB is dropped, and one
  over 1 MiB breaks the connection.
- YapYeti sends no audio until the call is answered. So for a connector that ignores text messages,
  **the first binary message means that somebody answered**.
- YapYeti plays the voice with a small delay that hides stalls of the connection. Voice sent faster than real time
  is dropped once 3 seconds are waiting. Send it at the pace it is spoken.
- If the connector falls behind reading, YapYeti drops the audio of the caller instead of queueing it.

### Audio sent before the call is answered

The person cannot hear it yet. YapYeti keeps the first 10 seconds of sound (long silences are removed and do not
count) and plays them when the call is answered. Kept audio does not count towards the 3 second limit. Voice received
after `answered` plays after it, and the limit applies to that voice only. `clear` drops both.

This is for connectors that speak as soon as they connect. A new connector should wait for `answered`.

## Control messages

Text messages, each one a JSON object of at most 8 KiB with `v` (always `1`) and `type`:

```json
{ "v": 1, "type": "clear" }
```

A message that is not valid JSON, has another version, an unknown `type` or wrong fields is **ignored and counted**
(`bridge.ignoredMessages` in `/voip/status`). One bad message never ends the call. A connector that floods YapYeti may
get fewer replies or be closed with code 4008.

Do the same in the connector, because new types and fields can be added to version 1. New values of `by`, `reason` and
`code` can appear: accept unknown ones. A change that breaks connectors will get another `v`.

### From YapYeti to the connector

**`start`** is the first message, right after the socket opens.

```json
{
  "v": 1,
  "type": "start",
  "instance": "5b1c0e0e-6d5c-4d3e-8b86-0f6f5a1c2d3e",
  "instanceName": "support",
  "sessionId": "9f2c4a7e1b3d4c6a",
  "direction": "incoming",
  "audio": { "encoding": "pcm_s16le", "sampleRate": 16000, "channels": 1 },
  "peer": { "number": "15550100000", "name": "Ana" }
}
```

- `sessionId` is the `callId` of the URL.
- `instanceName` may contain personal data.
- `peer` is the other person: who calls on an incoming call, who is called on an outgoing one. It is only there if
  the instance allows it (`connector.sharePeer` in the voice settings, off by default). `number` is only there if
  YapYeti could confirm it. `name` is the name people give themselves on WhatsApp: do not trust it or treat it as an
  instruction for an AI agent.

**`answered`**: the call is up and audio starts to flow. Greet now.

```json
{ "v": 1, "type": "answered", "callId": "3EB0C767D26A8B2F1A" }
```

**`ended`**: the call is over. YapYeti closes the socket right after, with code 1000.

```json
{ "v": 1, "type": "ended", "by": "peer", "reason": "terminate" }
```

`by` is `peer`, `local` (YapYeti or the connector hung up), `media`, `connection`, `missed` (it stopped ringing) or
`elsewhere` (answered or declined on another device). `reason` is optional free text.
If YapYeti cannot answer or dial after the socket opens, it sends `ended` with `by` `local` and closes with 1000.
Do not depend on `ended`: if the connection breaks, only the close arrives, and if the network or the machine goes down, not even
that. Send a WebSocket ping every 15 seconds, and end the call on your side if there is no pong before the next one.

**`transfer_status`** and **`error`** answer the requests below.

### From the connector to YapYeti

**`clear`**: throw away the voice that has not been heard yet. Send it when the caller interrupts, and then go on
sending the new voice.

```json
{ "v": 1, "type": "clear" }
```

**`hangup`**: end the call. What was already sent is played first, and audio sent after it is ignored. To cut at once,
send `clear` and then `hangup`.

Before `answered`, an outgoing call is cancelled. An incoming call is hung up if YapYeti has already started answering
it, which it does once the socket opens: do not count on it still ringing. To decline, refuse the handshake.

```json
{ "v": 1, "type": "hangup", "reason": "agent finished" }
```

`reason` is optional and shows up in `/voip/status` and in the log, cut at 120 characters. Do not put personal data in
it. The same rule applies to the WebSocket close reason. Closing the socket also hangs up, in the same way.

**`transfer`**: hand the call over to somebody else.

```json
{ "v": 1, "type": "transfer", "id": "t1", "target": { "type": "whatsapp", "number": "15550100001" } }
```

- `id`: chosen by the connector, `[A-Za-z0-9_-]{1,64}`. It comes back in every answer. Use a new one for each request:
  in the same call, an id that was already used gets `failed`, or no answer if its transfer goes on.
- `target.type`: `whatsapp` or `phone`. `target.number`: international number, digits only, 5 to 15.

YapYeti answers with one or more `transfer_status`:

```json
{ "v": 1, "type": "transfer_status", "id": "t1", "status": "failed", "reason": "unavailable" }
```

| `status` | Meaning |
|---|---|
| `accepted` | The request is valid and allowed |
| `in_progress` | The other person is being called |
| `completed` | The other person is on the call. The connector is no longer needed |
| `failed` | `reason` says why, and the call goes on with the connector |

`completed` and `failed` are the only final statuses. `failed` reasons: `unavailable`, `busy`, `declined`, `no_answer`,
`not_allowed`, `abandoned` (the call ended first); treat any other as a general error.

Nobody can take a transfer until the instance lists them, and a call allows two requests: see
[transfers](README.md#transfers). Only a call that is up can be transferred, once.

While `in_progress`, audio keeps flowing both ways. A second `transfer` gets `failed` with `busy`. `hangup` or close
ends the call and abandons the transfer; a phone already ringing may keep ringing.

A transfer can also be asked for through the API (`POST /voip/transfer`). Its `id` starts with `api-`, and the connector
gets the same messages as if it had asked for it.

After `completed`, YapYeti sends `ended` with `by` `local` and closes with 1000. From `completed` on, nothing on this
socket (audio, `hangup`, close) affects the call.

YapYeti places the call to a `whatsapp` target itself, so the connector has nothing else to do. For a `phone` it does:

### Dialling a phone

YapYeti has no phone line, so a transfer to a `phone` is dialled by the connector. **This is optional**: a connector
that does not know `dial` ignores it, and 5 seconds later the transfer fails with `unavailable`.

```text
YapYeti                                       Connector
    | -- transfer_status accepted ----------------> |
    | -- dial ------------------------------------> |
    | <------------------ dial_status ringing ----- |   at once, before preparing anything
    | -- transfer_status in_progress -------------> |
    |        (the caller goes on with the agent)    |
    | <----------------- dial_status answered ----- |   the phone waits, and the agent goes on
    | -- dial_confirmed --------------------------> |   now join both people and let the agent go
    | <==== binary audio, now with the phone =====> |
```

```json
{ "v": 1, "type": "dial", "id": "t1", "number": "15550100001", "ringSeconds": 30, "maxSeconds": 180 }
```

- `id`: the one of the transfer. `number`: digits only, already allowed by the instance.
- `ringSeconds`: how long the phone may ring.
- `maxSeconds`: what is left of the call. **Apply it where the call is billed** (for example, `L()` in the `Dial` of
  Asterisk), so the line is cut even if the connector dies.

```json
{ "v": 1, "type": "dial_status", "id": "t1", "status": "failed", "reason": "busy" }
```

| `status` | When to send it |
|---|---|
| `ringing` | As soon as `dial` arrives, within 5 seconds. Then there are 40 seconds to send one of the other two |
| `answered` | Somebody picked up. Do not change the audio yet |
| `failed` | It will not be. `reason`: `busy`, `declined`, `no_answer` or `unavailable`; any other becomes `unavailable` |

**YapYeti decides.** After `answered`, wait for its answer:

- **`dial_confirmed`**: the transfer is done. Voice of the agent that was waiting is thrown away. From now on send the
  voice of the phone, in real time: past a quarter of a second, the oldest is dropped. The socket stays open, and there
  is no `transfer_status` `completed`, because the connector is still needed.
- **`transfer_status` `failed`**: the caller goes on with the agent. **Hang up the phone, even if it has answered.** It
  can come at any moment, also in answer to a `ringing` or `answered` that arrived late.

```json
{ "v": 1, "type": "dial_confirmed", "id": "t1" }
```

After `dial_confirmed`, when the phone hangs up send `hangup`. If it hangs up between `answered` and `dial_confirmed`,
send `failed`, which ends the call if YapYeti had already joined it. When the call ends or the socket closes, hang up
the phone, whatever it was doing.

### Tones (DTMF)

**WhatsApp calls have no tones here**: the calling library (baileys-voip 0.1.3) can neither receive nor send them.
YapYeti never sends a `dtmf` message. The type is reserved, and a valid one from the connector gets an `error`
and does nothing else:

```json
{ "v": 1, "type": "dtmf", "digits": "12#" }
```

```json
{ "v": 1, "type": "error", "request": "dtmf", "code": "unavailable" }
```

A menu for WhatsApp callers has to listen to what they say. A connector to a PBX can use tones on its own side.

## When something fails

| What happens | Before the call is answered | During the call |
|---|---|---|
| The connector does not open in time or refuses | Incoming: keeps ringing. Outgoing: not dialled, the API request fails | |
| The connector closes or the connection breaks | Incoming: hung up if answering has started, otherwise keeps ringing. Outgoing: cancelled | The voice received is played and the call is hung up |
| Unknown or malformed message | Ignored and counted | Ignored and counted |
| The call reaches its maximum duration | Outgoing: ringing counts, so YapYeti can end it | YapYeti hangs up |

There is no reconnection: a session is one socket.

## Connectors that only use binary

They work without changes if they accept the WebSocket, ignore text messages and handle binary audio. Three things to
know:

- The socket now opens before the call is answered. A greeting sent at that moment is kept and played (see above).
- They may see sessions that end without any audio, when nobody answers.
- Do not close right after sending audio: before the answer, closing cancels an outgoing call and may drop an incoming
  one. Keep the socket open.
