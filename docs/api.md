# API reference

The server describes itself:

| Address | What it is |
|---|---|
| `/docs` | A page with every route: what it takes, an example, what comes back and which key opens it. You can call the routes from there. |
| `/openapi.json` | The same as an OpenAPI 3.1 document, for Postman, Insomnia, client generators and other programs. |

Both open without a key, and calling a route still needs one. They hold nothing of your server: no key, no
instance, no version. What you can read there is what this public code already says.

## Try a route

1. Open `/docs` and press **Authorize**. Paste the global key, or the key of an instance if you only need its routes.
2. Open a route, press **Try it out**, change the example and press **Execute**.

The calls are real: a message you send, arrives. The key stays in the page and is forgotten when you reload it.

If your server has a list of sites in `CORS_ORIGIN`, put in `SERVER_URL` the address where you open the page: that one is
always accepted. From any other, the calls are refused with "Not allowed by CORS". With `*`, the default, there is
nothing to do.

The page is served whole by your server. It loads nothing from other sites, and its content policy does not let it
talk to any other.

## Turn it off

```bash
SERVER_DISABLE_DOCS=true
```

`/docs` and `/openapi.json` then answer 404, and the rest of the API does not change. They are on by default because
they give away nothing that is not public. This only hides the list of routes: `GET /` goes on saying what this is, as the
next part explains.

## What `GET /` says

It needs no key, and it is what the health check of Docker asks for:

| Field | What it is |
|---|---|
| `message` | That it is working |
| `notice` | That the system uses Evolution API. The [license](../LICENSE) asks for it |
| `version`, `compatibleWith` | The version of YapYeti, and the version of Evolution API that it is based on |
| `clientName` | The value of `DATABASE_CONNECTION_CLIENT_NAME` |
| `documentation` | The address of `/docs`, unless it is off |
| `whatsappWebVersion` | The version of WhatsApp Web that it uses |

If you do not want everybody to read it, close `/` in your proxy, and only that address. Whoever administers the system still has
to be able to know that it uses Evolution API.

## Describe a new route

The list of routes is read from the running router, so a new route shows up by itself, as "Not described yet".
`npm run openapi:check` fails until you describe it:

1. Open its area in `src/api/openapi/areas/`. A new area also goes in `index.ts`.
2. Add an entry with the method and the full path as its name:

```ts
'POST /group/updateGroupSubject/:instanceName': {
  summary: 'Change the name of a group',
  schema: updateGroupSubjectSchema,
  example: { groupJid, subject: 'Neighbours of number 12' },
  status: 201,
  returns: 'It was changed.',
},
```

`schema` is the same object that the route gives to its validator, never a copy: the fields, the types and which ones
are required come from it. The rest of the options are explained in `src/api/openapi/description.ts`:

* A field that the route reads and the validator does not know goes in `unchecked`.
* A field that the validator knows and the route ignores goes in `unused`, and is not shown. So does the old name of a
  field, which still works.
* What the validator should ask for and does not goes in `required`.
* A route that only works in one kind of instance has `only: 'web'` or `only: 'official'`, or its whole area does.
* What a field means is in `field-notes.ts`, once for all the routes that have it.
* A route that always refuses has `status: 400`, and goes in `alwaysRefused` of `test/unit/openapi.test.ts`.

What the server sends to a webhook is in `src/api/openapi/webhooks.ts`.

Use made-up data in the examples: phones from `15550100001` on, and `example.com`.

3. Record what it gives back. This sends the examples to a server with a simulated WhatsApp and writes
   `recorded-answers.ts`:

```bash
npm run build
RECORD_ANSWERS=true npm run test:integration -- openapi
```

If the route needs an answer from WhatsApp, add it to `test/support/documented-calls.ts`. If it cannot be called there,
add it to `skipped` with the reason, and write its answer in `answers.ts` from what the code returns. Nothing compares
that one with a real answer: read the code with care.

4. Write the client of `sdk/typescript` again, which takes its methods and types from here:

```bash
npm run sdk:generate
```

If two routes would have the same method, it asks for a name in `sdk/typescript/generate.ts`. A route that only reads goes in
`READS`, in the same file, and the client repeats it when it fails. Leave out anything that sends, calls or changes something.

## What the tests check

| Test | It fails when |
|---|---|
| `npm run openapi:check` | A route has no description, or a description has no route. A route shows no answer, and there is no reason for it. The schema or the status is not the one the route uses. An example does not pass the validator. The document is not valid OpenAPI 3.1. A route that only works in WhatsApp Web, or only in the official API, does not say so. The client of `sdk/typescript` is not up to date. |
| `npm run test:integration -- openapi` | A documented example is refused, or the answer has other fields than the documented ones. A webhook receives something else than the page says. |

No test reads the prose. Check `summary`, `details`, `returns` and `errors` against the code when you write them.
