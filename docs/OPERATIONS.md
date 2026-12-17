# Operations

## Deployment model

- Frontend: static HTML/CSS/JS hosted on GitHub Pages.
- Backend: Docker-based Node/Express web service on Render.
- Worker: separate Render worker using `node src/worker.js`.
- Database: managed PostgreSQL with certificate verification enabled.
- Malware scanning: private ClamAV service; signatures must refresh daily.
- Documents: S3-compatible object storage. Use a separate bucket for backups.
- Queue: PostgreSQL `processing_jobs` with `FOR UPDATE SKIP LOCKED`; Redis is intentionally not required for the initial Render deployment.

The `render.yaml` blueprint is a deployment template. Validate it in a staging Render workspace before using it in production. It contains environment-variable names only; secrets must be entered through Render's secret environment settings.

## Required configuration

See `backend/.env.example`. Obtain credentials from the selected provider, not from source control. At minimum configure PostgreSQL, exact frontend/API origins, JWT and encryption secrets, S3 document and backup buckets, ClamAV, SMTP, phone verification, Stripe, and the AI providers actually enabled. Do not mark an integration Operational until its health probe succeeds.

Production requires `S3_ENDPOINT` to use HTTPS. Use a separate backup bucket/account with restricted credentials. Keep ClamAV private and refresh signatures daily. Do not process a file while malware scanning is unavailable.

## Migrations

Migrations are additive. Never edit migrations `001`–`011`; new changes use the next numbered migration. Back up the database before applying migrations. Run the migration process in staging first and verify idempotency against both an empty test database and a representative v3.1 database.

## Backup and restore

- `backend/scripts/backup.sh` creates a PostgreSQL dump and encrypts it using the configured backup key before upload.
- `backend/scripts/backup-objects.sh` copies object data to the separate backup destination.
- `backend/scripts/restore-test.sh` downloads/decrypts a backup, restores it into `RESTORE_TEST_DATABASE_URL`, runs sanity checks and records the result.
- Schedule the database backup daily, object backup after it, and restore test weekly.
- The owner dashboard and `/ready` must be checked for last backup age and last restore-test result.

These scripts are present but have not been run with real provider credentials in this delivery. A configured schedule is not evidence that a backup or restore succeeded.

## Key rotation

Use `backend/scripts/rotate-encryption-key.js` only after a fixture-database rehearsal. Keep both old and new key material available during the controlled rotation. Verify every encrypted provider key, connector credential, OAuth token and phone/bank field can be decrypted before committing the new state. Record the rotation in the audit trail. Rotating `JWT_SECRET` invalidates sessions; communicate that users must sign in again. Do not run rotation for the first time on production.

## Health and incident response

- `/health` is a liveness endpoint.
- `/ready` should report database, storage, queue, ClamAV and backup readiness.
- Review structured logs, request IDs, queue failures, provider capacity alerts and audit events.
- For a suspected compromise: disable affected credentials, revoke sessions/tokens, suspend impacted connectors, preserve audit evidence, assess affected workspaces, notify counsel and follow the approved incident plan.

## v3.1 rollback

The v3.1 rollback has not been rehearsed. Preserve the v3.1 source/image and tag it `v3.1-rollback` before the first production release. The safe fallback is to stop workers, restore the pre-v4 database backup to a separate database, restore paired object storage if required, deploy v3.1 and verify reads/exports before reopening service. Do not assume v3.1 can safely use every v4 schema change without a rehearsal.

## Staging checklist

Use a separate Render service, separate Postgres database, separate object-storage bucket, Stripe test mode, non-production email/phone credentials and test AI keys. Run migrations, full tests, link checker, dependency audit, Docker build, tenant-isolation suite, upload security suite, Stripe webhook fixtures, backup/restore and smoke tests before production.

## Country research and reviewers

Country rules must cite official sources and pass all gates before Tier 2. Tier 3 requires the reviewer workflow. If source freshness expires or a critical conflict appears, downgrade/suspend according to the country-engine process. Do not hand-author country values and label them source-verified.

## Owner-only dependencies

Production accounts/credentials, DNS and email authentication records, Stripe registration details, phone provider account, AI provider limits, approved trusted-source registry, reviewer contacts, legal wording, accountant review and independent penetration testing must be supplied by the owner. See `V4-RELEASE-NOTES.md`.


## Round 3 dual-backend operations

- The frontend must use only `https://api.<your-domain>` through the Cloudflare Worker.
- Do not enable `EDGE_LOCK` until the Worker is deployed and both origins have the same `EDGE_SHARED_SECRET`.
- Render is the primary and is the only migration/scheduled-job runner.
- Daytona is the backup: `RUN_MIGRATIONS=false`, `RUN_SCHEDULED_JOBS=false`, `DB_POOL_MAX=5`, worker pool 2, `RESEARCH_ENABLED=false`.
- Check `/ready` on both origins, including Daytona egress, before enabling failover.
- Run the staging drill in `scripts/failover-drill.sh` after each infrastructure change and weekly before launch.
- See `docs/HIGH-AVAILABILITY.md`, `docs/SANDBOX-DEPLOYMENT.md`, and `docs/ENV-VARIABLES.md` for the detailed runbook.
