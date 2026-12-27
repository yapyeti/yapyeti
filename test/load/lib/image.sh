# What the production image must do from nothing, with each database. Sourced by gate.sh.
MYSQL=mysql:8.4.7@sha256:0426ec38c7a10aa45ba383887df7878f74ee70e2fd589c7b69207f3577901903
POSTGRES_URI='postgresql://evo:evo@pg:5432/evolution?schema=evolution_api'
CLEAN_URI='postgresql://evo:evo@pg:5432/clean?schema=evolution_api'

# start_image <image> <provider> <uri> [empty]: a server with nothing stored answers with an
# empty list, in less than two minutes. With `empty`, the image loses the .env it may bring.
start_image() {
  local image=$1 provider=$2 uri=$3 env_file=${4:-own} seconds=$SECONDS answer=''
  docker rm -f "$NAME-api" >/dev/null 2>&1 || true
  docker create "${OURS[@]}" --name "$NAME-api" --network "$NAME" "${DNS[@]}" -e AUTHENTICATION_API_KEY -e DATABASE_PROVIDER="$provider" \
    -e DATABASE_CONNECTION_URI="$uri" -e CACHE_REDIS_URI=redis://redis:6379/6 -e TELEMETRY_ENABLED=false \
    -e TYPEBOT_ENABLED=true "$image" >/dev/null
  if [ "$env_file" = empty ]; then
    : >"$REPORT_DIR/empty.env"
    docker cp -q "$REPORT_DIR/empty.env" "$NAME-api:/evolution/.env"
    rm "$REPORT_DIR/empty.env"
  fi
  docker start "$NAME-api" >/dev/null
  while [ $((SECONDS - seconds)) -lt 120 ]; do
    answer=$(request GET instance/fetchInstances 2>/dev/null || true)
    [ "$answer" = '[]' ] && echo "started in $((SECONDS - seconds)) s" && return 0
    is_running || break
    sleep 2
  done
  docker logs --tail 40 "$NAME-api" 2>&1
  return 1
}

is_running() { [ "$(docker inspect -f '{{.State.Running}}' "$NAME-api")" = true ]; }

# From inside the container, so the port is never published. It fails when the answer is not a 2xx.
request() {
  docker exec -e METHOD="$1" -e ROUTE="$2" -e BODY="${3:-}" "$NAME-api" node -e '
    const { METHOD: method, ROUTE, BODY, AUTHENTICATION_API_KEY: apikey } = process.env;
    const headers = { apikey, "content-type": "application/json" };
    fetch(`http://127.0.0.1:8080/${ROUTE}`, { method, headers, body: BODY || undefined }).then(async (answer) => {
      process.stdout.write(await answer.text());
      process.exitCode = answer.ok ? 0 : 1;
    });'
}
create_typebot() {
  request POST instance/create '{"instanceName":"zero","integration":"WHATSAPP-BAILEYS"}' >/dev/null &&
    request POST typebot/create/zero '{"enabled":true,"url":"http://203.0.113.10","typebot":"x","triggerType":"all"}'
}

# check <name> <command…>: a failure turns the step red, unless known-failures.json says who owns it and it fails with
# the message written there. If it breaks for another reason, or there is no message, it is a new failure.
FAILED_CHECKS=0
check() {
  local name=$1 known owner message log
  shift
  known=$(sed -n '/"image": {/,/^  }/s/^ *"'"$name"'": { "id": "\(.*\)", "message": "\(.*\)" },\{0,1\}$/\1|\2/p' test/load/known-failures.json)
  owner=${known%%|*} message=${known#*|}
  if log=$("$@" 2>&1); then
    echo "ok       $name${owner:+: it no longer fails, take $owner out of known-failures.json} ($(tail -n 1 <<<"$log" | cut -c1-80))"
    return
  fi
  tail -n 40 <<<"$log"
  if [ -n "$owner" ] && [ -n "${message// /}" ] && grep -qF -- "$message" <<<"$log"; then
    echo "known    $name ($owner)"
  else
    echo "RED      $name"
    FAILED_CHECKS=$((FAILED_CHECKS + 1))
  fi
}

# check_server <provider> <image> <uri>: it starts, and then it can also create what a bot needs.
check_server() {
  check "$1, from an empty database" start_image "$2" "$1" "$3"
  if is_running; then
    check "$1, create a Typebot" create_typebot
  else
    echo "skipped  $1, create a Typebot: the server did not start"
  fi
}

check_image() {
  AUTHENTICATION_API_KEY=$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')
  export AUTHENTICATION_API_KEY
  with_databases
  docker image inspect -f 'image: {{.Size}} bytes, user "{{.Config.User}}"' "$BUILT_IMAGE"
  check_server postgresql "$BUILT_IMAGE" "$POSTGRES_URI"
  docker exec "$NAME-pg" psql -U evo -d evolution -Atc 'SELECT count(*) || $$ migrations applied$$ FROM evolution_api._prisma_migrations WHERE finished_at IS NOT NULL'

  docker exec "$NAME-pg" createdb -U evo clean
  check 'without the .env of the image' start_image "$BUILT_IMAGE" postgresql "$CLEAN_URI" empty

  docker run -dq "${OURS[@]}" --name "$NAME-mysql" --network "$NAME" --network-alias mysql --tmpfs /var/lib/mysql \
    -e MYSQL_ROOT_PASSWORD=evo -e MYSQL_DATABASE=evolution "$MYSQL" >/dev/null
  # The client of one database goes inside the bundle, so MySQL has its own image.
  docker build --progress plain --build-arg DATABASE_PROVIDER=mysql -t "$BUILT_IMAGE-mysql" .
  wait_for MySQL docker exec "$NAME-mysql" mysqladmin ping -h 127.0.0.1 -uroot -pevo --silent
  check_server mysql "$BUILT_IMAGE-mysql" mysql://root:evo@mysql:3306/evolution
  # `npm test` runs with PostgreSQL, and skips the tests that need this one.
  check 'mysql, its tests' in_gate --network "$NAME" "${DNS[@]}" -e DATABASE_PROVIDER=mysql \
    -e DATABASE_CONNECTION_URI=mysql://root:evo@mysql:3306/evolution "$GATE_IMAGE" \
    bash -c 'npm run db:generate >/dev/null && npx vitest run test/unit/mysql-database.test.ts'

  # This one shares the image of postgresql, so what is checked is that the source still compiles.
  check 'psql_bouncer, compile' in_gate --network none -e DATABASE_PROVIDER=psql_bouncer -e NODE_OPTIONS=--max-old-space-size=3584 \
    "$GATE_IMAGE" bash -c 'npm run db:generate >/dev/null && npx tsc --noEmit && echo compiles'
  return "$((FAILED_CHECKS > 0))"
}
