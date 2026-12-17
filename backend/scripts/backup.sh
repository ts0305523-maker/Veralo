#!/usr/bin/env bash
set -euo pipefail
: "${DATABASE_URL:?DATABASE_URL required}"
: "${BACKUP_ENCRYPTION_KEY:?BACKUP_ENCRYPTION_KEY required}"
: "${BACKUP_S3_BUCKET:?BACKUP_S3_BUCKET required}"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
pg_dump --format=custom --no-owner --no-acl --file "$work/db.dump" "$DATABASE_URL"
printf '%s' "$BACKUP_ENCRYPTION_KEY" | gpg --batch --yes --pinentry-mode loopback --passphrase-fd 0 --symmetric --cipher-algo AES256 --output "$work/db.dump.gpg" "$work/db.dump"
node scripts/upload-backup.js "$work/db.dump.gpg"
