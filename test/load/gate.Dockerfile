# The branch with its dependencies, to run the gate and the load without installing anything in the machine.
# Same Node as the production image. Built from the root: docker build -f test/load/gate.Dockerfile .
ARG NODE_IMAGE=node:24.24.0-alpine3.24@sha256:0a86784c21bbebb1d901d01fcfb06659da580c0d7e81a712d93e4fa2fb3a89f0
FROM grafana/k6:2.4.0@sha256:d41bb79cd8de5a7ad619b53570e3712633e8bff0937010a5c6c57a4747e7a276 AS k6

FROM ${NODE_IMAGE}
RUN apk add --no-cache bash curl ffmpeg git openssl procps python3
COPY --from=k6 /usr/bin/k6 /usr/local/bin/k6
WORKDIR /evolution
# With CI, a forgotten `it.only` is an error and not a way to skip the rest of the file.
ENV CI=true HUSKY=0 DATABASE_PROVIDER=postgresql \
    DATABASE_CONNECTION_URI=postgresql://evo:evo@pg:5432/evolution?schema=evolution_api
COPY package.json package-lock.json ./
COPY patches ./patches
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run db:generate
