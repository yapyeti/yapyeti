# Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
# Pinned to a patched Node.js 24 LTS release. Keep tag and digest in sync when bumping.
ARG NODE_IMAGE=node:24.24.0-alpine3.24@sha256:0a86784c21bbebb1d901d01fcfb06659da580c0d7e81a712d93e4fa2fb3a89f0

# FFmpeg is built here without its GPL parts and without network: it only converts audio and takes thumbnails of videos,
# and what it is given arrives through a pipe or a file. The image carries its licence and the options it was built with.
FROM ${NODE_IMAGE} AS ffmpeg

ARG FFMPEG_VERSION=8.1.4
ARG FFMPEG_SHA512=d022bc5c703219fa686f9b9a1cba8679dedf4a17fb6cbe585405a036375531fbf98b94ed6695c7876979b06c4f50c86ac45e5df98eadc6d2d4303483e3c1f3bb

RUN apk add --no-cache build-base nasm pkgconf opus-dev dav1d-dev zlib-dev

WORKDIR /tmp
RUN wget -q "https://ffmpeg.org/releases/ffmpeg-${FFMPEG_VERSION}.tar.xz" && \
    echo "${FFMPEG_SHA512}  ffmpeg-${FFMPEG_VERSION}.tar.xz" | sha512sum -c - && \
    tar -xf "ffmpeg-${FFMPEG_VERSION}.tar.xz"

RUN cd "ffmpeg-${FFMPEG_VERSION}" && \
    options="--disable-autodetect --disable-doc --disable-debug --disable-network --disable-avdevice \
      --disable-ffplay --disable-ffprobe --enable-zlib --enable-libopus --enable-libdav1d" && \
    ./configure $options && \
    make -j"$(nproc)" ffmpeg && \
    mkdir -p /out/licenses && \
    cp ffmpeg /out/ffmpeg && \
    cp COPYING.LGPLv2.1 LICENSE.md /out/licenses/ && \
    { echo "FFmpeg ${FFMPEG_VERSION}, https://ffmpeg.org/releases/ffmpeg-${FFMPEG_VERSION}.tar.xz"; \
      echo "sha512 ${FFMPEG_SHA512}"; echo "./configure $options" | tr -s ' '; } > /out/licenses/configure.txt

FROM ${NODE_IMAGE} AS builder

RUN apk update && \
    apk add --no-cache git ffmpeg wget curl bash openssl

WORKDIR /evolution

COPY ./package*.json ./
COPY ./tsconfig.json ./
COPY ./tsup.config.ts ./
COPY ./prisma.config.ts ./
COPY ./patches ./patches

# Without the notices of old packages, and with the reason when it fails.
RUN npm ci --no-audit --no-fund --loglevel=error

RUN npx patch-package

COPY ./src ./src
COPY ./prisma ./prisma
# The web panel is optional. Without its folder the pattern finds nothing, and only the license is copied.
COPY ./LICENSE ./manage[r] ./manager/
COPY ./runWithProvider.js ./

COPY ./Docker ./Docker

