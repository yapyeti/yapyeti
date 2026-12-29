#!/bin/bash
# The whole gate of a branch, one step at a time: test/load/gate.sh <step> [profile or minutes]
# Steps, in order: prepare types lint build unit integration image secrets dependencies load soak
# Needs Bash, Git and Docker with Compose and buildx, and `flock` for the locks. `clean` removes everything a run created.
#
#   RUN_ID       name of the run, so the containers and images of two of them do not mix (default: local). Give each one its
#                own REPORT_DIR too. Only one load can run at a time: its network has fixed addresses
#   REPORT_DIR   where the logs and the report are written (default: test/load/report)
#   GATE_BASE    branch already audited: `secrets` checks the commits after it (default: origin/main)
#   GATE_ROOT    to check that branch itself, the commit or branch after which its history is checked (default: origin/main,
#                so the branch origin/main needs another one)
#   LOAD_SITE    machine that measures, one of the files of test/load/limits: `load` and `soak` need it
#   EXTRA_SCENARIOS  folder with scenarios kept out of the repository (default: none)
#   GATE_LOCK    file to lock when the machine is shared: each step waits an hour at most for it (default: none)
#   MEASURE_LOCK file that `load` and `soak` lock too, after GATE_LOCK and half an hour at most: who does not take GATE_LOCK
#                can look at it to leave the machine alone while something is measured (default: none)
set -euo pipefail
cd "$(dirname "$0")/../.."

STEP=${1:?step}
RUN_ID=${RUN_ID:-local}
export REPORT_DIR=${REPORT_DIR:-$PWD/test/load/report}
export GATE_IMAGE=evolution-gate:$RUN_ID
BUILT_IMAGE=evolution-api:$RUN_ID
export API_IMAGE=evolution-api-load:$RUN_ID
export LOAD_PROJECT=evolution-load-$RUN_ID
NAME=evolution-gate-$RUN_ID
POSTGRES=$(sed -n 's/.*image: \(postgres:.*\)/\1/p' test/load/compose.yaml)
REDIS=$(sed -n 's/.*image: \(redis:.*\)/\1/p' test/load/compose.yaml)
GITLEAKS=ghcr.io/gitleaks/gitleaks:v8.30.1@sha256:c00b6bd0aeb3071cbcb79009cb16a60dd9e0a7c60e2be9ab65d25e6bc8abbb7f
mkdir -p "$REPORT_DIR"

# The lock is free between one step and the next.
if [ -n "${GATE_LOCK:-}" ] && [ "$STEP" != clean ]; then
  code=0
  # What measures goes alone. The rest of the steps of a run can overlap.
  mode=--shared
  case $STEP in load | soak) mode=--exclusive ;; esac
  GATE_LOCK='' flock $mode --close --timeout 3600 --conflict-exit-code 75 "$GATE_LOCK" test/load/gate.sh "$@" || code=$?
  if [ "$code" = 75 ]; then
    echo 'Nothing was tested: something else was using the machine' | tee "$REPORT_DIR/$STEP.log"
    echo "$code" >"$REPORT_DIR/$STEP.exit"
  fi
  exit "$code"
fi

case $STEP in
  load | soak)
    if [ -n "${MEASURE_LOCK:-}" ]; then
      file=$MEASURE_LOCK
      MEASURE_LOCK='' exec flock --exclusive --close --timeout 1800 --conflict-exit-code 75 "$file" test/load/gate.sh "$@"
    fi
    ;;
esac

# Everything a run creates says whose it is, so `clean` finds it even if the step was stopped.
OURS=(--label "evolution-gate=$RUN_ID")
in_gate() { docker run --rm --init "${OURS[@]}" --name "$NAME-$STEP" "$@"; }

# wait_for <what> <command…>: two minutes at most.
wait_for() {
  local what=$1 seconds=$SECONDS
  shift
  until "$@" >/dev/null 2>&1; do
    [ $((SECONDS - seconds)) -lt 120 ] || { echo "$what did not start" && return 1; }
    sleep 1
  done
}

# Without internet, a name from outside takes five seconds to fail, and meanwhile Node.js cannot look up the database.
# Two seconds, asking every half: a machine that stops for a moment must not look like a database that is not there.
DNS=(--dns-opt timeout:2 --dns-opt attempts:4)

