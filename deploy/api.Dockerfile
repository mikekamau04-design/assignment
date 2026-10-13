# AfriCart API image. Build from the repository root:
#   docker build -f deploy/api.Dockerfile -t africart-api .
# Runs as the unprivileged "node" user; secrets come from the environment at run time.

FROM node:24-bookworm-slim AS deps
WORKDIR /app/backend
COPY backend/package.json backend/package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

FROM node:24-bookworm-slim
ENV NODE_ENV=production \
    PORT=4000
WORKDIR /app/backend
COPY --from=deps /app/backend/node_modules ./node_modules
COPY backend/package.json ./
COPY backend/src ./src
COPY backend/scripts ./scripts
# Migrations and seeds (the migrator reads ../database relative to backend/).
COPY database/migrations /app/database/migrations
COPY database/warehouse /app/database/warehouse
COPY database/seeds /app/database/seeds
USER node
EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:4000/api/v1/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
CMD ["node", "src/server.js"]
