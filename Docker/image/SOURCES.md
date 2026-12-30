# Licences of this image, and where the source is

YapYeti is offered under the Apache License 2.0 with additional conditions: see `LICENSE`, `NOTICE` and
`TRADEMARKS.md` in `/evolution`. The image also carries programs and libraries of others, each under its own licence.

| What | Licence | Where the list and the texts are | Where its source is |
| --- | --- | --- | --- |
| npm packages | each its own | `npm.md` | the address of each one in `npm.md` |
| Alpine Linux packages (busybox, bash, apk-tools, readline and others) | each its own, some GPL | `alpine.txt`, `texts/`, `texts/alpine/` | the source archive of this version, and the commit of each package in `alpine.txt` |
| FFmpeg, built without its GPL parts | LGPL 2.1 or later | `ffmpeg/` | the source archive of this version, with the options it was built with in `ffmpeg/configure.txt` |
| libvips and the libraries inside it (`@img/sharp-libvips`) | LGPL 3.0 and others | `texts/libvips/`, one file for each | the source archive of this version has the LGPL and MPL ones |
| mpg123, inside `mpg123-decoder` | LGPL 2.1 | `texts/lgpl-2.1.txt` | the source archive of this version |
| `codec-parser` | LGPL 3.0 or later | `npm.md`, `texts/lgpl-3.0.txt` | its package is its source |
| `mariadb` | LGPL 2.1 or later | `npm.md`, `texts/lgpl-2.1.txt` | its package is its source |
| The Rust crates inside librsvg, part of libvips | MIT, Apache 2.0, MPL 2.0 and others | `texts/libvips/rsvg-crates.txt` | https://crates.io; the MPL ones are in the source archive |
| Audio decoders in WASM (libopus, libFLAC, libogg, libvorbis, mpg123) | BSD, mpg123 LGPL 2.1 | `npm.md`, `texts/npm/` | the address of each one in `npm.md` |
| Node.js and what it bundles | MIT and others | `nodejs.txt` | https://github.com/nodejs/node |

The source archive of each version is a file of its release, `yapyeti-<version>-sources.tar`, in
https://github.com/yapyeti/yapyeti/releases.

Portions of this software are copyright © The FreeType Project (https://freetype.org). All rights reserved.
This software is based in part on the work of the Independent JPEG Group.

Calls use a separate package that is not in this image. Whoever adds it installs it from npm, under its own licence.
