# Docker

There are two ways to run YapYeti with Docker, with the same data and the same settings:

| | Published image | Your own build |
|---|---|---|
| You need | `docker-compose.yaml` and `.env` | The repository |
| Computer | x86-64 | x86-64 or ARM64 |
| Database | PostgreSQL | PostgreSQL or MySQL |
| Calls | With [one more file](#calls) | Included |
| Install | [Without building](../README.md#install-it-without-building) | [With Docker](../README.md#install-it-with-docker) |

The commands below are run in the folder of your installation.

- [Update](#update) and [go back](#go-back)
- [Move from a build of your own to the image](#move-from-a-build-of-your-own-to-the-image)
- [Calls](#calls)
- [Licences and source code](#licences-and-source-code)

The [copies](operations.md#make-a-copy), the [logs](operations.md#logs) and the rest of [Run it day by day](operations.md) work
the same with both.

## Update

1. Read the [CHANGELOG](../CHANGELOG.md), above all its upgrade notes.
2. [Make a copy](operations.md#make-a-copy).
3. Keep the file that you have, and download the new one:

   ```bash
   cp docker-compose.yaml docker-compose.previous.yaml &&
   curl -fsSL -o docker-compose.new.yaml https://github.com/yapyeti/yapyeti/releases/latest/download/docker-compose.yaml &&
   mv docker-compose.new.yaml docker-compose.yaml &&
   docker compose up -d --wait
   ```

With [calls](#calls), run this instead: the file of the calls names the version too.

```bash
cp docker-compose.yaml docker-compose.previous.yaml &&
cp docker-compose.calls.yaml docker-compose.calls.previous.yaml &&
curl -fsSL -o docker-compose.new.yaml https://github.com/yapyeti/yapyeti/releases/latest/download/docker-compose.yaml &&
curl -fsSL -o docker-compose.calls.new.yaml https://github.com/yapyeti/yapyeti/releases/latest/download/docker-compose.calls.yaml &&
mv docker-compose.new.yaml docker-compose.yaml &&
mv docker-compose.calls.new.yaml docker-compose.calls.yaml &&
docker compose up -d --wait
```

If you changed `docker-compose.yaml` by hand, make the same changes in the new one.

If you [moved from a build of your own](#move-from-a-build-of-your-own-to-the-image), your files come with the repository:
do not download them, run this instead.

```bash
git pull &&
docker compose up -d --wait
```

## Go back

If the CHANGELOG of the newer version does not say that it changes the database, the previous file is enough:

```bash
cp docker-compose.previous.yaml docker-compose.yaml &&
docker compose up -d --wait
```

With calls, put both files back:

```bash
cp docker-compose.previous.yaml docker-compose.yaml &&
cp docker-compose.calls.previous.yaml docker-compose.calls.yaml &&
docker compose up -d --wait
```

With the files of the repository, run `git checkout` with the tag of the version that you had, and then
`docker compose up -d --wait`.

If the newer version does change the database, put the previous files back without starting them, and then
[restore the copy](operations.md#restore-a-copy) that you made before updating. What came after the copy is lost.

## Move from a build of your own to the image

For an installation of 3.2.0 or later with `docker-compose.yaml` and PostgreSQL. **With MySQL, keep building**: the image has
the client of PostgreSQL, and it does not start with another database.

**If you use calls**, the image does not have them: follow [Calls](#calls) in the same step, or they stop working.

1. [Make a copy](operations.md#make-a-copy).
2. In the same folder as always, because the volumes with your data carry its name:

   ```bash
   git pull &&
   printf '\nCOMPOSE_FILE=docker-compose.image.yaml\n' >> .env &&
   docker compose up -d --wait
   ```

   With calls, run this instead:

   ```bash
   git pull &&
   printf '\nCOMPOSE_FILE=docker-compose.image.yaml:docker-compose.calls.yaml\n' >> .env &&
   docker compose up -d --wait
   ```

   If you have a `docker-compose.override.yaml`, add `:docker-compose.override.yaml` at the end of the `COMPOSE_FILE` line of
   `.env`: with that line, Docker no longer reads it by itself.

To go back to your own build, delete the `COMPOSE_FILE` line of `.env` and run `docker compose up -d --build --wait`. To return
to 3.2.0 too, run `git checkout v3.2.0` before it. 3.2.1 does not change the database, so there is nothing to restore.

## Calls

WhatsApp calls use a separate package that is not in the published image. `docker-compose.calls.yaml` builds a small layer on
your computer, on top of the published image, that installs it from npm under its own licence. It needs internet access to
`registry.npmjs.org` and to the package server of Alpine Linux, and compiles nothing.

In an installation with the published image:

```bash
curl -fsSL -o docker-compose.calls.yaml https://github.com/yapyeti/yapyeti/releases/latest/download/docker-compose.calls.yaml &&
printf '\nCOMPOSE_FILE=docker-compose.yaml:docker-compose.calls.yaml\n' >> .env &&
docker compose up -d --wait
```

Then turn calls on as [Voice calls](voice/README.md) says. Without this file, an instance with calls turned on says that the
packages are missing when you try to call.

The other guides of calls add a `docker-compose.override.yaml`. Add `:docker-compose.override.yaml` at the end of the
`COMPOSE_FILE` line of `.env`: with that line, Docker no longer reads it by itself.

## Licences and source code

The image carries programs and libraries of others, each under its own licence. The list and the texts are inside it:

```bash
docker compose exec -T api cat licenses/SOURCES.md
```

Each release has the source code that those licences ask for, in `yapyeti-<version>-sources.tar`.
