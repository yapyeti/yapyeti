#!/usr/bin/env bash
# Tries the adapter of Twenty with a real and empty Twenty, and writes how each step went.
#
# Twenty, its worker, PostgreSQL and Redis are the official images, each one with its digest. They run without any
# capability of root, in a network of their own that reaches neither the internet nor this machine, and they publish no
# port. Nothing of the connector is downloaded: it runs with the Node.js that the image of Twenty has.
#
# The images that were not here when it began are deleted at the end, unless a container uses them.
#
# It needs Linux with Docker 28 or later, 4 processors, 6 GB of memory and 4 GB of disk.
#
#   test/crm/twenty-with-docker.sh          all of it, and it deletes everything at the end
#   test/crm/twenty-with-docker.sh clean    deletes what a run with this NAME left, if this machine was turned off
#
#   NAME      of the containers, the network and the volumes (default: yapyeti-crm-twenty)
#   CPUS      which processors it can use, 4 at most, as Docker writes them (default: 0-3)
#   MINUTES   after which it is deleted, wherever it is (default: 30). A download that hangs has to be stopped by hand
#   REPORT    file for the result (default: test/crm/report.txt)
set -euo pipefail
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

NAME=${NAME:-yapyeti-crm-twenty}
CPUS=${CPUS:-0-3}
MINUTES=${MINUTES:-30}
# How often it is looked at whether the run has ended, in seconds. The test looks more often.
LOOK_EVERY=${LOOK_EVERY:-5}
# They go inside orders and sums: with a space or a zero in front they would say another thing.
if ! [[ $NAME =~ ^[a-zA-Z0-9][a-zA-Z0-9_.-]*$ && $MINUTES =~ ^(0|[1-9][0-9]{0,3})$ ]]; then
  echo "NAME has to be a name of Docker, and MINUTES a number such as 30" >&2
  exit 2
fi
SOURCE=$(cd "$(dirname "$0")/../.." && pwd)
REPORT=${REPORT:-$SOURCE/test/crm/report.txt}
# Twenty 2.75.0, and the versions of the others that its own docker-compose.yml asks for. Read in Docker Hub on
# 26 December 2026. Each digest has the images of amd64 and of arm64.
TWENTY=twentycrm/twenty:v2.75.0@sha256:9f3ee89cc9c002ac83a2d71e08dd7b2574b26ca5fed6fe197a02e665c4180653
POSTGRES=postgres:16@sha256:8c56a5f8982cf54400049fdfa1887ac6c3894f9a3c2e1c96646a69a7b9751084
REDIS=redis:8@sha256:1a83f8503a70bf0197c8a1dbf96a12ade5954714e9170955cc6e9159431b7a71
# Everything that a run creates has this label with the mark of that run, and only that is ever deleted.
LABEL=yapyeti.crm-twenty
RUN=
PULLED=
WATCHER=

# What a run has: ours <container|volume|network> <mark>
ours() {
  local all=
  [ "$1" != container ] || all=--all
  docker "$1" ls --quiet $all --filter "label=$LABEL=$2"
}

# Deletes what a run created. It tries everything, also when something fails, and then looks at what is left. The network
# goes last: it says which run has this name, and which images were brought by it, for a later `clean`.
clean() {
  local run=$1 pulled=$PULLED network kind image left=
  [ -n "$run" ] || return 0
  network=$(ours network "$run" || true)
  if [ -z "$pulled" ] && [ -n "$network" ]; then
    pulled=$(docker network inspect --format "{{ index .Labels \"$LABEL.pulled\" }}" "$network" || true)
  fi
  { ours container "$run" | xargs -r docker rm -f -v; } > /dev/null || true
  { ours volume "$run" | xargs -r docker volume rm; } > /dev/null || true
  for image in $pulled; do
    docker image inspect "$image" > /dev/null 2>&1 || continue
    docker image rm "$image" > /dev/null || echo "the image $image stays: something else uses it"
  done
  for kind in container volume; do left+=$(ours "$kind" "$run" || echo unknown); done
  if [ -n "$left" ]; then
    echo "NOT clean: something of $NAME is left. Look for the label $LABEL=$run" >&2
    return 1
  fi
  { ours network "$run" | xargs -r docker network rm; } > /dev/null || return 1
  echo "clean: nothing is left of $NAME"
}

# Whoever began cleans at the end, and only if it could not is the one that watches still needed.
finish() {
  clean "$RUN" || return
  [ -z "$WATCHER" ] || kill "$WATCHER" 2> /dev/null || true
}

# Cleans when the time is over, although the terminal that began is no longer there. It ends when that run is gone.
watch_over() {
  trap '' HUP
  local run=$1 ends=$((SECONDS + MINUTES * 60)) there tries
  while [ "$SECONDS" -lt "$ends" ]; do
    sleep "$LOOK_EVERY"
    if there=$(ours network "$run") && [ -z "$there" ]; then return; fi
  done
  for tries in 1 2 3 4 5; do
    clean "$run" && return
    sleep "$((tries * 5))"
  done
}

# Runs a container of this run: container <run|create> <what it is> <memory> [option …] <image> [argument …]
container() {
  local how=$1 what=$2 memory=$3
  shift 3
  docker "$how" --pull never --name "$NAME-$what" --label "$LABEL=$RUN" --network "$NAME" --network-alias "$what" \
    --cpuset-cpus "$CPUS" --memory "$memory" --memory-swap "$memory" --pids-limit 512 \
    --cap-drop ALL --security-opt no-new-privileges \
    --log-driver json-file --log-opt max-size=10m --log-opt max-file=2 "$@" > /dev/null
}

