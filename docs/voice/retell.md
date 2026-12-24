# WhatsApp calls with a Retell agent

> **Not verified with the real service.** It was tested with a real Asterisk against a simulated Retell made from its
> documentation, read on 23 December 2026. Make a test call before relying on it.

Retell takes calls over SIP, so it goes through the [Asterisk example](asterisk.md). There is no program for it, only
settings.

## Set it up

You need a Retell account with an agent. Retell charges for the calls.

1. Follow steps 1 and 2 of the [Asterisk guide](asterisk.md#set-it-up), and add to `.env`:

   ```bash
   WHATSAPP_ROUTE=retell
   RETELL_API_KEY=...
   RETELL_AGENT_ID=...
   RTP_LISTEN=0.0.0.0
   SIP_PUBLIC_ADDRESS=your public address
   ```

2. In the firewall of your router or cloud provider, let UDP 10000 to 10039 in **only** from `3.42.144.0/23`, the
   block Retell lists for its traffic (the other one it lists is only for signaling). Port 5060 stays closed. **Behind a home or
   office router**, also forward UDP 10000 to 10039 to this machine, still only from that block: see
   [Open it to your network](asterisk.md#open-it-to-your-network).

3. Apply it with `docker compose up -d --build`, also when you update from an earlier version, and point YapYeti to the connector as in the Asterisk guide.

## What it does

For each call, once it is answered on WhatsApp, Asterisk:

1. Asks for it with `POST https://api.retellai.com/v2/register-phone-call`, with the agent, the direction (`inbound` or
   `outbound`) and `metadata.sessionId`, the id of the call for YapYeti.
2. Dials `sip:{call_id}@sip.retellai.com` over TCP right away. Retell gives five minutes for this.

If Retell does not register the call, it is hung up and the reason is in `docker compose logs asterisk`.

## Transfer the call to a person

The agent can hand the call over to a phone, on **your** SIP line. It needs a small server of your own: the agent calls
it, and it asks YapYeti.

1. Set up the line and the two lists of numbers as in
   [Transfer a call to a phone](asterisk.md#transfer-a-call-to-a-phone).
2. Give the agent a [custom function](https://docs.retellai.com/build/conversation-flow/custom-function) with the address
   of your server, and leave **Payload: args only** off. Let it choose a name ("sales", "support"), never a number.
3. In your server, [check the signature](https://docs.retellai.com/features/secure-webhook) of the request
   (`X-Retell-Signature`) and refuse it if it is wrong. Turn the name into a number, take the session from
   `call.metadata.sessionId`, never from `args`, which the agent fills in, and ask:

   ```bash
   curl -X POST http://localhost:8080/voip/transfer/support \
     -H 'apikey: <instance key>' -H 'content-type: application/json' \
     -d '{"sessionId": "<call.metadata.sessionId>", "target": {"type": "phone", "number": "15550100001"}}'
   ```

- **The agent has to stay on the call** until the phone is answered: tell it to go on speaking. If it ends the call, the
  transfer ends too. When the phone is answered, Asterisk takes the agent out.
- The answer of the API only says that the transfer is allowed. How it went is in the event `voip.transfer`: use it if
  you want the agent to know that nobody answered.
- The key of the instance stays in your server. Never give it to the agent: it can place calls.
- Not verified with the real service, nor with a real phone line.

## What to know

- **Ending the call.** Retell says that in this mode you have to end the call yourself, through a function of the agent. If
  the agent only closes its SIP call, Asterisk hangs up WhatsApp too; whether it does is not verified.
- What the person says before the agent picks up is lost: until then they hear silence.
- **Transfers** by Retell do not work in this mode, as its documentation says. Use the one above.
- **Not encrypted.** Asterisk talks to Retell over TCP and plain RTP. Retell also takes TLS with SRTP, which this example
  does not set up.
- The number of the other person is not sent to Retell.
- The voice goes as G.722, which keeps the quality of WhatsApp.

## Sources

- [Custom telephony: dial to SIP URI](https://docs.retellai.com/deploy/custom-telephony)
- [Register phone call](https://docs.retellai.com/api-references/register-phone-call)
- [Custom function](https://docs.retellai.com/build/conversation-flow/custom-function)
