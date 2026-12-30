#!/usr/bin/env bash
# Puts in one archive the source that the copyleft licences of the image ask for, in the exact versions that are inside:
# the Alpine packages with a GPL or MPL licence, FFmpeg, the LGPL libraries of libvips and mpg123. Attach it to the
# release of the version. It needs Docker and the internet.
#
#   Docker/image/sources.sh <image> <archive to write, .tar>
set -euo pipefail

[ $# -eq 2 ] || { echo "Use: $0 <image> <archive.tar>" >&2; exit 2; }
image=$1
work=$(mktemp -d)
container=
trap '[ -z "$container" ] || docker rm "$container" > /dev/null; rm -rf "$work"' EXIT
mkdir -p "$work/sources"
# The user that fetches in the container is another one: it has to get into the folder.
chmod 755 "$work"

# A download that fails is tried three times, and then stops everything with its name: without one of its sources the
# archive does not comply. Read here and in the container, so it is written for sh.
cat > "$work/retry.sh" <<'IN'
retry() {
  what=$1
  shift
  for pause in 10 30 none; do
    "$@" && return 0
    [ "$pause" = none ] || sleep "$pause"
  done
  echo "could not download $what" >&2
  return 1
}
IN
. "$work/retry.sh"

container=$(docker create "$image")
docker cp "$container:/lib/apk/db/installed" "$work/installed"
docker cp "$container:/evolution/licenses" "$work/sources/licenses"
# One per architecture of the image, with the same versions inside.
docker cp "$container:/evolution/node_modules/@img" "$work/img"
cp "$work"/img/sharp-libvips-linuxmusl-*/versions.json "$work/sources/libvips-versions.json"

# Alpine: the recipe and the patches of each package at the commit it was built from, and what it downloads.
awk -F: '$1=="L"{l=$2} $1=="o"{o=$2} $1=="c"{c=$2} $0=="" && o {if (l ~ /GPL|MPL/) print o, c; o=l=""}' \
  "$work/installed" | sort -u > "$work/sources/alpine-packages.txt"
cat > "$work/alpine.sh" <<'IN'
set -eu
. /work/retry.sh
retry "git and abuild, from the packages of Alpine" apk add -q --no-cache git abuild
adduser -D builder
addgroup builder abuild
# The recipes come from the copy of aports that Alpine keeps on GitHub, and what they download from the files that it
# keeps of its own builds: its own Git server refuses to be asked from where the image is published, and some recipes
# download from it. Each file is still checked against the sum of its recipe.
mirror=https://distfiles.alpinelinux.org/distfiles/v$(cut -d. -f1,2 /etc/alpine-release)
git init -q /tmp/aports
git -C /tmp/aports remote add origin https://github.com/alpinelinux/aports.git
while read -r origin commit; do
  retry "the recipe of $origin at $commit" git -C /tmp/aports fetch -q --depth 1 --filter=blob:none origin "$commit"
  path=$(git -C /tmp/aports ls-tree -d --name-only "$commit" "main/$origin" "community/$origin" | head -n 1)
  [ -n "$path" ] || { echo "no recipe for $origin at $commit" >&2; exit 1; }
  # The clone holds no file contents: they are downloaded here.
  retry "the files of the recipe of $origin" git -C /tmp/aports checkout -q "$commit" -- "$path"
  # One folder for each version: an origin can be inside in two.
  folder=/work/sources/alpine/$origin/$commit
  mkdir -p "$folder"
  cp -r "/tmp/aports/$path/." "$folder/"
  chown -R builder "$folder"
  # Each try starts clean: a file that failed its sum would stay, renamed, and go into the archive.
  (cd "$folder" && retry "the sources of $origin" su builder -c \
    "rm -rf distfiles src && SRCDEST=\"\$PWD/distfiles\" DISTFILES_MIRROR=$mirror abuild fetch")
done < /work/sources/alpine-packages.txt
chmod -R a+rwX /work/sources
IN
retry "the alpine:3.24 image" docker pull -q alpine:3.24 > /dev/null
docker run --rm -v "$work:/work" alpine:3.24 sh /work/alpine.sh

get() { retry "$1 from $2" curl -sSfL -o "$work/sources/$1" "$2"; }
# FFmpeg, with the address and the options it was built with.
get ffmpeg.tar.xz "$(awk 'NR==1 {print $NF}' "$work/sources/licenses/ffmpeg/configure.txt")"

version() { sed -n "s/.*\"$1\": \"\([^\"]*\)\".*/\1/p" "$work/sources/libvips-versions.json"; }
series() { version "$1" | cut -d. -f1,2; }
# The recipe of libvips and of what it links, and the source of each LGPL or MPL library inside.
# The release of sharp-libvips that the image has: the version of its npm package.
build=$(sed -n 's/^  "version": "\([^"]*\)",$/\1/p' "$work"/img/sharp-libvips-linuxmusl-*/package.json | head -n 1)
get sharp-libvips.tar.gz "https://github.com/lovell/sharp-libvips/archive/refs/tags/v$build.tar.gz"
get vips.tar.xz "https://github.com/libvips/libvips/releases/download/v$(version vips)/vips-$(version vips).tar.xz"
get glib.tar.xz "https://download.gnome.org/sources/glib/$(series glib)/glib-$(version glib).tar.xz"
get pango.tar.xz "https://download.gnome.org/sources/pango/$(series pango)/pango-$(version pango).tar.xz"
get librsvg.tar.xz "https://download.gnome.org/sources/librsvg/$(series rsvg)/librsvg-$(version rsvg).tar.xz"
get fribidi.tar.xz "https://github.com/fribidi/fribidi/releases/download/v$(version fribidi)/fribidi-$(version fribidi).tar.xz"
get libheif.tar.gz "https://github.com/strukturag/libheif/releases/download/v$(version heif)/libheif-$(version heif).tar.gz"
get libexif.tar.xz "https://github.com/libexif/libexif/releases/download/v$(version exif)/libexif-$(version exif).tar.xz"
get proxy-libintl.tar.gz "https://github.com/frida/proxy-libintl/archive/$(version proxy-libintl).tar.gz"
get cairo.tar.xz "https://cairographics.org/releases/cairo-$(version cairo).tar.xz"

# The Rust crates under the MPL that librsvg is built with.
awk '$1 == "crate" && /MPL/ {print $2, $3}' "$work/sources/licenses/texts/libvips/rsvg-crates.txt" |
  while read -r name number; do
    get "crate-$name-$number.tar.gz" "https://static.crates.io/crates/$name/$name-$number.crate"
  done

# mpg123 is a submodule of the repository of the decoder that carries it.
retry "the decoder that carries mpg123" git clone -q https://github.com/eshaz/wasm-audio-decoders.git "$work/decoders"
git -C "$work/decoders" checkout -q 8f2428c1cd96b54dab74836c8471ff75fe35cbee
retry "mpg123, the submodule of its decoder" git -C "$work/decoders" submodule update -q --init modules/mpg123
tar -C "$work/decoders" --exclude=.git -czf "$work/sources/mpg123-decoder-and-mpg123.tar.gz" .

tar -C "$work" -cf "$2" sources
echo "written $2: $(du -h "$2" | cut -f1)"
