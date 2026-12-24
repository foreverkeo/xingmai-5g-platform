# Multi-arch (linux/arm64 + linux/amd64) production image for xingmai-5g-platform
# Shared across api-server, dispatch-worker, and web-portal to save disk/build time on Oracle Cloud.
FROM node:22-bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive
ENV NEXT_TELEMETRY_DISABLED=1
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
ENV CHROME_EXECUTABLE_PATH="/usr/bin/chromium"
ENV API_INTERNAL_URL="http://api-server:4000"

RUN apt-get update && apt-get install -y --no-install-recommends \
    chromium \
    fonts-noto-cjk \
    openssl \
    ca-certificates \
    curl \
  && rm -rf /var/lib/apt/lists/*

# Pin pnpm to match pnpm-lock.yaml (lockfileVersion 9.0 / pnpm 12.21.0)
RUN npm install -g pnpm@12.21.0

WORKDIR /app

# Copy workspace manifests first for Docker layer caching
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc tsconfig.base.json turbo.json ./
COPY packages/shared-types/package.json packages/shared-types/
COPY packages/database/package.json packages/database/
COPY packages/database/prisma/schema.prisma packages/database/prisma/
COPY packages/channel-spi/package.json packages/channel-spi/
COPY apps/api-server/package.json apps/api-server/
COPY apps/dispatch-worker/package.json apps/dispatch-worker/
COPY apps/browser-agent/package.json apps/browser-agent/
COPY apps/web-portal/package.json apps/web-portal/

RUN pnpm install --frozen-lockfile
# Install Playwright's bundled multi-arch ffmpeg for Mode 4 HITL audit video recording
RUN pnpm --filter @xingmai/browser-agent exec playwright-core install ffmpeg

# Copy full repository source and build all packages + Next.js production bundle
COPY . .

ENV NODE_ENV=production
RUN pnpm db:generate && pnpm build
RUN chmod +x /app/deploy/docker-entrypoint-api.sh

EXPOSE 3000 4000

CMD ["node", "apps/api-server/dist/server.js"]
