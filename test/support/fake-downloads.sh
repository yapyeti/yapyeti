#!/bin/sh
# Stands for every program that Docker/image/sources.sh calls to reach Docker or the internet, each under its name, and
# for the ones of the Alpine container. It writes what it is asked for in $FAKE/asked, and fails what holds $FAIL: always,
# or the first $TIMES times.
name=${0##*/}
# The user of the container: here it runs what it is given.
[ "$name" != su ] || exec sh -c "$3"
echo "$name $*" >> "$FAKE/asked"

case $name in
  docker)
    case $1 in
      create) echo box ;;
      cp)
        case $2 in
          */installed) cp "$FAKE/installed" "$3" ;;
          */licenses) cp -r "$FAKE/licenses" "$3" ;;
          */@img) cp -r "$FAKE/img" "$3" ;;
        esac
        ;;
      run)
        # What runs in the container runs here, with its folders inside the ones of the test.
        work=${4%:/work}
        sed "s|/work|$work|g; s|/tmp/aports|$FAKE/aports|g; s|/etc/alpine-release|$FAKE/alpine-release|g" \
          "$work/alpine.sh" > "$FAKE/alpine.sh"
        sh "$FAKE/alpine.sh" || exit
        ;;
    esac
    ;;
  git)
    case "$*" in
      *ls-tree*) mkdir -p "$2/$7" && : > "$2/$7/APKBUILD" && echo "$7" ;;
      "clone "*) mkdir -p "$4" ;;
    esac
    ;;
  abuild)
    echo "abuild takes them from $DISTFILES_MIRROR" >> "$FAKE/asked"
    [ ! -e "$SRCDEST" ] || echo "a file of the last try is left" >> "$FAKE/asked"
    mkdir -p "$SRCDEST" && : > "$SRCDEST/source.tar"
    ;;
  curl) echo source > "$3" ;;
esac

[ -z "$FAIL" ] && exit 0
case "$name $*" in
  *"$FAIL"*) [ "$(grep -cF -- "$FAIL" "$FAKE/asked")" -gt "${TIMES:-99}" ] || exit 1 ;;
esac
