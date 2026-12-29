# web-panel

A panel for the WhatsApp of one instance: people sign in, see if it is connected, read the chats and answer with text,
write down labels and notes of each person, and call with the phone of `tools/voip-browser-phone` if it is there.
Set it up: [docs/web-panel.md](../../docs/web-panel.md).

[API.md](API.md) is what the service gives to the page, for who changes it or makes another one.

- `panel.mjs`: the server, its routes and who can use each one. `settings.mjs`: what it is told at start. `users.mjs`: who comes in.
- `yapyeti.mjs`: the only file that asks with the key, with the closed list of what can be asked for. `rows.mjs`: the fields that go
  on. `keys.mjs`: takes the key out of what is said to a page.
- `inbox.mjs`: the chats and the new messages, asked for once for everybody. `people.mjs`: the two addresses of a person.
- `cards.mjs`: the labels and the notes, in a file of SQLite in `DATA_DIR`. A change goes over the version that the person was reading.
- `phone.mjs`: signs in to that phone, tells the pages who calls, and joins the line of a call with it. The voice goes through and is
  not read. The page takes from there, as they are, the sound, the texts and the pictures: `ofPhone` in `panel.mjs`.
- `page/`: what the browser loads, without a build: HTML, styles and modules. `texts.js` has what it says, in each language. `card.js`
  paints the card, `labels.js` the labels, and `noting.js` is what is done with both. `call.js` paints the call, and `phone.js`
  makes it.
- `sends.mjs`: what people send, once. `files.mjs`: what can be shown. `turns.mjs`: how much at once.
- `e2e/run.mjs`: a real Chromium against YapYeti with a simulated WhatsApp, from the QR to the notes that two people write at once.
  `e2e/calls.mjs` are its calls, with the phone of `tools/voip-browser-phone` and the voice measured at both ends.
- `load/run.mjs`: ten minutes, or `DURATION=60s`, of open pages, people signing in, reading and answering, with k6 and limits.
