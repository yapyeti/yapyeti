# Move from Evolution API

How to go from Evolution API 2.3.7 or 2.4.0 to YapYeti with your accounts and messages, and how to go back. Other
versions are not covered.

> **Never run both with the same session.** If Evolution API and YapYeti connect the same linked number at the same time,
> even for a moment, WhatsApp closes the session and you have to scan the QR code again. The old one has to be **stopped**
> before the new one starts, and the other way round when you go back. This includes a copy that you start to rehearse.

**What has been tried, and what has not:**

| | |
|---|---|
| Tried with a real WhatsApp | Going from one version of this code to the next with the session kept, and going back on a copy |
| Tried without WhatsApp | A database of 2.3.8 with 20,000 messages: it was migrated in 33 seconds, with its instance, key, webhook and messages |
| **Not verified** | Coming from an original 2.3.7 or 2.4.0 **with a linked phone**. The session should be kept, because it is stored in the same place and in the same way. Be ready to scan the QR code again |

Choose a quiet moment: the API is stopped from step 2 to step 6. In a large database the new indexes can take a while.

This guide is for an installation with the `docker-compose.yaml` of Evolution API, with PostgreSQL. For the others, read it
whole and then see [Without Docker](#without-docker) or [MySQL](#mysql). It does not cover Docker Swarm, several
copies of the API, or a panel that deploys it with names of its own. There, stop the whole stack or service from the panel, with 0
replicas and without automatic redeploy, before you start YapYeti.

## 1. See what you have

In the folder of Evolution API:

```bash
docker compose ps
docker inspect -f '{{.Config.Image}} {{index .Config.Labels "com.docker.compose.project"}}' evolution_api
```

The second one gives the image and the **name of the project**. Docker puts that name before the ones of the volumes, where
your data is. Keep it, and make a folder for the copy:

```bash
PROJECT=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' evolution_api) &&
export PROJECT OLD="$PWD" BACKUP="$HOME/evolution-backup-$(date +%Y%m%d-%H%M)" &&
mkdir -m 700 "$BACKUP" &&
echo "PROJECT=$PROJECT BACKUP=$BACKUP OLD=$OLD"
```

**Write down the three values**: you need them to go back. If it does not print them, solve the error and run it again. Do the
rest in this same terminal. If your containers have other names, change them in the commands.

## 2. Stop it and make a copy

Everything is copied with the API stopped, so that the database and Redis are of the same moment. **Redis has the only
copy of the encryption keys** of each session: without it, a copy of the database is not enough.

**These commands copy only the PostgreSQL and the Redis of this `docker-compose.yaml`.** If `DATABASE_CONNECTION_URI` or
`CACHE_REDIS_URI` in your `.env` point to another server, that one is not copied: with the API stopped, copy it with its own tools.

**Do this step only once**, before step 3. The block stops at the first error, and it never writes over another copy:

```bash
(
  set -e
  test -d "$BACKUP"
  test ! -e "$BACKUP/database.dump"
  docker inspect evolution_api evolution_redis > /dev/null
  docker compose stop api
  docker compose exec -T evolution-postgres sh -c 'pg_dump -Fc -U "$POSTGRES_USER" "$POSTGRES_DB"' < /dev/null > "$BACKUP/database.dump"
  docker compose stop redis
  docker run --rm --volumes-from evolution_redis -v "$BACKUP":/backup alpine tar -C /data -czf /backup/redis.tgz .
  docker run --rm --volumes-from evolution_api -v "$BACKUP":/backup alpine tar -C /evolution/instances -czf /backup/instances.tgz .
  cp .env docker-compose*.yaml "$BACKUP"
  docker tag "$(docker inspect -f '{{.Image}}' evolution_api)" evolution-api:before
  docker compose exec -T evolution-postgres pg_restore -f /dev/null < "$BACKUP/database.dump"
  tar -tzf "$BACKUP/redis.tgz" > /dev/null
  tar -tzf "$BACKUP/instances.tgz" > /dev/null
  echo "copy good"
)
```

It keeps your image as `evolution-api:before`, because `latest` can change, and reads the whole copy at the end. **Go on only if it
says `copy good`.** If not, `docker compose up -d api` starts the old one again. Look at the error and at the free space of the disk,
and begin again at the command of step 1 that makes the folder, which will have another name.

The copy holds your keys, sessions and messages. Keep it where nobody else can read it.

Now remove the containers. **Without `-v`**, which would delete the data:

```bash
docker compose down --remove-orphans
```

`--remove-orphans` also removes the panel of port 3000, if it is there. YapYeti does not include that panel: [the one
for the chats](web-panel.md) is installed apart.

## 3. Download YapYeti with your settings

In another folder, so that the old one stays as it was. **Do not start from `.env.example`**: use your own `.env`.

```bash
echo "project: ${PROJECT:?write PROJECT first}" &&
ls "${BACKUP:?write BACKUP first}/.env" &&
cd "${OLD:?write OLD first}/.." &&
git clone https://github.com/yapyeti/yapyeti.git &&
cd yapyeti &&
install -m 600 "$BACKUP/.env" .env &&
printf '\nCOMPOSE_PROJECT_NAME=%s\n' "$PROJECT" >> .env
```

The first command that fails stops the rest. **Solve the error before you go on**, and run it all again. If it says
`write ... first`, it is a new terminal: `export` the three values that step 1 printed. If it says that `yapyeti` already exists,
give that folder another name first.

**The last line is what makes it find your data.** Without it Docker creates new volumes and YapYeti starts empty. Your data
is not lost: run `docker compose down`, without `-v`, write the line, and do steps 5 and 6 again.

If you had changed `docker-compose.yaml`, or have a `docker-compose.override.yaml`, put your changes in a
`docker-compose.override.yaml` here, without any `image:` or `build:` for `api`.

The `docker-compose.yaml` of Evolution API 2.3.7 also put the API in the network `dokploy-network`, and this one does not. If
Dokploy, a proxy or another program reaches the API through it, add this to that file:

```yaml
services:
  api:
    networks:
      dokploy-network:
        aliases: [evolution_api]
networks:
  dokploy-network:
    external: true
```

## 4. Check `.env`

Do it now: the database is migrated **before** the API checks its settings, and after that the way back is the copy.

| Setting | What to do |
|---|---|
| `AUTHENTICATION_API_KEY` | If it is one of those that Evolution API published in its examples, such as the one that starts with `429683C4`, YapYeti does not start. Write one of your own and give it to your programs |
| `POSTGRES_DATABASE`, `POSTGRES_USERNAME`, `POSTGRES_PASSWORD` | They have to be there, with the values that the database was created with |
| `DATABASE_CONNECTION_URI` | Leave it as it was. The database is still called `evolution-postgres` |
| `CACHE_REDIS_URI` | It has to be `redis://evolution-redis:6379/6`, or not be there. The example of Evolution API has `localhost`, which inside Docker reaches nothing: if yours was like that, Redis has no keys of your sessions, and you may have to scan the QR codes again |
| `OUTBOUND_ALLOW_PRIVATE_NETWORK` | Write `true` if a webhook, Chatwoot, n8n, a bot or a proxy is on your own network or in another container. Without it **their events are lost**, and only the log says so. It opens the internal network also to the files and links that are sent |
| `PROXY_HOST` | With the address of a list of proxies (proxyscrape), the accounts no longer connect without a proxy when the list fails. `connect` answers `424`, and the linked ones try again. With any proxy, the files that arrive now go through it too: check that it lets `*.whatsapp.net` through and that its data allowance is enough. See [With a proxy](../README.md#with-a-proxy) |
| `DATABASE_CONNECTION_CLIENT_NAME` | If it changes, your instances do not appear. See the table below |
| `*_GROUP_UPDATE` | They are now called `*_GROUPS_UPDATE`. The old name is not read |
| `WEBSOCKET_ALLOWED_HOSTS` | It no longer lets anybody in. Every client sends an `apikey`, also from the same computer |
| `CHATBOT_SEND_INSTANCE_TOKEN` | Without it your bots get the key of the instance, as before. `.env.example` has `false`: if you copy that line and your bot calls the API back, it stops working |
| `DATABASE_BOUNCER_CONNECTION_URI` | It is not read since 2.4.0. The address of PgBouncer goes in `DATABASE_CONNECTION_URI` |
| `METRICS_PASSWORD`, `METRICS_ALLOWED_IPS` | `/metrics` asks for both. The list refused nobody before, and now it does: write the address of your Prometheus. Behind Docker the request does not come from `127.0.0.1` |
| `S3_SKIP_POLICY` | It is not read: new buckets are private, and the API gives signed addresses. A bucket that Evolution API made public **stays public** until you remove its read policy in your storage |
| `CONFIG_SESSION_PHONE_CLIENT`, `CONFIG_SESSION_PHONE_NAME` | They are not read, as in 2.4.0. Remove them |
| `WA_BUSINESS_APP_SECRET`, `EVOLUTION_WEBHOOK_SECRET`, `EVOLUTION_HUB_WEBHOOK_SECRET` | Set the one of each channel that you use: the official API, the Evolution channel and EvoHub. Without it, whoever knows the id of the number can post false messages |
| `SERVER_TYPE=https` | The certificate and its key have to be readable by the user `node` (uid 1000) |

**Variables that are not in your `.env`** had a value that you may not know of. The image of Evolution API brought its own
example inside, so with Docker nothing changes. Without Docker the code had others: write the ones of the middle column if
the variable is missing.

| Variable | Without Docker it was | With Docker, and now |
|---|---|---|
| `DATABASE_CONNECTION_CLIENT_NAME` | `evolution` | `evolution_exchange` |
| `CACHE_REDIS_ENABLED` | `false` | `true` |
| `CACHE_REDIS_PREFIX_KEY` | `evolution-cache` | `evolution` |
| `DATABASE_SAVE_DATA_INSTANCE`, `DATABASE_SAVE_DATA_NEW_MESSAGE` and the other `DATABASE_SAVE_*` | `false` | `true` |
| `S3_PORT`, `S3_USE_SSL` | `9000`, `false` | `443`, `true` |

`TELEMETRY_ENABLED` is the exception: it was on, and now it is off unless you write it.

## 5. Build it and give it its folder

YapYeti does not run as root inside the container, and Evolution API did. Give the volume to the new user:

```bash
docker compose build &&
docker compose run --rm --no-deps --user root --cap-add CHOWN --entrypoint chown api -R node:node /evolution/instances
```

## 6. Start it and check

Make sure that the old one is not running, under any name: `docker ps` must not show `evolution_api`, nor any container of an
`evolution-api` image.

**YapYeti also connects the linked instances that were stored as `close`**, which Evolution API left alone. If you had moved one
of those numbers to another server, stop it there first, or take the device out on the phone: the same session must not be
used twice.

```bash
docker compose up -d --wait
docker compose logs --tail 50 api
KEY=$(grep '^AUTHENTICATION_API_KEY=' .env | tail -1 | cut -d= -f2- | tr -d "\"'")
curl http://localhost:8080
curl http://localhost:8080/instance/fetchInstances -H "apikey: $KEY"
```

**With many messages the migration can take longer than `--wait` waits**, some four minutes, and the command ends saying
`unhealthy`. Do not stop it: follow it with `docker compose logs -f api` until it says `HTTP - ON: 8080`. Stopping it halfway
can leave it without starting: see [If the migration stops halfway](operations.md#if-the-migration-stops-halfway).

1. `GET /` says `Welcome to YapYeti`.
2. `fetchInstances` gives **all your instances**. If it gives `[]`, look at `COMPOSE_PROJECT_NAME` and
   `DATABASE_CONNECTION_CLIENT_NAME`.
3. Each linked one gets to `open` in a minute or two. If one stays in `close` or `connecting`, ask for a code with
   `GET /instance/connect/{instanceName}`, as in the [README](../README.md#send-your-first-message). **Do not delete the
   instance to create it again**: its messages and settings would be deleted.
4. Send a message, receive another one and see that it gets to your program.

Do not send in bulk on the first day: YapYeti asks WhatsApp again for the numbers that it had checked.

## Go back

If something is wrong, go back soon. **What came or was sent after step 6 is lost** in the database. The keys of the session
go back in time too: some messages may not open, and WhatsApp may ask you to scan the code again. Going back to an original
Evolution API with a linked phone is **not verified**.

Do not start the old version on the migrated database: it is not verified. Restore the copy.

1. **In a new terminal**, first write the two full paths that step 1 printed: `export BACKUP=...` and `export OLD=...`. `OLD` is the
   folder of Evolution API, not the one of YapYeti.

2. **If the old folder already has a `docker-compose.override.yaml`**, add `image: evolution-api:before` under `api` in it. If not,
   the next block makes it.

3. Stop YapYeti, in its folder. Without `-v`:

   ```bash
   docker compose down
   ```

4. Restore. The block goes by itself to the old folder, reads the whole copy before it deletes anything, and stops at the first
   error:

   ```bash
   (
     set -e
     cd "${OLD:?write OLD first}"
     grep -q 'container_name: evolution_api' docker-compose.yaml
     test -s "${BACKUP:?write BACKUP first}/database.dump"
     test -s "$BACKUP/redis.tgz"
     test -s "$BACKUP/instances.tgz"
     tar -tzf "$BACKUP/redis.tgz" > /dev/null
     tar -tzf "$BACKUP/instances.tgz" > /dev/null
     docker image inspect evolution-api:before > /dev/null
     test -e docker-compose.override.yaml || printf 'services:\n  api:\n    image: evolution-api:before\n' > docker-compose.override.yaml
     grep -q 'image: evolution-api:before' docker-compose.override.yaml
     docker compose up -d evolution-postgres
     until docker compose exec -T evolution-postgres sh -c 'pg_isready -q -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < /dev/null; do sleep 1; done
     docker compose exec -T evolution-postgres pg_restore -f /dev/null < "$BACKUP/database.dump"
     echo "copy good, restoring"
     docker compose exec -T evolution-postgres sh -c 'dropdb --force -U "$POSTGRES_USER" "$POSTGRES_DB" && createdb -U "$POSTGRES_USER" "$POSTGRES_DB"' < /dev/null
     docker compose exec -T evolution-postgres sh -c 'pg_restore --exit-on-error -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < "$BACKUP/database.dump"
     docker compose create api redis
     docker run --rm --volumes-from evolution_redis -v "$BACKUP":/backup alpine sh -c 'find /data -mindepth 1 -delete && tar -C /data -xzf /backup/redis.tgz'
     docker run --rm --volumes-from evolution_api -v "$BACKUP":/backup alpine sh -c 'find /evolution/instances -mindepth 1 -delete && tar -C /evolution/instances -xzf /backup/instances.tgz'
     echo restored
     docker compose up -d api
   )
   ```

5. **Only if you used the panel of port 3000**, start it too. It is apart from the API and its data: if this fails, they go on
   working. If the error names `nginx.conf`, that file of Evolution API is missing in the folder.

   ```bash
   cd "${OLD:?write OLD first}" && docker compose up -d frontend
   ```

**Without `copy good`**, nothing has been deleted. With it and **without `restored`**, it stopped halfway: do not start anything,
solve the error and run the block again.

The database is deleted and created, and not only filled again, because the tables of YapYeti would stay and a later update would
fail.

## What changes for your programs

Routes, headers, tables, queues and event names are the same. This is what you may notice. The whole list is in the
[CHANGELOG](../CHANGELOG.md#upgrade-notes).

**There is no license to activate.** The `503 LICENSE_REQUIRED` of 2.4.0 does not exist here, nor do `/license/*`, `/health`
and `/server/ok`. If something watched those two, use `GET /`.

**Sending:**

- **The accounts that you bring have no send limits**, as before. The new ones are born with 10 messages a minute, 200 a day
  and 3 a day to unknown people. See [Send limits](send-limits.md).
- `429` with `Retry-After`: a limit is full, and nothing was sent.
- `400` that says that the connection is suspended: WhatsApp warned of too many messages, and all the sends of that account
  stop, **also without limits**. Find out why, and then call `POST /settings/resumeSending/{instanceName}`.
- Wait at least 60 seconds for the answer.

**Receiving:**

- `date_time` is in UTC. It was the local time of the server, although it ended in `Z`.
- Coming from 2.3.x to 3.0.0 or 3.0.1, the quotes and mentions of photos, audios, videos and documents are only in
  `data.message.<type>Message.contextInfo`. Since 3.0.2 they are also in `data.contextInfo`, as before.
- Coming from 2.3.x, a message of a chat with disappearing messages comes without the `ephemeralMessage` around it.
- The `User-Agent` of the webhooks is `YapYeti-Webhook/<version>`.

**Your data:** the memory of checked numbers (`IsOnWhatsapp`) starts empty, and fills up again with use. A copy of an API key
that the sessions of the bots kept is deleted; nothing read it.

## Without Docker

**Not verified** with an original version. The order is the same: stop the old process, copy, and only then start the new one.

1. Stop Evolution API, and stop whatever starts it again by itself, such as `pm2` or `systemd`.
2. Copy the database with `pg_dump -Fc`. Then stop Redis and copy its files, and then the folder `instances` and `.env`.
3. Install YapYeti in another folder as in [Without Docker](../README.md#without-docker), with **your** `.env` and your folder
   `instances`. Go through the tables of step 4: here the middle column matters.
4. `npm run db:deploy` migrates the database. Then start it and check, as in step 6.

To go back, delete the database, create it empty, and restore the copy with the tool that you made it with. Restore Redis and
`instances` too. The commands of [Go back](#go-back) are only for PostgreSQL with Docker.

## MySQL

**Not verified** with an original version. Follow the same steps with `mysqldump --single-transaction --routines` in place of
`pg_dump`, and read [MySQL](../README.md#other-databases) in the README. With `DATABASE_PROVIDER=mysql` in your `.env`, the build of
step 5 already makes the image for MySQL. MariaDB is not supported.

Coming from 2.3.x, look first for repeated labels. One of the migrations does not admit them, and stops halfway:

```sql
SELECT labelId, instanceId, COUNT(*) FROM Label GROUP BY labelId, instanceId HAVING COUNT(*) > 1;
```

If it gives any row, leave only one of each before you start YapYeti.

To go back, delete the database, create it empty, and restore the copy with the tool that you made it with. Restore Redis and
`instances` too. The commands of [Go back](#go-back) are only for PostgreSQL with Docker.