RUN chmod +x ./Docker/scripts/* && dos2unix ./Docker/scripts/*

# The client of one database goes inside dist/main.js: an image for MySQL is built with
# --build-arg DATABASE_PROVIDER=mysql.
ARG DATABASE_PROVIDER=postgresql

# Prisma asks for an address to load its settings. Generating the client opens no connection.
RUN DOCKER_ENV=true DATABASE_PROVIDER=${DATABASE_PROVIDER} DATABASE_CONNECTION_URI=postgresql://build@localhost/build \
    ./Docker/scripts/generate_database.sh

RUN NODE_OPTIONS="--max-old-space-size=3584" npm run build

# The Prisma CLI, which applies the migrations at start, is a production dependency and stays.
RUN npm prune --omit=dev --ignore-scripts

# The published image is built without the packages of the calls: whoever wants calls adds them on their machine.
# It has to happen here: what is deleted in the last stage still travels inside the image.
ARG INCLUDE_CALLS=true
RUN if [ "$INCLUDE_CALLS" != "true" ]; then \
      rm -rf node_modules/baileys-voip node_modules/node-datachannel node_modules/@node-datachannel; \
    fi
# Prisma Studio brings a library with another licence, and the image only applies migrations.
RUN rm -rf node_modules/elkjs

RUN node Docker/image/notices.mjs node_modules /tmp/npm.md

FROM ${NODE_IMAGE} AS final

# opus and libdav1d are what FFmpeg needs besides what the base image has.
# The upgrade takes the security fixes of Alpine that the Node image does not have yet.
RUN apk update && apk upgrade && \
    apk add tzdata bash openssl opus libdav1d zlib

# Nothing here runs npm, yarn or corepack, and the tar inside npm has known flaws that no release of npm fixes yet.
RUN npm uninstall -g npm corepack && rm -rf /opt/yarn-* /usr/local/bin/yarn /usr/local/bin/yarnpkg

COPY --from=ffmpeg /out/ffmpeg /usr/local/bin/ffmpeg

ENV TZ=UTC
ENV DOCKER_ENV=true
# npm and Prisma, which run at start, do not ask their servers for newer versions.
ENV NPM_CONFIG_UPDATE_NOTIFIER=false CHECKPOINT_DISABLE=1 PRISMA_HIDE_UPDATE_MESSAGE=1
# Without npx, the start script finds Prisma here.
ENV PATH=/evolution/node_modules/.bin:$PATH
# The start script refuses a .env of another database than the one the client inside was built for.
ARG DATABASE_PROVIDER=postgresql
ENV DATABASE_CLIENT_OF_IMAGE=${DATABASE_PROVIDER}

WORKDIR /evolution

COPY --from=builder /evolution/package.json ./package.json
COPY --from=builder /evolution/package-lock.json ./package-lock.json

COPY --from=builder /evolution/node_modules ./node_modules
COPY --from=builder /evolution/dist ./dist
RUN cp -r /evolution/node_modules/baileys-core/dist/wasm /evolution/dist/ || true
# The start script reads the migrations from here. It writes nothing: the files of the container can be read-only.
COPY --from=builder --chown=node:node /evolution/prisma ./prisma
COPY --from=builder /evolution/prisma.config.ts ./prisma.config.ts
COPY --from=builder /evolution/manager ./manager
COPY --from=builder /evolution/Docker ./Docker
COPY --from=builder /evolution/runWithProvider.js ./runWithProvider.js
COPY --from=builder /evolution/tsup.config.ts ./tsup.config.ts
# The list of changes is only in the public copy. Without it the pattern finds nothing.
COPY LICENSE NOTICE THIRD_PARTY_NOTICES.md TRADEMARKS.md CHANGES-FROM-EVOLUTION.m[d] ./
# The calls are added later with these.
COPY --from=builder /evolution/patches ./patches

# What the licences of the programs inside ask for: their texts, and where their source is.
COPY Docker/image/licenses ./licenses/texts
COPY Docker/image/SOURCES.md ./licenses/SOURCES.md
COPY --from=ffmpeg /out/licenses ./licenses/ffmpeg
COPY --from=builder /tmp/npm.md ./licenses/npm.md
RUN wget -q -O licenses/nodejs.txt "https://raw.githubusercontent.com/nodejs/node/v${NODE_VERSION}/LICENSE" && \
    awk -F: '$1=="P"{p=$2} $1=="V"{v=$2} $1=="L"{l=$2} $1=="o"{o=$2} $1=="c"{c=$2} \
      $0=="" && p {printf "%s %s | %s | source: https://git.alpinelinux.org/aports, %s, commit %s\n", p, v, l, o, c; p=""}' \
      /lib/apk/db/installed | sort > licenses/alpine.txt

RUN mkdir -p instances recordings && chown node:node instances recordings
ENV VOIP_RECORDINGS_DIR=/evolution/recordings

USER node

EXPOSE 8080

ENTRYPOINT ["/bin/bash", "-c", ". ./Docker/scripts/deploy_database.sh && exec node --network-family-autoselection-attempt-timeout=1000 dist/main.js" ]
