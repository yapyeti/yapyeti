# The production image of the branch, unchanged, with the simulated WhatsApp under it.
ARG API_IMAGE
FROM ${API_IMAGE}
COPY test/support ./test/support
COPY test/load/support ./test/load/support
ENTRYPOINT ["/bin/bash", "-c", ". ./Docker/scripts/deploy_database.sh && exec node --network-family-autoselection-attempt-timeout=1000 --import ./test/load/support/bench.mjs dist/main.js"]
