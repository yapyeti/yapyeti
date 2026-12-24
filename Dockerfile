# Modified by the YapYeti contributors, 2026. Based on Evolution API 2.4.0.
# Pinned to a patched Node.js 24 LTS release. Keep tag and digest in sync when bumping.
ARG NODE_IMAGE=node:24.24.0-alpine3.24@sha256:0a86784c21bbebb1d901d01fcfb06659da580c0d7e81a712d93e4fa2fb3a89f0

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

FROM ${NODE_IMAGE} AS final

RUN apk update && \
    apk add tzdata ffmpeg bash openssl

ENV TZ=UTC
ENV DOCKER_ENV=true
# npm and Prisma, which run at start, do not ask their servers for newer versions.
ENV NPM_CONFIG_UPDATE_NOTIFIER=false CHECKPOINT_DISABLE=1 PRISMA_HIDE_UPDATE_MESSAGE=1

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

RUN mkdir -p instances recordings && chown node:node instances recordings
ENV VOIP_RECORDINGS_DIR=/evolution/recordings

USER node

EXPOSE 8080

ENTRYPOINT ["/bin/bash", "-c", ". ./Docker/scripts/deploy_database.sh && npm run start:prod" ]
