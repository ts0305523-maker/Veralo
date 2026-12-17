#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
PROJECT_DIR="${PROJECT_DIR:-$ROOT_DIR}"
export PROJECT_DIR
export NODE_ENV="${NODE_ENV:-production}"
export INSTANCE_ROLE=backup
export RUN_MIGRATIONS=false
export RUN_SCHEDULED_JOBS=false
export DB_POOL_MAX="${DB_POOL_MAX:-5}"
export WORKER_DB_POOL_MAX="${WORKER_DB_POOL_MAX:-2}"
export WORKER_CONCURRENCY="${WORKER_CONCURRENCY:-2}"
export OMP_THREAD_LIMIT=1
export NODE_OPTIONS="${NODE_OPTIONS:---max-old-space-size=1536}"
export TMP_DIR="${TMP_DIR:-/tmp/veralo}"
export EGRESS_STATUS_FILE="${EGRESS_STATUS_FILE:-/tmp/veralo-egress.json}"
export WORKER_ENABLED="${WORKER_ENABLED:-true}"

mkdir -p "$TMP_DIR" /var/log/veralo
find "$TMP_DIR" -mindepth 1 -maxdepth 1 -type f -mmin +60 -delete || true

"$ROOT_DIR/scripts/daytona/egress-check.sh" || {
  echo "Required egress checks failed. The backup must not receive production traffic." >&2
  exit 1
}

if command -v freshclam >/dev/null 2>&1; then
  freshclam || echo "WARNING: freshclam failed; ClamAV signatures may be stale." >&2
fi

if ! command -v supervisord >/dev/null 2>&1; then
  echo "supervisord is missing. Run scripts/daytona/bootstrap.sh first." >&2
  exit 1
fi

exec supervisord -c "$ROOT_DIR/scripts/daytona/supervisord.conf"
