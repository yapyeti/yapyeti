#!/usr/bin/env bash
# Follows the guides with the real Docker, from the installation on, and writes how each command went.
#
# The guides use fixed names, networks and ports. So that they are run as they are written and touch nothing of this
# machine, they are run in a computer of their own: one container with its own Docker inside. It opens no port here, and
# with it goes everything that the guides left. WhatsApp is the simulated one of test/support.
#
# The Docker inside runs without root and without --privileged: what it builds and downloads could otherwise get out. It
# needs Linux with user namespaces, and /dev/net/tun. It reaches the internet, and no private network nor the addresses
# of this machine: see CLOSED for the rest.
#
#   test/guides/with-docker.sh                    all of it, and it cleans at the end
#   test/guides/with-docker.sh start              makes the computer and leaves it on, to go step by step
#   test/guides/with-docker.sh follow [guide …]   takes the files of this folder to it, and follows these guides, or all
#   test/guides/with-docker.sh clean              deletes the computer and what is inside
#
#   NAME      of the container, its network and its volume (default: yapyeti-guides)
#   CPUS      processors that it can use, as Docker writes them (default: all)
#   MEMORY    that it can use, with everything inside (default: 8g)
#   MINUTES   after which it is cleaned, wherever it is (default: 60)
#   CLOSED    other addresses that it does not reach, such as the public one of this machine when a router has it
#   REPORT    file for the result (default: test/guides/report.txt)
set -euo pipefail
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

NAME=${NAME:-yapyeti-guides}
MEMORY=${MEMORY:-8g}
MINUTES=${MINUTES:-60}
SOURCE=$(cd "$(dirname "$0")/../.." && pwd)
REPORT=${REPORT:-$SOURCE/test/guides/report.txt}
IMAGE=docker:29.10.2-dind-rootless@sha256:e56c5ebc87cf108b571f65b11955793eeeda593c7ef40565e368a222c28f9ad9
# Everything that a run creates has this label with the mark of that run, and only that is ever deleted.
LABEL=yapyeti.guides
RUN=

# What the README asks for, and Node.js and Python for the programs of the guides. The user 1000 of the image is often a
# person of this machine: with another number, it is nobody.
PREPARE='
  apk add -q --no-cache su-exec bash coreutils curl git nodejs openssl python3
  sed -i "s/^rootless:x:1000:1000:/rootless:x:64000:64000:/" /etc/passwd
  sed -i "s/^rootless:x:1000:/rootless:x:64000:/" /etc/group
  mkdir /source /remote /guides
  chown 64000:64000 /source /remote /guides
'
# What the computer does when it is turned on. Its network is closed before anything else.
# shellcheck disable=SC2016
COMPUTER='
  iptables -A OUTPUT -o lo -j ACCEPT
  for network in $CLOSED 10.0.0.0/8 100.64.0.0/10 169.254.0.0/16 172.16.0.0/12 192.168.0.0/16; do
    iptables -A OUTPUT -d "$network" -j REJECT
  done
  chown -R 64000:64000 /home/rootless
  exec su-exec rootless:rootless env HOME=/home/rootless USER=rootless dockerd-entrypoint.sh \
    dockerd --host=unix:///run/user/64000/docker.sock --feature=containerd-snapshotter=false
'

# What a run has: ours <container|volume|image|network> <mark>
ours() {
  local all=
  [ "$1" != container ] || all=--all
  docker "$1" ls --quiet $all --filter "label=$LABEL=$2"
}

# Deletes what a run created. It tries everything, also when something fails, and then looks at what is left. The network
# goes last: it says which run has this name, and whether the image was brought by it.
clean() {
  local run=$1 pulled kind left=
  [ -n "$run" ] || return 0
  pulled=$(docker network ls -q --filter "label=$LABEL=$run" --filter "label=$LABEL.pulled=yes" || true)
  { ours container "$run" | xargs -r docker rm -f -v; } > /dev/null || true
  { ours volume "$run" | xargs -r docker volume rm; } > /dev/null || true
  { ours image "$run" | xargs -r docker image rm -f; } > /dev/null || true
  if [ -n "$pulled" ] && docker image inspect "$IMAGE" > /dev/null 2>&1; then
    docker image rm "$IMAGE" > /dev/null || echo "the image $IMAGE stays: something else uses it"
  fi
  for kind in container volume image; do left+=$(ours "$kind" "$run" || echo unknown); done
  if [ -n "$left" ]; then
    echo "NOT clean: something of $NAME is left. Look for the label $LABEL=$run" >&2
    return 1
  fi
  { ours network "$run" | xargs -r docker network rm; } > /dev/null || return 1
  echo "clean: nothing is left of $NAME"
}

# Cleans when the time is over, although the terminal that began is no longer there. It ends when that run is gone.
watch_over() {
  trap '' HUP
  local run=$1 ends=$((SECONDS + MINUTES * 60)) there tries
  while [ "$SECONDS" -lt "$ends" ]; do
    sleep 5
    if there=$(ours network "$run") && [ -z "$there" ]; then return; fi
  done
  for tries in 1 2 3 4 5; do
    clean "$run" && return
    sleep "$((tries * 5))"
  done
}

