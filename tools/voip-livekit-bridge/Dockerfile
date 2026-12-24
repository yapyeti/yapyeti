# Audio bridge between YapYeti's WhatsApp calls and LiveKit. Debian, because @livekit/rtc-node ships no
# Alpine (musl) build; it runs next to YapYeti, so a crash here never takes WhatsApp down.
FROM node:24-bookworm-slim
WORKDIR /bridge
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY bridge.mjs control.mjs framer.mjs ./
USER node
EXPOSE 8095
CMD ["node", "bridge.mjs"]
