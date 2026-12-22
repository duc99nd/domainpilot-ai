# syntax=docker/dockerfile:1
# One image with two processes: Next.js on $PORT, the API on loopback. See docs/deployment.md.
FROM node:24.21.0-bookworm-slim AS build
# The same version as "packageManager" in package.json. The last setting keeps the installer of
# the optional embedding runtime from downloading several hundred megabytes for graphics cards.
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true NEXT_TELEMETRY_DISABLED=1 TURBO_TELEMETRY_DISABLED=1 \
    ONNXRUNTIME_NODE_INSTALL=skip
RUN corepack enable && corepack install --global pnpm@12.30.1
WORKDIR /repo
# Dependencies first, so a change of the code does not download them again.
COPY pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm fetch
COPY . .
RUN pnpm install --offline --frozen-lockfile
# No database and no key is needed to build, and none is passed in. The address of the API is
# fixed here, because Next.js writes the rewrite rule into the build.
RUN NEXT_OUTPUT=standalone API_ORIGIN=http://127.0.0.1:4000 LLM_PROVIDER=mock \
    pnpm exec turbo run build --output-logs=errors-only
# The library that resizes images: unused, because next.config.ts turns that off.
RUN find apps/web/.next/standalone \( -name 'sharp*' -o -name '@img*' \) -prune -exec rm -rf {} +

# The API with its production dependencies, exactly as in the lockfile. Optional ones are left
# out: they are the runtime of the local embedding model, which keyword search does not use.
RUN mkdir -p /out/api \
 && cp --parents package.json pnpm-lock.yaml pnpm-workspace.yaml evaluations/package.json \
       apps/*/package.json packages/*/package.json /out/api \
 && cp -r --parents apps/api/dist packages/*/dist /out/api \
 && cd /out/api \
 && pnpm --filter '@careguide/api...' install --prod --no-optional --offline --frozen-lockfile \
 && rm -rf evaluations apps/web pnpm-lock.yaml pnpm-workspace.yaml \
 && find . -type f \( -name '*.map' -o -name '*.d.ts' -o -name '*.d.cts' -o -name '*.d.mts' \
      -o -iname 'readme*' -o -iname 'changelog*' \) -delete

FROM node:24.21.0-bookworm-slim AS runtime
RUN apt-get update && apt-get install -y --no-install-recommends tini \
 && rm -rf /var/lib/apt/lists/* /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx \
           /usr/local/bin/corepack /opt/yarn*
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 \
    LLM_PROVIDER=mock LLM_MAX_RETRIES=0 EMBEDDING_PROVIDER=none RETRIEVAL_MODE=lexical \
    ALLOW_FAILURE_SIMULATION=false AI_SPONSORED_ENABLED=false AI_BYOK_ENABLED=false
COPY --from=build /out/api ./api
COPY --from=build /repo/apps/web/.next/standalone ./web
COPY --from=build /repo/apps/web/.next/static ./web/apps/web/.next/static
COPY scripts/start-production.mjs ./start.mjs
USER node
EXPOSE 10000
# tini collects orphaned processes and passes signals on to the supervisor.
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "start.mjs"]
