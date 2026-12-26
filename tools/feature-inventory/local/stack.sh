#!/usr/bin/env bash
# Local, private recovery stack for the authenticated crawl (Workstream B). Everything binds 127.0.0.1 on private ports.
#   stack.sh up      docker postgres + migrate + base seed + trimmed deployed demo seed + synthetic IdP + API + ops dev server
#   stack.sh down    stop everything and remove the container
# Mirrors the kx-test API flag env (apps/api/env/kx-test.env.template) so what the crawl sees is what the hosted test env serves.
# Providers stay MOCK. No real credentials, no PHI, no hosted endpoint is contacted.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
RUN="${KXB_RUN_DIR:-$ROOT/.recovery-run}"; mkdir -p "$RUN"
PG_PORT="${KXB_PG_PORT:-55987}"; API_PORT="${KXB_API_PORT:-4093}"; IDP_PORT="${KXB_IDP_PORT:-4493}"; OPS_PORT="${KXB_OPS_PORT:-5193}"
DB="postgresql://postgres:postgres@127.0.0.1:${PG_PORT}/kxb?schema=public"
case "${1:-up}" in
  up)
    docker inspect kxB-pg >/dev/null 2>&1 || docker run -d --name kxB-pg -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=kxb -p "127.0.0.1:${PG_PORT}:5432" postgres:16 >/dev/null
    until docker exec kxB-pg pg_isready -U postgres >/dev/null 2>&1; do sleep 1; done
    cd "$ROOT/apps/api"
    DATABASE_URL="$DB" npx prisma7 migrate deploy >"$RUN/migrate.log" 2>&1
    DATABASE_URL="$DB" npx prisma7 generate >/dev/null 2>&1
    DATABASE_URL="$DB" npm run -s db:seed >"$RUN/seed.log" 2>&1
    DATABASE_URL="$DB" DEMO_SEED_ALLOWED=true KIORLY_ENV=test JOBS_ENABLED=false npm run -s db:seed:demo:deployed >"$RUN/seed-demo.log" 2>&1 || true
    [ -f dist/main.js ] || npx nest build
    nohup node "$ROOT/tools/feature-inventory/local/local-idp.mjs" --port "$IDP_PORT" >"$RUN/idp.log" 2>&1 & echo $! >"$RUN/idp.pid"
    NODE_ENV=development PORT="$API_PORT" DATABASE_URL="$DB" OIDC_ISSUER="http://localhost:${IDP_PORT}" OIDC_AUDIENCE=kiorly-api \
      SITE_ENVIRONMENT=test SANDBOX_PAYMENTS_ALLOWED=true JOBS_ENABLED=false \
      CONTROL_CENTER_ENABLED=true CONTROL_CENTER_ADMIN_WRITES_ENABLED=true CONTROL_CENTER_ELEVATION_ENABLED=true CONTROL_CENTER_FINANCIAL_MUTATIONS_ENABLED=true \
      CONTROL_CENTER_CMS_PUBLISH_ENABLED=false CONTROL_CENTER_COMMERCIAL_MANAGEMENT_ENABLED=false CONTROL_CENTER_REPORTING_ENABLED=false \
      CONTROL_CENTER_UNIT_ECONOMICS_ENABLED=false CONTROL_CENTER_PROVIDER_REVENUE_ENABLED=false \
      SMS_MODE=mock EMAIL_MODE=mock WHATSAPP_MODE=mock PAYMENT_MODE=mock VIDEO_MODE=mock AI_PROVIDER=fake STORAGE_MODE=local STORAGE_LOCAL_DIR="$RUN/vault" \
      nohup node dist/main.js >"$RUN/api.log" 2>&1 & echo $! >"$RUN/api.pid"
    until curl -fsS "http://127.0.0.1:${API_PORT}/api/v1/health" >/dev/null 2>&1 || curl -fsS "http://127.0.0.1:${API_PORT}/api/v1/health/live" >/dev/null 2>&1; do sleep 2; kill -0 "$(cat "$RUN/api.pid")" 2>/dev/null || { tail -30 "$RUN/api.log"; exit 1; }; done
    cd "$ROOT/apps/ops"
    KIORLY_API_URL="http://localhost:${API_PORT}" VITE_OIDC_AUTHORITY="http://localhost:${IDP_PORT}" VITE_ADMIN_SINGLE_ORIGIN=1 \
      nohup npx vite --port "$OPS_PORT" --strictPort >"$RUN/ops.log" 2>&1 & echo $! >"$RUN/ops.pid"
    until curl -fsS "http://127.0.0.1:${OPS_PORT}/" >/dev/null 2>&1; do sleep 1; done
    echo "stack up: api=:${API_PORT} idp=:${IDP_PORT} ops=:${OPS_PORT} pg=:${PG_PORT}"
    ;;
  down)
    for s in ops api idp; do [ -f "$RUN/$s.pid" ] && kill "$(cat "$RUN/$s.pid")" 2>/dev/null || true; done
    docker rm -f kxB-pg >/dev/null 2>&1 || true
    echo "stack down"
    ;;
esac
