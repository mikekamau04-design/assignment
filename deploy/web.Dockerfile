# Web front door: Caddy (automatic HTTPS) serving the admin dashboard and proxying
# the API. Build from the repository root:
#   docker build -f deploy/web.Dockerfile -t africart-web .

FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY admin/admin_dashboard/package.json admin/admin_dashboard/package-lock.json ./
RUN npm ci
COPY admin/admin_dashboard/ ./
# The dashboard calls /api/v1 and /socket.io on its own origin (Caddy forwards them).
RUN npm run build

FROM caddy:2-alpine
COPY deploy/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/dist /srv/admin
