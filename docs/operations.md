# Run it day by day

For an installation with `docker-compose.yaml` and its own PostgreSQL. The commands are run in its folder. With another database, or
without Docker, make and restore the copy of the database with its own tools; the rest is the same.

- [Know that a number is connected](#know-that-a-number-is-connected)
- [Make a copy](#make-a-copy) and [restore it](#restore-a-copy)
- [Update](#update)
- [Logs](#logs)
- [What fills the disk, and what stays after deleting](#what-fills-the-disk-and-what-stays-after-deleting)

## Know that a number is connected

`docker compose ps` says `healthy` when the API answers, **even if all the numbers are disconnected**. Ask for each one:

```bash
KEY=$(grep '^AUTHENTICATION_API_KEY=' .env | tail -1 | cut -d= -f2- | tr -d "\"'")
curl http://localhost:8080/instance/connectionState/support -H "apikey: $KEY"
curl http://localhost:8080/settings/sendLimits/support -H "apikey: $KEY"
```

Ask every few minutes from your monitoring, or listen to the event `CONNECTION_UPDATE`.

| What you see | What it is | What to do |
|---|---|---|
| `open`, and `sendStop` is `null` | All well | |
| `open`, and `sendStop` has something | WhatsApp warned of too many messages: it receives, but does not send | Find out why and slow down. Then `POST /settings/resumeSending/support` |
| `connecting` | It is reconnecting, or waits for the QR code | If it goes on for minutes, `GET /instance/connect/support` |
| `close` | The phone removed the device, WhatsApp refused it, or it gave up | `GET /instance/connect/support`. If it gives a code, scan it |

A cut of the network needs nothing: it connects again by itself, also after a restart. `connect` and `restart` answer `424`
when the connection with WhatsApp closed or the list of proxies could not be used, and `400` or `500` in the other failures.
The reason and what to do are in `response.message`: do that first, and do not repeat `connect` in a loop. A `200` is not a
failure: with `waitingForCode`, the code has not arrived yet, so ask again in a few seconds; if no code is expected, because
the account is already linked, the state is in `instance`.

**Do not delete an instance to repair it.** `DELETE /instance/delete/support` also deletes its messages, its settings, its
calls and its files.

## Make a copy

The three volumes go together. **Redis is not only a cache**: it has the only copy of the encryption keys of each session.
A copy of the database without the one of Redis, or of another moment, can make you scan every QR code again.

**These commands copy only the PostgreSQL and the Redis of this `docker-compose.yaml`.** If `DATABASE_CONNECTION_URI` or
`CACHE_REDIS_URI` in your `.env` point to another server, that one is not copied: with the API stopped, copy it with its own
tools, and restore it with them too.

The API stops for as long as the copy takes. The block stops at the first error, and it never writes over another copy:

```bash
export BACKUP="$HOME/yapyeti-backup-$(date +%Y%m%d-%H%M)"
(
  set -e
  mkdir -m 700 "$BACKUP"
  docker compose stop api
  docker compose exec -T evolution-postgres sh -c 'pg_dump -Fc -U "$POSTGRES_USER" "$POSTGRES_DB"' < /dev/null > "$BACKUP/database.dump"
  docker compose stop redis
  docker run --rm --volumes-from yapyeti_redis -v "$BACKUP":/backup alpine tar -C /data -czf /backup/redis.tgz .
  docker run --rm --volumes-from yapyeti_api -v "$BACKUP":/backup alpine tar -C /evolution -czf /backup/files.tgz instances recordings
  cp .env "$BACKUP"
  cp docker-compose.override.yaml "$BACKUP" 2> /dev/null || true
  git rev-parse HEAD > "$BACKUP/version" 2> /dev/null || true
  docker inspect -f '{{.Config.Image}}' yapyeti_api > "$BACKUP/image"
  docker compose exec -T evolution-postgres pg_restore -f /dev/null < "$BACKUP/database.dump"
  tar -tzf "$BACKUP/redis.tgz" > /dev/null
  tar -tzf "$BACKUP/files.tgz" > /dev/null
  echo "copy good: $BACKUP"
)
docker compose up -d --wait
```

- It reads the whole copy at the end. **If it does not say `copy good`, there is no copy**: look at the error and at the free
  space of the disk, and run it all again. The last command starts the API in both cases.
- Write down the folder that it says: you need it to restore.
- It has the keys, the sessions, the messages and the recordings, without encryption. Encrypt it before taking it out of the
  server, and delete the old ones: what you delete in YapYeti stays in them.
- The files of S3 are not here: use the copies of your provider.
- **A copy that has never been restored is not a copy.** To rehearse, use another computer. With internet, install YapYeti there
  up to the `.env`, and run `docker compose build`, `docker compose pull evolution-postgres redis` and `docker pull alpine`. Then
  **disconnect it from the internet**, and only then restore. Before you connect it again, run `docker compose down -v` **there**:
  if a copy connects while the real one is running, WhatsApp closes the session.

## Restore a copy

It **deletes what there is now** and leaves what there was. If you may still want what there is now,
[make a copy](#make-a-copy) of it first.

**On a new server**, first run `docker compose down` in the old one, without `-v`, and do not start it again: two servers with the
same session close it. Then download YapYeti as in the README, put the `.env` of the copy in its folder instead of a new one, and
the `docker-compose.override.yaml` if there is one, and run `docker compose build`. With the published image there is nothing to
build.

Write the folder of your copy in the first line. The block reads the whole copy before it deletes anything, and stops at the
first error:

```bash
export BACKUP="$HOME/yapyeti-backup-YYYYMMDD-HHMM"
(
  set -e
  test -s "$BACKUP/database.dump"
  test -s "$BACKUP/redis.tgz"
  test -s "$BACKUP/files.tgz"
  tar -tzf "$BACKUP/redis.tgz" > /dev/null
  tar -tzf "$BACKUP/files.tgz" > /dev/null
  docker compose up -d --wait evolution-postgres
  docker compose exec -T evolution-postgres pg_restore -f /dev/null < "$BACKUP/database.dump"
  echo "copy good, restoring"
  docker compose stop api redis
  docker compose exec -T evolution-postgres sh -c 'dropdb --force -U "$POSTGRES_USER" "$POSTGRES_DB" && createdb -U "$POSTGRES_USER" "$POSTGRES_DB"' < /dev/null
  docker compose exec -T evolution-postgres sh -c 'pg_restore --exit-on-error -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < "$BACKUP/database.dump"
  docker compose create api redis
  docker run --rm --volumes-from yapyeti_redis -v "$BACKUP":/backup alpine sh -c 'find /data -mindepth 1 -delete && tar -C /data -xzf /backup/redis.tgz'
  docker run --rm --volumes-from yapyeti_api -v "$BACKUP":/backup alpine sh -c 'find /evolution/instances /evolution/recordings -mindepth 1 -delete && tar -C /evolution -xzf /backup/files.tgz'
  echo restored
  docker compose up -d --wait
)
```

- **Without `copy good`**, nothing has been deleted: the folder is wrong, or the copy is.
- With `copy good` and **without `restored`**, it stopped halfway. Do not start the API: solve the error and run the block again.

## Update

These steps are for an image that you build. With the published one, see [Docker](docker.md#update).

1. Read the [CHANGELOG](../CHANGELOG.md), above all its upgrade notes.
2. [Make a copy](#make-a-copy). It is the way back.
3. In the same folder as always:

   ```bash
   git pull &&
   docker compose up -d --build --wait
   ```

The database is migrated when it starts. **With many messages it can take longer
than `--wait` waits**, some four minutes, and the command ends saying `unhealthy`. Do not stop it: follow it with
`docker compose logs -f api` until it says `HTTP - ON: 8080`. Stopping it halfway can leave it without starting: see
[If the migration stops halfway](#if-the-migration-stops-halfway).

**Do not start the new one in another folder while the old one runs**: they would use the same session.

To go back, return to the version of the copy and build it. Write the folder of your copy in the first line:

```bash
export BACKUP="$HOME/yapyeti-backup-YYYYMMDD-HHMM"
git checkout "$(cat "$BACKUP/version")" && docker compose build
```

**If it shows an error, stop here: do not restore.** Then follow [Restore a copy](#restore-a-copy). What came after the copy is lost. `git checkout main` returns to the latest.

### If the migration stops halfway

The log repeats `Migration failed` and names the migration, which starts with a date. If its name ends in `_index` or `_indexes`,
it was making an index, and what is left of it has to go first. Without this, the next try takes it as good:

```bash
docker compose stop api
docker compose exec -T evolution-postgres sh -c 'psql -U "$POSTGRES_USER" "$POSTGRES_DB"' <<'SQL'
SELECT format('DROP INDEX CONCURRENTLY %s', indexrelid::regclass) FROM pg_index WHERE NOT indisvalid \gexec
SQL
```

Then say that the migration has to be done again. Write in the first line the one that your log names:

```bash
MIGRATION=20261223201000_add_message_session_index
docker compose run --rm --no-deps -e PRISMA_MIGRATIONS_DIR=./prisma/postgresql-migrations --entrypoint node_modules/.bin/prisma api \
  migrate resolve --rolled-back "$MIGRATION" --schema ./prisma/postgresql-schema.prisma
docker compose up -d
```

If it is any other migration, restore the copy. If you had just moved from another
project, that is [Go back](from-evolution-api.md#go-back), and not the steps above.

### Security fixes of the system

The image is built with the packages of the day. Build it again now and then, also without a new version, to get the security
fixes of the system: `docker compose build --pull --no-cache` and `docker compose up -d --wait`. The published image is not
built again: its fixes come with the next version.

## Logs

```bash
docker compose logs --since 1h api
```

**Docker does not limit the size of the logs by itself**, and `LOG_LEVEL` comes with everything on. Create
`docker-compose.override.yaml`, or add this to the one you have:

```yaml
services:
  api:
    logging:
      driver: json-file
      options:
        max-size: 20m
        max-file: "5"
```

In `.env`, `LOG_LEVEL=ERROR,WARN,INFO,LOG` leaves out the detail. Apply both with `docker compose up -d`:
`docker compose restart` does not read them.

## What fills the disk, and what stays after deleting

```bash
docker system df -v
```

| What | How long it stays | How to limit it |
|---|---|---|
| Messages, chats and contacts, in the database | Until the instance is deleted | `DATABASE_SAVE_DATA_NEW_MESSAGE=false` and the other `DATABASE_SAVE_*` stop saving the new ones. Without the messages, some routes cannot find them |
| **Call history**: numbers, times and lengths | Until the instance is deleted | `VOIP_HISTORY_RETENTION_DAYS` |
| Recordings, some 2 MB a minute | Until the instance is deleted | `VOIP_RECORDING_RETENTION_DAYS` |
| Files in S3 | Until the instance is deleted | A rule of expiry in your bucket |
| **Large events in S3**, with SQS | **Always** | The same, for the folder `evolution-api/messages/` |
| Images of earlier versions | Until you delete them | `docker image prune` |

Two things that are easy to miss:

- **Deleting a message does not delete its file from S3.** The photo or the audio stays in the bucket until the instance is
  deleted. In the database, with `DATABASE_DELETE_MESSAGE=true`, which is the default, a message that you delete through the
  API is only marked as deleted: its content stays too. One that is deleted for everyone on WhatsApp is also only marked, whatever
  this variable says.
- **With SQS and S3, an event that does not fit in the queue is saved in the bucket**, and the queue gets its address. That
  file has the whole event, with the message and, by default, the key of the instance. Nothing deletes it, not even deleting
  the instance.

**Deleting an instance does not wait for S3.** If its files cannot be deleted, the API answers all the same and only the log says
which folder is left: look at it after deleting one.

If you have to delete the data of a person, look in the database, in Redis (which keeps the data of the groups), in S3, in the
recordings, in the **logs**, which have phone numbers, in your copies, and in the programs that got the events.