# The run that has this name now.
run_here() { docker network inspect --format "{{ index .Labels \"$LABEL\" }}" "$NAME" 2> /dev/null || true; }

# The addresses of this machine: a container reaches them, although they are public.
closed() {
  echo "${CLOSED:-}"
  ip -o -4 address show scope global 2> /dev/null | awk '{ sub("/.*", "", $4); print $4 }' || true
}

# Runs something in the computer, as the person who uses it.
in_it() {
  docker exec -i -u rootless -w /home/rootless -e HOME=/home/rootless \
    -e DOCKER_HOST=unix:///run/user/64000/docker.sock "$NAME" "$@"
}

start() {
  local kind pulled=yes profile=unconfined tries=0
  for kind in container volume network; do
    if docker "$kind" inspect "$NAME" > /dev/null 2>&1; then
      echo "There is already a $kind called $NAME, and nothing was done. Choose another NAME, or delete it if it is" \
        "yours: test/guides/with-docker.sh clean" >&2
      exit 1
    fi
  done
  RUN=$(date +%s)-$$
  # From here on there is something to clean, whatever happens.
  trap 'clean "$RUN"' EXIT
  if docker image inspect "$IMAGE" > /dev/null 2>&1; then pulled=no; fi
  docker network create --label "$LABEL=$RUN" --label "$LABEL.pulled=$pulled" "$NAME" > /dev/null
  watch_over "$RUN" > /dev/null 2>&1 < /dev/null &
  [ "$pulled" = no ] || docker pull -q "$IMAGE"

  # The packages are installed in an ordinary container: root has none of what the computer needs.
  docker run --name "$NAME-prepare" --label "$LABEL=$RUN" --network "$NAME" --user root --entrypoint /bin/sh \
    "$IMAGE" -euc "$PREPARE"
  docker commit --change "LABEL $LABEL=$RUN" "$NAME-prepare" "$NAME:$RUN" > /dev/null
  docker rm -v "$NAME-prepare" > /dev/null

  docker volume create --label "$LABEL=$RUN" "$NAME" > /dev/null
  # The profile that Ubuntu has for this. Without it, or without AppArmor, nothing else is needed.
  [ ! -f /etc/apparmor.d/rootlesskit ] || profile=rootlesskit
  # NET_ADMIN is over its own network, to close it. The Docker inside starts later, without it.
  docker run -d --name "$NAME" --hostname computer --label "$LABEL=$RUN" --network "$NAME" \
    ${CPUS:+--cpuset-cpus "$CPUS"} --memory "$MEMORY" --memory-swap "$MEMORY" --pids-limit 8000 \
    --cap-add NET_ADMIN --device /dev/net/tun --sysctl net.ipv6.conf.all.disable_ipv6=1 \
    --security-opt seccomp=unconfined --security-opt "apparmor=$profile" --security-opt systempaths=unconfined \
    -e "CLOSED=$(closed | xargs)" -v "$NAME:/home/rootless/.local/share/docker" \
    --user root --entrypoint /bin/sh "$NAME:$RUN" -euc "$COMPUTER" > /dev/null
  until in_it docker info < /dev/null > /dev/null 2>&1; do
    tries=$((tries + 1))
    if [ "$tries" -gt 90 ]; then
      echo "The Docker inside did not start:" >&2
      docker logs --tail 40 "$NAME" >&2
      exit 1
    fi
    sleep 1
  done
  in_it docker info --format 'the computer is on, with Docker {{.ServerVersion}}: {{.SecurityOptions}}' < /dev/null
}

follow() {
  if [ -z "$(run_here)" ]; then
    echo "There is no run called $NAME: test/guides/with-docker.sh start" >&2
    exit 1
  fi
  in_it find /source -mindepth 1 -delete < /dev/null
  # Without what an installation of this folder would have of its own.
  tar -C "$SOURCE" --exclude=.git --exclude=node_modules --exclude=.env --exclude=./dist --exclude=./instances \
    --exclude=./recordings -cf - . | in_it tar -C /source -xf -
  local status=0
  in_it node /source/test/guides/with-docker.mjs "$@" < /dev/null 2>&1 | tee "$REPORT" || status=$?
  {
    echo
    in_it docker system df < /dev/null
    echo "memory, at most: $(in_it cat /sys/fs/cgroup/memory.peak < /dev/null 2> /dev/null || echo unknown) bytes, with the files that the system keeps in it"
  } | tee -a "$REPORT"
  return "$status"
}

case ${1:-all} in
  start)
    start
    # It stays on: from now on, its time or `clean` end it.
    trap - EXIT
    ;;
  follow) shift && follow "$@" ;;
  clean)
    RUN=$(run_here)
    if [ -z "$RUN" ]; then
      echo "There is no run called $NAME"
    else
      clean "$RUN"
    fi
    ;;
  all)
    start
    follow
    ;;
  *)
    echo "Unknown: $1" >&2
    exit 2
    ;;
esac
