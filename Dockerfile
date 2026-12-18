# syntax=docker/dockerfile:1

FROM node:26-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:26-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    DATA_DIR=/data \
    PORT=3000 \
    BODY_SIZE_LIMIT=10M
RUN useradd --system --uid 10001 --create-home --home-dir /home/raktrak raktrak \
    && mkdir -p /data \
    && chown -R raktrak:raktrak /data

COPY --from=build --chown=raktrak:raktrak /app/package.json ./package.json
COPY --from=build --chown=raktrak:raktrak /app/node_modules ./node_modules
COPY --from=build --chown=raktrak:raktrak /app/build ./build
COPY --from=build --chown=raktrak:raktrak /app/scripts ./scripts

USER raktrak
EXPOSE 3000
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health').then(r => { if (!r.ok) process.exit(1) }).catch(() => process.exit(1))"

CMD ["node", "build"]
