# Use it from your code

At the end, a program of yours sends a WhatsApp message and knows what to do when YapYeti says no.

You need YapYeti running, an instance called `support` [linked to WhatsApp](link-a-number.md), and a terminal in the folder of
YapYeti. The answers of this page show only what to look at. `...` is a value that will be another one.

**In TypeScript or JavaScript**, use [the client](../../sdk/typescript/README.md): each route is a method with types, and it already does
what this page explains. Its guide starts from an empty folder.

**In any other language**, the API is plain HTTP with JSON. This is the whole of it in Python, without packages.

## Send a message

1. Your program needs the address and the **key of the instance**, which is the `hash` that you got when you created it. If you do not have
   it, this asks for it. Do not use the global key, which opens every account:

   ```bash
   KEY=$(grep '^AUTHENTICATION_API_KEY=' .env | tail -1 | cut -d= -f2- | tr -d "\"'")
   export YAPYETI_URL=http://localhost:8080
   export YAPYETI_KEY=$(curl -s "$YAPYETI_URL/instance/fetchInstances?instanceName=support" -H "apikey: $KEY" \
     | sed -n 's/.*"businessId":[^{}]*"token":"\([^"]*\)".*/\1/p')
   test -n "$YAPYETI_KEY" && echo "I have the key"
   ```

   ```text
   I have the key
   ```

   If it does not say it, this server does not show the keys: write in this terminal `export YAPYETI_KEY=` and the `hash`.

2. Save this as `send.py`. It needs Python 3.9 or later:

   ```python
   # send.py
   import json
   import os
   import sys
   import urllib.error
   import urllib.request


   def call(method, path, body=None):
       request = urllib.request.Request(
           os.environ["YAPYETI_URL"] + path,
           method=method,
           data=json.dumps(body).encode() if body is not None else None,
           headers={"apikey": os.environ["YAPYETI_KEY"], "content-type": "application/json"},
       )
       # The messages of an account leave one after another: this one can wait for its turn for almost a minute.
       with urllib.request.urlopen(request, timeout=90) as answer:
           return json.load(answer)


   number, text = sys.argv[1:]
   try:
       sent = call("POST", "/message/sendText/support", {"number": number, "text": text})
       print("Sent:", sent["key"]["id"])
   except urllib.error.HTTPError as error:
       reason = error.read().decode()
       # A server that failed, or a proxy that did not wait. The message may have left: look before you send it again.
       if error.code >= 500:
           print("Failed:", error.code, reason)
           sys.exit(2)
       # The server said no, and nothing was sent.
       wait = error.headers.get("Retry-After")
       print("Refused:", error.code, reason, f"Wait {wait} seconds" if wait else "")
       sys.exit(1)
   except OSError as error:
       # There was no answer, and the message may have left too.
       print("No answer:", error)
       sys.exit(2)
   ```

3. Send. Change the number for one that you can look at, with its country code and only digits:

   ```bash
   python3 send.py 15550100001 'Hello from my program'
   ```

   ```text
   Sent: ...
   ```

4. See how it says no. Nobody has this number:

   ```bash
   python3 send.py 15550100404 'Is anybody there?' || true
   ```

   ```text
   Refused: 400 ..."exists":false...
   ```

## What to do with each answer

| Status | What it means | Send it again? |
|---|---|---|
| `200`, `201` | It is done | |
| `400` | Something in the request is wrong, that number is not on WhatsApp, or the account is not connected. `response.message` says what | No: correct it |
| `401` | The key is wrong, it is the one of another instance, or there is no instance with that name | No |
| `403` | It is not allowed, such as a name in use or a number that cannot be called | No |
| `404` | There is no such route. With the global key, also no such instance | No |
| `429` | A [send limit](../send-limits.md) or a [limit of calls](../voice/README.md#limits). Nothing was sent | After the seconds of `Retry-After`. Without that header, when a call ends |
| `500` or more | Something failed. With `Connection Closed`, the account is not connected | Look first at whether it left |
| No answer | You do not know | Look first at whether it left |

- **To look at whether it left**, ask `POST /chat/findMessages/support` for the last ones with
  `{"where": {"key": {"fromMe": true}}}`. YapYeti does not know that two requests are the same message, so sending twice arrives twice.
- **Wait more than 60 seconds for each answer**, also in the proxies in between. If you hang up while a message waits for its turn, it is
  cancelled.
- **Never call it from a web page or an app**: whoever opens it can take the key out. Call it from your server.
- To know of the messages that arrive, [receive events](receive-events.md).

## Every route

`/docs` of your server has all of them, with a button to try them. The same, for a program that writes a client in your language or for
Postman and Insomnia:

```bash
curl -s http://localhost:8080/openapi.json -o openapi.json
head -c 18 openapi.json
```

```text
{"openapi":"3.1.0"
```

## If it does not work

| What you see | Why, and what to do |
|---|---|
| `Refused: 401` | `YAPYETI_KEY` is empty or of another instance. In a new terminal, do step 1 again |
| `Refused: 429` | It is a limit, not a failure. Wait the seconds that it says, or [change the limit](../send-limits.md) |
| `No answer:` with `Connection refused` | YapYeti is not running, or `YAPYETI_URL` is another address: `docker compose ps` |
| `KeyError: 'YAPYETI_URL'` | Step 1 was done in another terminal |

[Problems and what to do](../troubleshooting.md) has the rest.
