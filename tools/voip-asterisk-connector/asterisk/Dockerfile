# Asterisk 22 from Alpine. chan_websocket with JSON messages needs 20.18, 22.8, 23.2 or later.
FROM alpine:3.24@sha256:f59abe656b692d901e184be3445e084786602108599d2a51d229c0f5a48c71bf
RUN apk add --no-cache "asterisk~22" "asterisk-curl~22" "asterisk-srtp~22" ca-certificates
COPY conf /usr/share/asterisk-conf
COPY entrypoint.sh /entrypoint.sh
USER asterisk
EXPOSE 5060/udp 5060/tcp
CMD ["sh", "/entrypoint.sh"]