# A Postgres and a Redis of its own, on a network without internet: no test can reach WhatsApp.
with_databases() {
  docker network create --internal "${OURS[@]}" "$NAME" >/dev/null
  docker run -d "${OURS[@]}" --name "$NAME-pg" --network "$NAME" --network-alias pg --tmpfs /var/lib/postgresql/data \
    -e POSTGRES_USER=evo -e POSTGRES_PASSWORD=evo -e POSTGRES_DB=evolution "$POSTGRES" >/dev/null
  docker run -d "${OURS[@]}" --name "$NAME-redis" --network "$NAME" --network-alias redis "$REDIS" >/dev/null
  wait_for Postgres docker exec "$NAME-pg" pg_isready -q -h 127.0.0.1 -U evo -d evolution
}
without_databases() {
  docker rm -fv "$NAME-pg" "$NAME-redis" "$NAME-mysql" "$NAME-api" >/dev/null 2>&1 || true
  docker network rm "$NAME" >/dev/null 2>&1 || true
}

. test/load/lib/image.sh

# A part of the suite with its own databases, so the parts can run at the same time.
SHARDS=4
integration_shard() (
  NAME=$NAME-shard$1
  trap without_databases EXIT
  with_databases
  in_gate --network "$NAME" "${DNS[@]}" -e CACHE_REDIS_URI=redis://redis:6379 "$GATE_IMAGE-built" \
    npm run test:integration -- --shard="$1/$SHARDS"
)

secrets() {
  local base common finding owner ignored="$REPORT_DIR/known-secrets.txt"
  base=$(git merge-base "${GATE_BASE:-origin/main}" HEAD)
  if [ "$base" = "$(git rev-parse HEAD)" ]; then base=$(git merge-base "${GATE_ROOT:-origin/main}" HEAD); fi
  if [ "$base" = "$(git rev-parse HEAD)" ]; then
    echo 'Nothing was checked: there are no commits after the base. GATE_ROOT says from where to check the base itself' && return 1
  fi
  # In a worktree, the history is in another folder.
  common=$(git rev-parse --path-format=absolute --git-common-dir)
  # Every commit counts: a secret that a later one removes is still in the history.
  echo "commits checked: $(git rev-list --count "$base..HEAD")"
  : >"$ignored"
  while read -r finding owner; do
    git merge-base --is-ancestor "${finding%%:*}" HEAD 2>/dev/null || continue
    if git merge-base --is-ancestor "${finding%%:*}" "$base"; then continue; fi
    echo "$finding" >>"$ignored"
    echo "known    $finding ($owner)"
  done < <(sed -n '/"secrets": {/,/^  }/s/^ *"\([0-9a-f]*:[^"]*\)": "\(.*\)",\{0,1\}$/\1 \2/p' test/load/known-failures.json)
  # Git cannot show what a merge of three branches or more brought by itself.
  if [ -n "$(git rev-list --min-parents=3 "$base..HEAD")" ]; then
    echo 'A merge of more than two branches cannot be checked: merge them one by one' && return 1
  fi
  # Without --remerge-diff, git says nothing of a merge, and a key that only came in there would pass. It repeats the
  # merge to compare, and writes it: in the container, because the history is read only.
  # A comment of the branch, gitleaks:allow, does not decide either: only known-failures.json does.
  in_gate -v "$PWD:$PWD:ro" -v "$common:$common:ro" -v "$ignored:$ignored:ro" \
    -e GIT_OBJECT_DIRECTORY=/tmp -e GIT_ALTERNATE_OBJECT_DIRECTORIES="$common/objects" -e GIT_CONFIG_COUNT=1 -e GIT_CONFIG_KEY_0=safe.directory -e GIT_CONFIG_VALUE_0='*' \
    "$GITLEAKS" git --redact --no-banner --no-color --verbose --ignore-gitleaks-allow \
    --log-opts="--remerge-diff $base..HEAD" --gitleaks-ignore-path "$ignored" "$PWD" \
    2>&1 | tee "$REPORT_DIR/gitleaks.txt"
  # When it cannot read the history, gitleaks says that there are no leaks.
  if ! grep -qE ' [1-9][0-9]* commits scanned' "$REPORT_DIR/gitleaks.txt"; then
    echo 'Nothing was checked: Docker does not see the history of this repository' && return 1
  fi
  rm "$REPORT_DIR/gitleaks.txt"
}

