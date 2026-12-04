# ------------------------------------------------------------------------------------------

FROM node:24-slim AS base
WORKDIR /app
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
# Copy dependency-related file
COPY package.json .
COPY pnpm-lock.yaml .

RUN corepack enable
RUN corepack install --global pnpm@10.34.1

# ------------------------------------------------------------------------------------------

FROM base AS deps
# Install only prod deps
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --prod --frozen-lockfile

# ------------------------------------------------------------------------------------------

FROM deps AS builder
# The build id the app shows (`server/src/buildInfo.ts`): `.dockerignore` keeps `.git` out, so the
# README's `docker build` command passes the commit, its date, and whether the checkout had changes.
# Without them the build id is unknown.
ARG RISU_BUILD_COMMIT=""
ARG RISU_BUILD_DATE=""
ARG RISU_BUILD_DIRTY=""
COPY . .
# Install including dev deps
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm build

# ------------------------------------------------------------------------------------------

FROM base AS runtime
WORKDIR /app

COPY package.json .
COPY --from=deps /app/node_modules /app/node_modules
COPY --from=builder /app/server ./server
COPY --from=builder /app/shared ./shared
COPY --from=builder /app/dist ./dist
# The server reads the app version from it (CBS `{{appver}}` in server-side scripts).
COPY --from=builder /app/version.json ./version.json

ENV NODE_ENV=production
EXPOSE 6001

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 6001) + '/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

# Node runs as PID 1 (not through pnpm) so SIGTERM reaches its graceful shutdown, which lets a
# running snapshot or archive import, and a restore or upstream import past its install check, finish
# before the resource database closes (a restore or upstream import before its install is aborted).
CMD ["node", "server/src/main.ts"]

# ------------------------------------------------------------------------------------------
