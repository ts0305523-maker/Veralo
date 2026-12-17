#!/usr/bin/env bash
set -euo pipefail

: "${STAGING_API_URL:?Set STAGING_API_URL to the staging Cloudflare API URL}"
: "${STAGING_BACKUP_INSTANCE:?Set STAGING_BACKUP_INSTANCE to the expected Daytona instance id}"
: "${STAGING_PRIMARY_INSTANCE:?Set STAGING_PRIMARY_INSTANCE to the expected Render instance id}"

case "$STAGING_API_URL" in
  https://*staging*|https://*.test*) ;;
  *)
    echo "Refusing to run: STAGING_API_URL must clearly identify a staging/test host." >&2
    exit 2
    ;;
esac

PASS=0
FAIL=0
check() {
  local name="$1"
  shift
  if "$@"; then
    echo "PASS: $name"
    PASS=$((PASS + 1))
  else
    echo "FAIL: $name"
    FAIL=$((FAIL + 1))
  fi
}

echo "STAGING ONLY. Stop the Render primary manually now, then press Enter."
read -r

headers="$(mktemp)"
body="$(mktemp)"
trap 'rm -f "$headers" "$body"' EXIT

code="$(curl --silent --show-error --max-time 20 -D "$headers" -o "$body" -w '%{http_code}' "$STAGING_API_URL/ready" || true)"
served="$(awk 'BEGIN{IGNORECASE=1} /^X-Served-By:/ {gsub("\r",""); print $2}' "$headers" | tail -n1)"
check "proxy serves a ready backend after primary stop" test "$code" = "200"
check "backup instance served the request" test "$served" = "$STAGING_BACKUP_INSTANCE"

if [[ -n "${STAGING_AUTH_COOKIE:-}" ]]; then
  auth_code="$(curl --silent --show-error --max-time 20 -o /dev/null -w '%{http_code}' \
    -H "Cookie: $STAGING_AUTH_COOKIE" "$STAGING_API_URL/api/auth/me" || true)"
  check "existing login session survives failover" test "$auth_code" = "200"
else
  echo "PARTIAL: STAGING_AUTH_COOKIE not supplied; session continuity was not checked."
fi

if [[ -n "${STAGING_IDEMPOTENCY_TEST_PATH:-}" && -n "${STAGING_IDEMPOTENCY_TEST_BODY:-}" && -n "${STAGING_AUTH_HEADER:-}" ]]; then
  key="failover-drill-$(date +%s)"
  first="$(curl --silent --show-error --max-time 20 -X POST \
    -H "$STAGING_AUTH_HEADER" -H "Content-Type: application/json" \
    -H "Idempotency-Key: $key" --data "$STAGING_IDEMPOTENCY_TEST_BODY" \
    "$STAGING_API_URL$STAGING_IDEMPOTENCY_TEST_PATH")"
  second="$(curl --silent --show-error --max-time 20 -X POST \
    -H "$STAGING_AUTH_HEADER" -H "Content-Type: application/json" \
    -H "Idempotency-Key: $key" --data "$STAGING_IDEMPOTENCY_TEST_BODY" \
    "$STAGING_API_URL$STAGING_IDEMPOTENCY_TEST_PATH")"
  check "same idempotency key returns the stored response" test "$first" = "$second"
else
  echo "PARTIAL: configure STAGING_IDEMPOTENCY_TEST_PATH, STAGING_IDEMPOTENCY_TEST_BODY and STAGING_AUTH_HEADER to test duplicate POST safety."
fi

echo "Check Render/Daytona advisory-lock logs and confirm no scheduled task ran twice."
echo "Restart the Render primary manually now, then press Enter."
read -r

primary_seen=0
for attempt in $(seq 1 12); do
  : > "$headers"
  curl --silent --show-error --max-time 20 -D "$headers" -o /dev/null "$STAGING_API_URL/ready" || true
  served="$(awk 'BEGIN{IGNORECASE=1} /^X-Served-By:/ {gsub("\r",""); print $2}' "$headers" | tail -n1)"
  if [[ "$served" = "$STAGING_PRIMARY_INSTANCE" ]]; then primary_seen=1; break; fi
  sleep 10
done
check "proxy fails back to primary after healthy probes" test "$primary_seen" -eq 1

echo "Result: $PASS passed, $FAIL failed."
[[ "$FAIL" -eq 0 ]]