load() {
  LOAD_API_KEY=$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')
  export LOAD_API_KEY
  local compose=(docker compose -f test/load/compose.yaml) code=0
  if [ -n "${EXTRA_SCENARIOS:-}" ] && ! ls "$EXTRA_SCENARIOS"/*.mjs >/dev/null 2>&1; then
    echo "There are no scenarios in $EXTRA_SCENARIOS" && return 1
  fi
  # They can add what they need to the bench.
  if [ -f "${EXTRA_SCENARIOS:-}/compose.yaml" ]; then compose+=(-f "$EXTRA_SCENARIOS/compose.yaml"); fi
  # What an interrupted run left behind.
  "${compose[@]}" --profile run down -v --remove-orphans >/dev/null 2>&1 || true
  # With a limit: a server that dies again and again would be waited for without end.
  "${compose[@]}" up -d --wait --wait-timeout 300 api sink || code=$?
  if [ $code = 0 ]; then "${compose[@]}" --profile run run --rm runner "$@" ${LOAD_ARGS:-} || code=$?; fi
  "${compose[@]}" logs --no-color --tail 500 api >"$REPORT_DIR/$STEP-api.log" 2>&1 || true
  "${compose[@]}" --profile run down -v --remove-orphans >/dev/null 2>&1
  return $code
}

run_step() {
  case $STEP in
    prepare) docker build --progress plain -f test/load/gate.Dockerfile -t "$GATE_IMAGE" . ;;
    types) in_gate --network none -e NODE_OPTIONS=--max-old-space-size=3584 "$GATE_IMAGE" npx tsc --noEmit ;;
    lint) in_gate --network none "$GATE_IMAGE" npm run lint:check ;;
    # Some tests look up the name of their made-up address. With one here they need no internet, and nothing gets out.
    # Their databases live in /tmp and wait for the disk at every write: over a thousand times in one test. In memory, a
    # busy disk of the shared machine does not decide whether they pass. `exec`, because some tests run what they write there.
    unit) in_gate --network none --add-host example.com:93.184.215.14 --tmpfs /tmp:exec "$GATE_IMAGE" node test/load/tests.mjs ;;
    build)
      docker rm -f "$NAME-build" >/dev/null 2>&1 || true
      docker run --name "$NAME-build" "${OURS[@]}" --init --network none -e NODE_OPTIONS=--max-old-space-size=4096 "$GATE_IMAGE" npm run build
      # The integration tests run this same bundle.
      docker commit "$NAME-build" "$GATE_IMAGE-built" >/dev/null
      docker rm "$NAME-build" >/dev/null
      ;;
    integration)
      local shard pids=() code=0
      for shard in $(seq "$SHARDS"); do
        integration_shard "$shard" >"$REPORT_DIR/integration-$shard.log" 2>&1 &
        pids+=($!)
      done
      for shard in $(seq "$SHARDS"); do
        wait "${pids[shard - 1]}" || code=1
        cat "$REPORT_DIR/integration-$shard.log"
        rm "$REPORT_DIR/integration-$shard.log"
      done
      return $code
      ;;
    image) (
      # In a shell of its own: the bash of macOS forgets the trap of a function that writes to a pipe.
      trap without_databases EXIT
      docker build --progress plain -t "$BUILT_IMAGE" .
      check_image
    ) ;;
    secrets) secrets ;;
    dependencies) in_gate "$GATE_IMAGE" node test/load/dependencies.mjs ;;
    load)
      docker build --quiet --build-arg API_IMAGE="$BUILT_IMAGE" -f test/load/api.Dockerfile -t "$API_IMAGE" .
      load --profile "${1:-short}"
      ;;
    # On the image that `load` made.
    soak) load --soak "${1:-60}" ;;
    clean)
      # What a stopped step left running.
      docker ps -aq --filter "label=evolution-gate=$RUN_ID" | xargs -r docker rm -fv >/dev/null || true
      docker network ls -q --filter "label=evolution-gate=$RUN_ID" | xargs -r docker network rm >/dev/null || true
      GATE_IMAGE=x API_IMAGE=x LOAD_API_KEY=x LOAD_SITE=x docker compose -f test/load/compose.yaml --profile run down -v --remove-orphans 2>/dev/null || true
      docker image rm -f "$API_IMAGE" "$BUILT_IMAGE" "$BUILT_IMAGE-mysql" "$GATE_IMAGE-built" "$GATE_IMAGE" 2>/dev/null || true
      ;;
    *) echo "Unknown step: $STEP" && exit 64 ;;
  esac
}

shift
# A new run: what an older one left must not count for this branch.
if [ "$STEP" = prepare ]; then rm -f "$REPORT_DIR"/*.exit "$REPORT_DIR"/{load,soak}.{log,md,json}; fi
rm -f "$REPORT_DIR/$STEP".{exit,md,json}
# For the report: a step without this file did not run, or was stopped.
trap 'echo "$?" >"$REPORT_DIR/$STEP.exit"' EXIT
trap 'exit 143' TERM
trap 'exit 130' INT
run_step "$@" 2>&1 | tee "$REPORT_DIR/$STEP.log"
