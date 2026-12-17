#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
while true; do
  "$ROOT_DIR/scripts/daytona/egress-check.sh" || true
  sleep 300
done
