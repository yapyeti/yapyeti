# web-panel

A panel for the WhatsApp of one instance: people sign in, see if it is connected, read the chats and answer with text.
Set it up: [docs/web-panel.md](../../docs/web-panel.md).

[API.md](API.md) is what the service gives to the page, for who changes it or makes another one.

- `panel.mjs`: the server, its routes and who can use each one. `settings.mjs`: what it is told at start. `users.mjs`: who comes in.
- `yapyeti.mjs`: the only file that asks with the key, with the closed list of what can be asked for. `rows.mjs`: the fields that go
  on. `keys.mjs`: takes the key out of what is said to a page.
- `inbox.mjs`: the chats and the new messages, asked for once for everybody. `people.mjs`: the two addresses of a person.
- `page/`: what the browser loads, without a build: HTML, styles and modules. `texts.js` has what it says, in each language.
- `sends.mjs`: what people send, once. `files.mjs`: what can be shown. `turns.mjs`: how much at once.
- `e2e/run.mjs`: a real Chromium against YapYeti with a simulated WhatsApp, from the QR to a voice note.
- `load/run.mjs`: ten minutes, or `DURATION=60s`, of open pages, people signing in, reading and answering, with k6 and limits.
