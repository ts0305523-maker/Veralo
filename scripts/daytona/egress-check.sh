#!/usr/bin/env bash
set -euo pipefail
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
export EGRESS_STATUS_FILE="${EGRESS_STATUS_FILE:-/tmp/veralo-egress.json}"
node "$ROOT_DIR/scripts/daytona/egress-check.js"
