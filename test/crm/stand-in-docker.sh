#!/usr/bin/env bash
# A Docker of lies for the test of twenty-with-docker.sh: it starts nothing, and remembers in files what there would be.
#
#   STATE       folder with a file for each thing that there is, with its labels, and `calls` with what was asked
#   REHEARSAL   what the container of the rehearsal does
#   STOPPED     what stops before it is ready, such as `twenty`
#   PULL_SECONDS  how long each image takes to be downloaded
set -euo pipefail
printf '%q ' "$@" >> "$STATE/calls"
echo >> "$STATE/calls"

file() { echo "$STATE/$1/${2//\//_}"; }

# The value of an option: value_of <option> <argument …>
value_of() {
  local option=$1
  shift
  while [ $# -gt 0 ]; do
    if [ "$1" = "$option" ]; then echo "$2"; fi
    shift
  done
}

create() {
  local kind=$1 name=$2
  shift 2
  [ ! -e "$(file "$kind" "$name")" ] || { echo "$kind $name already exists" >&2; exit 1; }
  value_of --label "$@" > "$(file "$kind" "$name")"
}

remove() {
  local kind=$1 name
  shift
  for name in "$@"; do
    [[ $name != -* ]] || continue
    rm "$(file "$kind" "$name")"
  done
}

inspect() {
  local kind=$1 name=${!#} format label
  shift
  [ -e "$(file "$kind" "$name")" ] || exit 1
  format=$(value_of --format "$@")
  case $format in
    *Labels*)
      label=${format#*\"} && label=${label%%\"*}
      sed -n "s/^$label=//p" "$(file "$kind" "$name")"
      ;;
    *Running*) [ "$name" = "${STOPPED:-}" ] && echo false || echo true ;;
  esac
}

case "$1 ${2:-}" in
  'container ls' | 'volume ls' | 'network ls')
    filter=$(value_of --filter "$@")
    grep -lxF -- "${filter#label=}" "$STATE/$1"/* 2> /dev/null | sed 's|.*/||' || true
    ;;
  *' inspect') inspect "$1" "${@:3}" ;;
  'network create' | 'volume create') create "$1" "${!#}" "$@" ;;
  'network rm' | 'volume rm' | 'image rm') remove "$1" "${@:3}" ;;
  'rm '*) remove container "${@:2}" ;;
  'pull '*) sleep "${PULL_SECONDS:-0}" && touch "$(file image "${!#}")" ;;
  'run '* | 'create '*)
    [ -e "$(file network "$(value_of --network "$@")")" ] || { echo "there is no such network" >&2; exit 125; }
    create container "$(value_of --name "$@")" "$@"
    ;;
  'exec '*) [ "$2" != "${STOPPED:-}" ] ;;
  'cp '*) tar -tf - >> "$STATE/copied" ;;
  'start '*) bash -c "${REHEARSAL:-true}" ;;
  'logs '*) echo "the last thing that $4 said" ;;
  *)
    echo "The stand-in does not know: docker $*" >&2
    exit 64
    ;;
esac
