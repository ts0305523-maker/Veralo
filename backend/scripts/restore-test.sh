#!/usr/bin/env bash
set -euo pipefail
: "${RESTORE_TEST_DATABASE_URL:?Set a separate scratch database URL}"
: "${DATABASE_URL:?DATABASE_URL required for safety comparison}"
: "${BACKUP_ENCRYPTION_KEY:?BACKUP_ENCRYPTION_KEY required}"
if [[ "$RESTORE_TEST_DATABASE_URL" == "$DATABASE_URL" ]]; then echo '{"status":"failed","reason":"Scratch database must not equal production database"}'; exit 2; fi
work="$(mktemp -d)"; trap 'rm -rf "$work"' EXIT
node scripts/download-latest-backup.js > "$work/download.json"
cp /tmp/veralo-latest.dump.gpg "$work/backup.gpg"
printf '%s' "$BACKUP_ENCRYPTION_KEY" | gpg --batch --yes --pinentry-mode loopback --passphrase-fd 0 --decrypt --output "$work/restore.dump" "$work/backup.gpg"
pg_restore --clean --if-exists --no-owner --no-acl --dbname "$RESTORE_TEST_DATABASE_URL" "$work/restore.dump"
rows="$(psql "$RESTORE_TEST_DATABASE_URL" -Atc "SELECT (SELECT COUNT(*) FROM users)||':'||(SELECT COUNT(*) FROM workspaces)||':'||(SELECT COUNT(*) FROM schema_migrations)")"
[[ -n "$rows" ]]
printf '{"status":"passed","sanity_counts":"%s","backup":%s}\n' "$rows" "$(cat "$work/download.json")" > "$work/result.json"
node scripts/record-restore-result.js "$work/result.json"
cat "$work/result.json"
