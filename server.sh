#!/usr/bin/env sh
set -eu

pnpm install
pnpm run build

# Optional runtime flags. These can be overridden when invoking the script.
#
# Server runtime:
# NODE_ENV selects production behavior for Node dependencies and middleware.
# PORT controls which port the self-hosted server listens on.
# export NODE_ENV="${NODE_ENV:-production}"
# export PORT="${PORT:-6001}"

# Reverse proxy support:
# Enable this only when running behind a trusted reverse proxy such as 
# Nginx, Caddy, Cloudflare Tunnel, or a managed platform that forwards client IPs.
# export TRUST_PROXY="${TRUST_PROXY:-1}"

# Console detail: error, warn, info (default), or debug (adds each page load's address, failed logins,
# and trigger console output).
# export RISU_LOG_LEVEL="${RISU_LOG_LEVEL:-info}"

# `./server.sh --local-only` lets only this computer connect (it listens on 127.0.0.1).
if [ "${1:-}" = "--local-only" ]; then
    pnpm run server:local-only
else
    pnpm run server
fi
