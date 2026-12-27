# Kiorly API image (GRW-P1-E): ONE image, two roles. The public SEO site is a role of this image (ADR-043): SITE_ROLE=all (default, API + site),
# api (API only) or site (public pages only, same image on a second service later). Build from the repository root:
#   docker build -f apps/api/Dockerfile -t kiorly-api .
#
# NOTE (24 Nov 2026): deploy.yml has always referenced apps/api/Dockerfile but the file was not in the repository. This one is modelled on the Kiorly Clinic
# image (migrate on boot, DB secret from Secrets Manager). BUILT AND BOOTED 27 Nov 2026 against a private Postgres (see Docs/DOCKER_AND_FRONTEND_BUILDS.md); still never deployed (no deploy until the founder says so).
# Build args (browser-side, baked into the patient SPA shell this image serves; see the doc): VITE_OIDC_AUTHORITY (the exact Passport issuer, https), VITE_OIDC_CLIENT_ID, VITE_MAP_PROVIDER.
FROM node:26-bookworm-slim AS deps
WORKDIR /repo
RUN apt-get update && apt-get install -y openssl ca-certificates && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/ops/package.json apps/ops/
COPY vendor ./vendor
RUN npm ci

FROM deps AS build
COPY apps/api ./apps/api
COPY apps/web ./apps/web
ENV DATABASE_URL="postgresql://build:build@127.0.0.1:5432/build?schema=public"
ARG VITE_OIDC_AUTHORITY=""
ARG VITE_OIDC_CLIENT_ID="kiorly-web"
ARG VITE_MAP_PROVIDER="mock"
ENV VITE_OIDC_AUTHORITY=$VITE_OIDC_AUTHORITY VITE_OIDC_CLIENT_ID=$VITE_OIDC_CLIENT_ID VITE_MAP_PROVIDER=$VITE_MAP_PROVIDER
RUN [ -n "$VITE_OIDC_AUTHORITY" ] || echo "WARNING: VITE_OIDC_AUTHORITY is empty: the patient SPA in this image cannot sign anyone in (pass --build-arg VITE_OIDC_AUTHORITY=https://<passport issuer>)"
# API (prisma generate + nest build), patient SPA (dist/), public site client + SSR bundle (dist-public/)
# The API compile type-checks the whole app against the compiled @kiorly/platform declarations; Node's default heap is too small for it (same limit as the typecheck script).
RUN NODE_OPTIONS=--max-old-space-size=6144 npm run build -w apps/api && npm run build:site -w apps/web

FROM node:26-bookworm-slim AS runner
WORKDIR /repo
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates clamav clamav-daemon clamav-freshclam \
 && rm -rf /var/lib/apt/lists/* \
 && mkdir -p /var/lib/clamav /var/log/clamav \
 && (freshclam --stdout || echo "WARNING: ClamAV signatures were not downloaded at build; the entrypoint retries and DAM scans stay fail-closed until clamd is ready") \
 && chown -R node:node /var/lib/clamav /var/log/clamav
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/ops/package.json apps/ops/
COPY vendor ./vendor
# runtime dependencies of the API only; the Prisma CLI runs `migrate deploy` on boot; the Secrets Manager client is used by the entrypoint only (never by src/)
RUN npm ci --omit=dev --workspace apps/api --include-workspace-root=false \
 && npm install -g prisma@7.10.1 \
 && npm install --no-save --no-package-lock @aws-sdk/client-secrets-manager@3
COPY apps/api/prisma ./apps/api/prisma
# R3: the repo CLI is `prisma7` (apps/api/prisma7.config.ts imports @prisma/prisma7/config). This image keeps its own isolated global `prisma@7.10.1` and its own `prisma.config.ts`, derived from the
# same file with only the config import swapped, so the boot-time `prisma migrate deploy` (docker-entrypoint.mjs) is unchanged.
COPY apps/api/prisma7.config.ts ./apps/api/prisma7.config.ts
RUN sed "s#@prisma/prisma7/config#prisma/config#" ./apps/api/prisma7.config.ts > ./apps/api/prisma.config.ts && rm ./apps/api/prisma7.config.ts && grep -q "from 'prisma/config'" ./apps/api/prisma.config.ts
COPY apps/api/docker-entrypoint.mjs ./apps/api/docker-entrypoint.mjs
COPY apps/api/boot-db-secret.mjs ./apps/api/boot-db-secret.mjs
COPY apps/api/entrypoint-role.mjs ./apps/api/entrypoint-role.mjs
COPY apps/api/docker-clamd.mjs ./apps/api/docker-clamd.mjs
COPY apps/api/env/channels ./apps/api/env/channels
# consumer-provided inputs of @kiorly/platform (model databases, module zones, service dependencies), read from <cwd>/boundaries/generated
COPY apps/api/boundaries/generated ./apps/api/boundaries/generated
COPY --from=build /repo/apps/api/dist ./apps/api/dist
# the patient SPA shell (fallback and flag-OFF response) and the public site: hydration assets (/_p/*) plus the self-contained SSR bundle
COPY --from=build /repo/apps/web/dist/index.html ./apps/web/dist/index.html
COPY --from=build /repo/apps/web/dist-public ./apps/web/dist-public

# Unprivileged runtime user (boot tested locally: migrate deploy + Nest start + live/ready 200 + container healthy as uid 1000).
RUN chown -R node:node /repo
ENV NODE_ENV=production
ENV SITE_ROLE=all
# R11-03: DAM scans use loopback clamd. Mock scanning is not the image default.
ENV CMS_DAM_MALWARE_MODE=clamav \
    CMS_DAM_CLAMD_HOST=127.0.0.1 \
    CMS_DAM_CLAMD_PORT=3310 \
    CMS_DAM_CLAMSCAN_BIN=clamscan
# SITE_ENVIRONMENT must be set explicitly to `production` for robots.txt and sitemaps to allow indexing (staging and unset block everything).
ENV SITE_SSR_BUNDLE=/repo/apps/web/dist-public/server/entry-server.cjs \
    SITE_PUBLIC_CLIENT_DIR=/repo/apps/web/dist-public/client \
    SITE_SPA_SHELL=/repo/apps/web/dist/index.html
WORKDIR /repo/apps/api
EXPOSE 4000
ENV PORT=4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4000)+'/api/v1/health/live').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
USER node
ENTRYPOINT ["node", "docker-entrypoint.mjs"]
