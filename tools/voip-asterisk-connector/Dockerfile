FROM node:24.24.0-alpine3.24@sha256:0a86784c21bbebb1d901d01fcfb06659da580c0d7e81a712d93e4fa2fb3a89f0
WORKDIR /connector
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY connector.mjs ./
USER node
EXPOSE 8097
CMD ["node", "connector.mjs"]
