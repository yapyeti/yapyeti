# `yapyeti-sdk` is the folder of the client of YapYeti, which `docker-compose.yaml` gives. By hand:
# docker build --build-context yapyeti-sdk=../../sdk/typescript .
FROM node:24.24.0-alpine3.24@sha256:0a86784c21bbebb1d901d01fcfb06659da580c0d7e81a712d93e4fa2fb3a89f0 AS sdk
WORKDIR /build
COPY --from=yapyeti-sdk package.json sdk/typescript/
COPY --from=yapyeti-sdk src sdk/typescript/src
COPY build-sdk.mjs tools/crm-connector/
RUN node tools/crm-connector/build-sdk.mjs

FROM node:24.24.0-alpine3.24@sha256:0a86784c21bbebb1d901d01fcfb06659da580c0d7e81a712d93e4fa2fb3a89f0
WORKDIR /connector
COPY --from=sdk /build/tools/crm-connector/node_modules node_modules
COPY package.json connector.mjs check.mjs ctl.mjs ./
COPY src src
# A new volume takes the owner of this folder.
RUN install -d -o node -g node -m 700 /data
ENV DATABASE_FILE=/data/crm-connector.db
USER node
CMD ["node", "--disable-warning=ExperimentalWarning", "connector.mjs"]
