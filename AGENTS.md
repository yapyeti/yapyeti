<!-- Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0. -->

# AGENTS.md

Rules for whoever changes this repository, person or agent.

YapYeti is a REST API for WhatsApp with many instances (one per account), based on Evolution API 2.4.0. Node.js 24,
TypeScript, Express 5, Prisma 7 with PostgreSQL or MySQL 8, and Redis.

## Commands

```bash
npx tsc --noEmit            # types
npm run lint:check          # npm run lint fixes them
npm test                    # unit and contract tests: no server, no database
npm run build
npm run test:integration    # needs the build, PostgreSQL and Redis: see CONTRIBUTING.md
npm run sdk:generate        # after a change in the API: writes the client of sdk/typescript again
npm run db:generate         # needs DATABASE_PROVIDER and DATABASE_CONNECTION_URI; run it after npm ci
```

## Where things are

- `src/api/routes`, `controllers`, `services`, `dto`: a route, what it calls, what it does, what it takes.
- `src/api/integrations/channel`: WhatsApp Web (Baileys), Meta Cloud API, EvoHub and the Evolution channel.
- `src/api/integrations/chatbot`, `event`, `storage`: bots and Chatwoot; webhook, WebSocket and queues; S3.
- `src/api/openapi`: the documentation of `/docs`. The routes come from the router, the texts from `areas/`.
- `src/validate`: the JSON Schemas of what comes in. `src/config`: the settings.
- `prisma`: one schema and one folder of migrations per database. `psql_bouncer` uses the migrations of PostgreSQL.
- `sdk/typescript`: the client for programmers. Its `generated.ts` comes from `src/api/openapi`: do not edit it.
- `tools`: programs that run apart: the voice connectors, one of them the phone in the browser (`voip-browser-phone`); `web-panel`, to read the chats and answer; `crm-connector`, which logs the conversations and calls in a CRM; and `mcp-server`, with which an AI uses one account. `patches`: changes to dependencies, explained in `patches/README.md`.

## Rules

**Instances**
- Whoever has the key of an instance only reaches that instance. Every query and every cache key goes with its
  `instanceId`, and never trusts one that comes in the body.

**Routes**
- Extend `RouterBroker` and validate with `dataValidate` and a JSON Schema (JSONSchema7). DTOs are plain classes, without
  decorators.
- Describe a new route in its area of `src/api/openapi/areas`: a test fails without it.
- An error answers with its own status and says what to do. An answer never says that all went well when it did not.

**Compatibility**
- What was written for Evolution API 2.4.0 works here. Do not rename routes, headers, variables, tables, cache prefixes,
  queues, events or metrics, although they say `evolution`.
- The name that people see is in `src/config/product.config.ts`. Do not write it by hand in `src/`.
- The web panel is optional. Without `manager/dist` everything else works, and the image builds.

**License**
- Do not change `LICENSE`, nor remove anything from `NOTICE` or `TRADEMARKS.md`.
- The notice that the system uses Evolution API is a condition of the license. It stays in `GET /`, in `/docs` and in the
  output at start.

**Database**
- A migration that is published is never edited. A new one goes in the folders of both databases, with the three schemas.

**Settings**
- A new variable goes in `src/config/env.config.ts` and in `.env.example`, with what happens without it. Its default does
  not change what an existing installation does.

**Data**
- No key, session, phone number or message in the log, in a test or in a commit. The phones of the tests are made up.
- An address that a user writes is asked for through `src/utils/outboundHttp.ts` or `publicHttpAgents.ts`, which refuse
  internal networks and have limits of time and size.

**Tests**
- Every change has a test that fails without it. Do not change a test to accept an effect: remove the effect.
- Nothing in the tests reaches WhatsApp or the internet. `test/support` has a simulated WhatsApp.

**Writing**
- Code, comments, errors and documentation, in English. Comments say why, not what.
- Conventional Commits, with a header of 100 characters at most. A change that users notice has its line in `CHANGELOG.md`.
