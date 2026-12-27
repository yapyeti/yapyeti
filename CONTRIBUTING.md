<!-- Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0. -->

# Contributing to YapYeti

Be respectful. Harassment and abuse are not accepted.

## Bugs and ideas

Look first in the [issues](https://github.com/yapyeti/yapyeti/issues). If it is not there, open one with the form for bugs
or the one for ideas. Never paste keys, sessions, phone numbers or messages of real people.

A security problem is not an issue: see [SECURITY.md](./SECURITY.md).

## Set it up

You need Node.js 24, ffmpeg and Docker.

```bash
npm ci
cp .env.example .env            # write your own AUTHENTICATION_API_KEY
export DATABASE_PROVIDER=postgresql
export DATABASE_CONNECTION_URI='postgresql://evolution:evolution@localhost:5432/evolution_db?schema=evolution_api'
docker compose -f docker-compose.dev.yaml up -d   # PostgreSQL and Redis, on this computer only
npm run db:generate
npm run db:deploy
npm run dev:server
```

## Pull requests

1. Create a branch from `main`.
2. Make one change, with its test. A test that passes without your change proves nothing: break the code on purpose and see
   it fail.
3. Run what the automation runs:

   ```bash
   npx tsc --noEmit
   npm run lint:check
   npm test
   npm run build
   npm run test:integration   # needs the build, and an empty PostgreSQL and Redis of its own
   ```

   The integration tests take their servers from `DATABASE_CONNECTION_URI` and `CACHE_REDIS_URI`, and write in them. Do not
   point them at data you want to keep: [Test your change](docs/testing/README.md#test-your-change) has the commands to give them
   their own, and what else to run for a guide, for the installation or for the speed.
4. If somebody who already uses the API will notice the change, add a line to [CHANGELOG.md](./CHANGELOG.md).
5. Write the commits as [Conventional Commits](https://www.conventionalcommits.org/), such as `fix(webhook): …`. A hook
   checks it.
6. Open the pull request against `main`.

[AGENTS.md](./AGENTS.md) has the rules of the code, for people and for agents.

## Publish a version

An image is only published by hand, from a tag: change `version` in `package.json` and `package-lock.json`, create the tag
`v<version>`, and start *Publish the image* on that tag, in the **Actions** tab.

## License

What you contribute is under the [LICENSE](./LICENSE) of this repository: Apache 2.0 with additional conditions. The names
and logos of Evolution API are governed by [TRADEMARKS.md](./TRADEMARKS.md): do not add them to anything people see, except
to say that YapYeti is based on it.
