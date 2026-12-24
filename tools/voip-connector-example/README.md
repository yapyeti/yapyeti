# Example voice connector

An echo in Node: the caller hears themselves one second later. Use it to check that calls reach your connector, and
as the starting point for your own. The contract is in [`docs/voice/connector-protocol.md`](../../docs/voice/connector-protocol.md).

```bash
npm install
CONNECTOR_TOKEN=<token> npm start
```

It listens on `127.0.0.1:8096`. Set `HOST=0.0.0.0` to reach it from another container, and `PORT` to change the port.
[Try it](../../docs/voice/README.md#try-it) says how to point an instance at it, also when YapYeti runs in Docker.

`DEMO_COMMANDS=true` makes it send every control message: `transfer` and `dtmf` once the call is answered, and `clear` and
`hangup` if that transfer fails. The log shows the answers.

`test/integration/voip-connector.integration.test.ts` runs this connector against the API, so it also checks that both
sides follow the contract.
