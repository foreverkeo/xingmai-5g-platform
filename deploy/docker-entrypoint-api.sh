#!/usr/bin/env bash
set -euo pipefail

cd /app

echo "[xm5g-api] Syncing Prisma schema to PostgreSQL..."
pnpm --filter @xingmai/database db:push

echo "[xm5g-api] Installing SysAuditLog append-only immutability trigger..."
pnpm --filter @xingmai/database db:setup-audit-guard

echo "[xm5g-api] Running idempotent seed..."
pnpm --filter @xingmai/database db:seed

echo "[xm5g-api] Starting Fastify 5 api-server on port ${API_PORT:-4000}..."
exec node apps/api-server/dist/server.js