# until_ready <what it is> <command …>: waits until the command goes well inside it. The time of the run ends it.
until_ready() {
  local what=$1
  shift
  until docker exec "$NAME-$what" "$@" > /dev/null 2>&1; do
    if [ "$(docker container inspect --format '{{ .State.Running }}' "$NAME-$what" 2> /dev/null)" != true ]; then
      echo "$what stopped before it was ready:" >&2
      docker logs --tail 40 "$NAME-$what" >&2 || true
      exit 1
    fi
    sleep 2
  done
  echo "$what is ready after $SECONDS seconds"
}

start() {
  local what image
  if ! tr , '\n' <<< "$CPUS" | awk -F- '!/^[0-9]+(-[0-9]+)?$/ { exit 1 } { n += $NF - $1 + 1 }
    END { exit !(n >= 1 && n <= 4) }'; then
    echo "CPUS has to be 4 processors at most, such as 0-3 or 2,3" >&2
    exit 2
  fi
  for what in "network $NAME" "volume $NAME" "volume $NAME-files"; do
    # shellcheck disable=SC2086
    if docker ${what% *} inspect "${what#* }" > /dev/null 2>&1; then
      echo "There is already a $what, and nothing was done. Choose another NAME, or delete it if it is yours:" \
        "test/crm/twenty-with-docker.sh clean" >&2
      exit 1
    fi
  done
  for image in "$TWENTY" "$POSTGRES" "$REDIS"; do
    docker image inspect "$image" > /dev/null 2>&1 || PULLED+="$image "
  done
  RUN=$(date +%s)-$$
  # From here on there is something to clean, whatever happens.
  trap finish EXIT
  docker network create --internal --opt com.docker.network.bridge.gateway_mode_ipv4=isolated \
    --label "$LABEL=$RUN" --label "$LABEL.pulled=$PULLED" "$NAME" > /dev/null
  watch_over "$RUN" > /dev/null 2>&1 < /dev/null &
  WATCHER=$!
  for image in $PULLED; do docker pull --quiet "$image"; done
  echo "the images are here after $SECONDS seconds"

  # They are only of this run, and go away with it. Docker takes them from here, and not from what is typed.
  POSTGRES_PASSWORD=$(openssl rand -hex 24)
  ENCRYPTION_KEY=$(openssl rand -hex 32)
  PG_DATABASE_URL=postgres://postgres:$POSTGRES_PASSWORD@db:5432/default
  export POSTGRES_PASSWORD ENCRYPTION_KEY PG_DATABASE_URL

  docker volume create --label "$LABEL=$RUN" "$NAME" > /dev/null
  docker volume create --label "$LABEL=$RUN" "$NAME-files" > /dev/null
  container run db 1g --detach --user postgres --env POSTGRES_PASSWORD --env POSTGRES_DB=default \
    --volume "$NAME:/var/lib/postgresql/data" "$POSTGRES"
  container run redis 256m --detach --user redis "$REDIS" --maxmemory-policy noeviction
  until_ready db pg_isready --username postgres --host localhost --dbname default
  until_ready redis redis-cli ping

  # As its docker-compose.yml, and without telling anybody that it was installed.
  local settings=(--env PG_DATABASE_URL --env ENCRYPTION_KEY --env REDIS_URL=redis://redis:6379
    --env SERVER_URL=http://twenty:3000 --env STORAGE_TYPE=local --env TELEMETRY_ENABLED=false
    --volume "$NAME-files:/app/packages/twenty-server/.local-storage")
  container run twenty 2560m --detach "${settings[@]}" --env NODE_PORT=3000 "$TWENTY"
  until_ready twenty curl --fail --silent --max-time 5 http://localhost:3000/healthz
  # It writes the timeline of each person.
  container run worker 1536m --detach "${settings[@]}" --env DISABLE_DB_MIGRATIONS=true \
    --env DISABLE_CRON_JOBS_REGISTRATION=true "$TWENTY" yarn worker:prod
}

rehearse() {
  local status=0 image
  container create rehearsal 256m --env TWENTY_URL=http://twenty:3000 --entrypoint node "$TWENTY" \
    /tmp/test/crm/twenty-rehearsal.mjs
  tar -C "$SOURCE" -cf - tools/crm-connector/src test/crm/twenty-rehearsal.mjs |
    docker cp --quiet - "$NAME-rehearsal:/tmp"
  docker start --attach "$NAME-rehearsal" || status=$?
  echo
  echo "it took $SECONDS seconds, with the downloads"
  echo "database: $(docker exec "$NAME-db" du -sh /var/lib/postgresql/data 2> /dev/null | cut -f 1 || echo unknown)"
  for image in "$TWENTY" "$POSTGRES" "$REDIS"; do
    echo "image ${image%@*}: $(docker image inspect --format '{{ .Size }}' "$image" || echo unknown) bytes"
  done
  return "$status"
}

case ${1:-all} in
  clean)
    # Whichever is left of them says which run it was.
    for what in "network $NAME" "volume $NAME" "volume $NAME-files"; do
      # shellcheck disable=SC2086
      [ -n "$RUN" ] || RUN=$(docker ${what% *} inspect --format "{{ index .Labels \"$LABEL\" }}" "${what#* }" 2> /dev/null || true)
    done
    if [ -z "$RUN" ]; then
      echo "There is no run called $NAME"
    else
      clean "$RUN"
    fi
    ;;
  all)
    start
    rehearse 2>&1 | tee "$REPORT"
    ;;
  *)
    echo "Unknown: $1" >&2
    exit 2
    ;;
esac
