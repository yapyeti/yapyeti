# Link a number

At the end, a WhatsApp account of yours is linked to YapYeti, as it would be to WhatsApp Web, and YapYeti can send and receive
with it. You link it with a QR code, or with a code of eight characters if you cannot scan.

**This way works through a library that is not from WhatsApp**, and WhatsApp can restrict or ban an account that uses it. Try it
with a number that you can afford to lose. The [official channels](../official-channels.md) are the way that Meta supports.

You need:

- YapYeti [running](../../README.md#install-it-with-docker), and a terminal in its folder. Use the same one until the end.
- A phone with WhatsApp or WhatsApp Business working on that number.

The answers of this page show only the fields to look at. `...` is a value that will be another one.

## With a QR code

1. Read the global key from `.env`, and create an **instance**, which is one WhatsApp account. Here it is called `support`:

   ```bash
   KEY=$(grep '^AUTHENTICATION_API_KEY=' .env | tail -1 | cut -d= -f2- | tr -d "\"'")
   curl -X POST http://localhost:8080/instance/create \
     -H "apikey: $KEY" -H 'content-type: application/json' \
     -d '{"instanceName": "support", "qrcode": true}'
   ```

   It takes some seconds, and answers:

   ```json
   {"instance": {"instanceName": "support", "status": "connecting"}, "hash": "...", "qrcode": {"base64": "..."}}
   ```

   `hash` is the **key of the instance**. It only opens that account: it is the one for your programs.

2. Save the QR code as an image:

   ```bash
   curl -s http://localhost:8080/instance/connect/support -H "apikey: $KEY" \
     | sed -n 's/.*"base64":"data:image\/png;base64,\([^"]*\)".*/\1/p' | base64 -d > qr.png
   test -s qr.png && echo "The code is in qr.png"
   ```

   ```text
   The code is in qr.png
   ```

   If YapYeti is on another computer, bring it to yours with
   `scp user@your-server:yapyeti/qr.png .`.

3. Open `qr.png`, and scan it with the phone: WhatsApp, **Linked devices**, **Link a device**. It changes every 45 seconds: if the
   phone refuses it, do step 2 again.

4. Check that it is linked:

   ```bash
   curl http://localhost:8080/instance/connectionState/support -H "apikey: $KEY"
   ```

   ```json
   {"instance": {"instanceName": "support", "state": "open"}}
   ```

   With `connecting`, wait some seconds and ask again. When it says `open`, [send and receive](send-and-receive.md).

## With a code, without scanning

For a phone that is not near you, or that cannot scan. This links another account, called `sales`.

1. Create it with `number`: the number of **that phone**, with its country code and only digits. Change `15550100002` for yours:

   ```bash
   curl -X POST http://localhost:8080/instance/create \
     -H "apikey: $KEY" -H 'content-type: application/json' \
     -d '{"instanceName": "sales", "number": "15550100002", "qrcode": true}'
   ```

   ```json
   {"instance": {"instanceName": "sales", "status": "connecting"}, "qrcode": {"pairingCode": "..."}}
   ```

2. On the phone: WhatsApp, **Linked devices**, **Link a device**, **Link with phone number instead**. Write the eight characters of
   `pairingCode`. If the phone refuses them, end that try and ask for new ones, with the number again:

   ```bash
   curl -X DELETE http://localhost:8080/instance/logout/sales -H "apikey: $KEY"
   curl "http://localhost:8080/instance/connect/sales?number=15550100002" -H "apikey: $KEY"
   ```

   ```json
   {"pairingCode": "..."}
   ```

3. Check it as before:

   ```bash
   curl http://localhost:8080/instance/connectionState/sales -H "apikey: $KEY"
   ```

   ```json
   {"instance": {"instanceName": "sales", "state": "open"}}
   ```

## Unlink it, or delete it

They are two different things. **Unlink** closes the session and keeps the messages and the settings:

```bash
curl -X DELETE http://localhost:8080/instance/logout/sales -H "apikey: $KEY"
```

```json
{"status": "SUCCESS", "response": {"message": "Instance logged out"}}
```

To link it again, do step 2 of the QR code with its name. For a code of eight characters, add the number:

```bash
curl "http://localhost:8080/instance/connect/sales?number=15550100002" -H "apikey: $KEY"
```

```json
{"pairingCode": "..."}
```

**Delete** also deletes its messages, its calls, its settings and its files, and there is no way back:

```bash
curl -X DELETE http://localhost:8080/instance/delete/sales -H "apikey: $KEY"
```

```json
{"status": "SUCCESS", "response": {"message": "Instance deleted"}}
```

## If it does not work

| What you see | What to do |
|---|---|
| `Unauthorized` | The key is wrong or empty. In a new terminal, run the first line of step 1 again, in the folder of YapYeti |
| `This name "support" is already in use.` | You have already created it. Go on with step 2 |
| `waitingForCode` instead of the code | It has not arrived yet: ask again in some seconds |
| `"status":424` | The connection with WhatsApp closed. Do what `message` says before you try again |
| `qr.png` is empty | Run the `curl` of step 2 without the `sed` part, and read the answer. With `open`, it is already linked |
| It was `open`, and later it is `close` | [Know that a number is connected](../operations.md#know-that-a-number-is-connected) |

[Problems and what to do](../troubleshooting.md) has the rest.
