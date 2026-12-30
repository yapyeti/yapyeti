# Audio bridge between YapYeti's WhatsApp calls and LiveKit. Debian, because @livekit/rtc-node ships no
# Alpine (musl) build; it runs next to YapYeti, so a crash here never takes WhatsApp down.
FROM node:24.24.0-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202
WORKDIR /bridge
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY bridge.mjs control.mjs framer.mjs ./
USER node
EXPOSE 8095
CMD ["node", "bridge.mjs"]
