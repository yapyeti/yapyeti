# From the folder of YapYeti, where the client for TypeScript is: docker-compose.yaml says it.
FROM node:24.24.0-alpine3.24@sha256:0a86784c21bbebb1d901d01fcfb06659da580c0d7e81a712d93e4fa2fb3a89f0 AS sdk
WORKDIR /yapyeti
COPY sdk/typescript/package.json sdk/typescript/tsconfig.json LICENSE NOTICE TRADEMARKS.md ./sdk/typescript/
COPY sdk/typescript/src ./sdk/typescript/src
COPY tools/web-panel/package.json tools/web-panel/package-lock.json ./tools/web-panel/
RUN cd tools/web-panel && \
    npm ci --no-audit --no-fund && \
    node_modules/.bin/tsc -p ../../sdk/typescript

FROM node:24.24.0-alpine3.24@sha256:0a86784c21bbebb1d901d01fcfb06659da580c0d7e81a712d93e4fa2fb3a89f0
WORKDIR /panel
# There is nothing to install here, and what is not there needs no updates.
RUN apk upgrade --no-cache && \
    rm -rf /opt/yarn* /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/yarn /usr/local/bin/yarnpkg /usr/local/bin/corepack
COPY --from=sdk /yapyeti/sdk/typescript ./node_modules/@yapyeti/sdk
COPY tools/web-panel/package.json tools/web-panel/panel.mjs tools/web-panel/settings.mjs tools/web-panel/users.mjs tools/web-panel/user.mjs ./
COPY tools/web-panel/yapyeti.mjs tools/web-panel/rows.mjs tools/web-panel/people.mjs tools/web-panel/inbox.mjs tools/web-panel/sends.mjs ./
COPY tools/web-panel/cards.mjs tools/web-panel/phone.mjs tools/web-panel/frames.mjs ./
COPY tools/web-panel/files.mjs tools/web-panel/turns.mjs tools/web-panel/refusal.mjs tools/web-panel/keys.mjs ./
COPY tools/web-panel/page ./page
# The sound, the texts and the pictures of the phone in the browser, where panel.mjs looks for them.
COPY tools/voip-browser-phone/page /voip-browser-phone/page
# A new volume takes the owner of the folder where it goes.
RUN install -d -o node -g node -m 700 data
USER node
EXPOSE 8096
# The files are outside of these 256 MB: together they fit in the 512 of docker-compose.yaml.
CMD ["node", "--max-old-space-size=256", "panel.mjs"]
