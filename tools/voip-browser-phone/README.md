# voip-browser-phone

A phone in the browser: people sign in, and call and answer on the WhatsApp of an instance with their microphone.
Set it up: [docs/voice/browser-phone.md](../../docs/voice/browser-phone.md).

- `phone.mjs`: the server of the page and the one of the connector. `line.mjs`: the calls. `users.mjs`: who comes in.
- `page/`: what the browser loads, all of it from here.
- `e2e/run.mjs`: a real Chromium against YapYeti with a simulated WhatsApp, with the sound measured at both ends.
- `load/run.mjs`: 50 open pages, people signing in and calls without a pause for ten minutes, with k6 and limits.
