# How a version is tested

- [Test your change](#test-your-change), before you open a pull request.
- [What the gate runs](#what-the-gate-runs), before a version.

## Test your change

You need what [CONTRIBUTING](../../CONTRIBUTING.md#set-it-up) installs. Nothing here reaches WhatsApp: the tests bring a simulated one.

1. While you work, run only the tests of what you change:

   ```bash
   npx vitest run test/unit/documentation.test.ts
   ```

2. The integration tests start the API that you built, and write in its database. Give them one of their own, and a Redis:

   ```bash
   docker run -d --name yapyeti-test-postgres -p 127.0.0.1:55432:5432 \
     -e POSTGRES_USER=evo -e POSTGRES_PASSWORD=evo -e POSTGRES_DB=evolution postgres:15
   docker run -d --name yapyeti-test-redis -p 127.0.0.1:56379:6379 redis:8-alpine
   ```

   ```bash
   export DATABASE_PROVIDER=postgresql
   export DATABASE_CONNECTION_URI='postgresql://evo:evo@localhost:55432/evolution?schema=evolution_api'
   export CACHE_REDIS_URI=redis://localhost:56379
   npm run build
   npm run test:integration -- test/integration/api.integration.test.ts
   ```

3. Before you open the pull request, run all of it, in this order. Stop at the first one that fails:

   ```bash
   npx tsc --noEmit &&
   npm run lint:check &&
   npm test &&
   npm run build &&
   npm run test:integration
   ```

   A test that fails only because it took too long can be the computer, busy with something else: run it again alone. Do not raise its
   limit.

   Some tests ask the DNS for `example.com`, and go no further. Where that name has no answer, they fail.

4. Break your change on purpose, and see a test fail. If none does, one is missing.

5. Take the two servers out:

   ```bash
   docker rm -f yapyeti-test-postgres yapyeti-test-redis
   ```

Some changes need something more:

| You change | Run also |
|---|---|
| A guide, or an answer that a guide shows | `npm run test:integration -- test/integration/guides.integration.test.ts`. It follows the guides as they are written, with a stand-in for Docker. It needs curl, Git, OpenSSL and Python 3 |
| The installation, the image or the copies | `test/guides/with-docker.sh`. It follows the same guides with the real Docker, in a container that it deletes at the end. It needs Linux, and downloads the images and the packages |
| Something that every message or request goes through | The steps `prepare`, `image` and `load` of [the bench](../../test/load/README.md#run-it-by-hand), in your branch and in `main`, on the same quiet computer. Compare the two reports: the limits of `server.json` are of another machine, and say nothing about yours |
| The fields or the routes of the API | `npm run sdk:generate`, and commit what it writes |

## What the gate runs

The gate runs these steps on a branch, and stops at the first one that fails:

1. The types, the code style and the build.
2. The unit tests, and the integration tests with their own PostgreSQL and Redis.
3. The production image, started from an empty database with PostgreSQL and with MySQL.
4. A search for secrets in the new commits, and for known vulnerabilities in what production installs.
5. The load: texts from 1, 10 and 50 instances, reads with 200,000 messages stored, two customers at once, simultaneous
   calls, wrong keys, very large bodies, and webhooks that are slow or never answer. The limits of what depends on the machine
   (times, processor and the memory of the large bodies) come from three runs of the reference branch. The rest are fixed, such
   as no failed send.
6. When it is asked for, an hour of steady work. Its times have limits, taken from a single run. The memory, the connections and
   the descriptors are measured, and still have none.

The load runs against the production image over a simulated WhatsApp, on a network without internet. It refuses to start
against anything else, so it cannot reach a real server by mistake.

[How to run it, its scenarios and its limits](../../test/load/README.md) are next to the code. It needs Bash, Git, and Docker with
Compose and buildx. The report also needs Node, and the locks of a shared machine, `flock`.
