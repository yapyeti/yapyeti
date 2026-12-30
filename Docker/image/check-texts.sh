#!/bin/sh
# Stops when something in the image has no licence text with it. Run it inside the image, from /evolution. It does not
# stop a build of your own, which can have other packages: the publication runs it.
set -eu

if grep -B4 '^No licence text found' licenses/npm.md; then
  echo 'npm packages without a licence text: add it to Docker/image/npm-texts.json' >&2
  exit 1
fi

# The copyleft ones that ask for nothing else than gpl-2.0.txt and gpl-3.0.txt, and what has no licence.
sed -n 's/^[^|]*| \([^|]*\) | source: [^,]*, \([^,]*\), commit .*/\2|\1/p' licenses/alpine.txt | sort -u |
  while IFS='|' read -r origin licence; do
    case "$licence" in
      GPL-2.0-only | GPL-3.0-or-later | 'GPL-2.0-or-later AND LGPL-2.1-or-later' | Public-Domain) ;;
      *) [ -s "licenses/texts/alpine/$origin.txt" ] || { echo "no licence text for $origin ($licence)" >&2; exit 1; } ;;
    esac
  done

for name in $(sed -n 's/^ *"\([^"]*\)": .*/\1/p' node_modules/@img/sharp-libvips-linux*/versions.json); do
  [ -s "licenses/texts/libvips/$name.txt" ] || { echo "no licence text for $name, inside libvips" >&2; exit 1; }
done
