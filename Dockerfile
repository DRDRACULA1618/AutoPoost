FROM node:24-bookworm-slim

WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 DATA_DIR=/data
COPY --chown=node:node package.json package-lock.json ./
RUN --mount=type=secret,id=npm_ca \
    if [ -f /run/secrets/npm_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/npm_ca; fi \
    && npm ci --omit=dev && mkdir -p /data && chown node:node /data
COPY --chown=node:node public ./public
COPY --chown=node:node src ./src
USER node
VOLUME ["/data"]
EXPOSE 3000
CMD ["node", "src/server.js"]
