FROM node:24.24.0-alpine3.25@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f
WORKDIR /phone
COPY package.json package-lock.json ./
# npm is only for this: what is not there needs no updates.
RUN apk upgrade --no-cache && \
    npm ci --omit=dev --no-audit --no-fund && \
    rm -rf /root/.npm /opt/yarn* /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/yarn /usr/local/bin/yarnpkg /usr/local/bin/corepack
COPY phone.mjs line.mjs users.mjs user.mjs ./
COPY page ./page
USER node
EXPOSE 8100 8099
CMD ["node", "phone.mjs"]
