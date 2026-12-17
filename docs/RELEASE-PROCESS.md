# Release process

## Environments

- **Local:** Docker Compose, isolated development database, MinIO and a test ClamAV daemon.
- **Staging:** separate Render web/worker/ClamAV services, separate PostgreSQL database and object-storage bucket, Stripe test mode, test phone/email provider credentials, non-production AI keys and a staging frontend origin.
- **Production:** separate Render services/database/buckets, production provider credentials, verified custom domains and alert destinations. Never reuse staging secrets.

## Before release

1. Review the release notes and every PARTIAL/NOT DONE item. Do not advertise disabled or stubbed features.
2. Confirm the branch is reviewed. Preserve the v3.1 source/tag as `v3.1-rollback` before the first production deployment.
3. Generate and commit `backend/package-lock.json`. Run `npm ci`, lint, the full PostgreSQL-backed test suite, link checker, migration idempotency checks, `npm audit --audit-level=high`, CodeQL and Docker build/scan.
4. Run all additive migrations on staging. Confirm they can be applied twice and against a representative v3.1 database.
5. Test tenant isolation, role restrictions, upload malware handling, scanned PDF OCR, queue retry/recovery, signed downloads, quota boundaries, Stripe test webhooks and provider failure states.
6. Verify all external dependencies with real test credentials. A configured integration is not Operational until its health probe succeeds.
7. Run a complete database and object-storage backup, then restore into a scratch/staging database and verify the report.
8. Verify the v3.1 rollback procedure in staging. Do not assume additive migrations alone prove rollback safety.

## Production deployment

1. Announce maintenance window and freeze risky schema changes.
2. **Take a fresh database and object-storage backup first.** Confirm the backup object exists and record its hash/size.
3. Deploy the reviewed Docker image to the worker and web services. Confirm ClamAV is healthy and signatures are current.
4. Apply migrations under the migration lock. Check migration logs and row counts.
5. Smoke-test `/health`, `/ready`, login, upload, OCR, validation, document download, billing webhook signature handling and owner dashboard.
6. Check queue depth, error rate, storage health, provider limits and audit events. Confirm government e-invoicing remains disabled.
7. Publish release notes only after CI and smoke tests pass. Keep unresolved features disabled and absent from launch pricing.

## Rollback

1. Stop background workers and pause cron jobs to prevent writes during rollback.
2. Redeploy the preserved v3.1 code/image. Do not delete additive v4 tables/columns during an incident.
3. If v3.1 cannot safely use the migrated schema, restore the pre-release database backup to a separate database and point the v3.1 service at it. Restore object storage from the paired backup if necessary.
4. Verify login, tenant access, invoice/document reads, exports and audit trail. Record the decision, backup IDs and results.
5. Reconcile any writes made after the backup before reopening service. Do not silently discard issued invoices or customer uploads.

## Current verification status

The rollback rehearsal, staging deploy, production smoke test and restore test have not been performed for this delivery. Treat them as release blockers.


## Round 3: dual-backend release order

- Apply additive migrations on the primary only.
- Wait for primary `/ready` and schema compatibility.
- Deploy the same image/tag to Daytona with `RUN_MIGRATIONS=false`.
- Keep the backup's scheduled jobs disabled; Render cron jobs use PostgreSQL advisory locks.
- Verify identical shared secrets, database, storage, cookie domain and CORS settings.
- Enable edge lock only after the Cloudflare Worker is configured.
- Run the staging failover drill and confirm existing sessions survive.
- Do not contract or remove old schema until both instances run code that no longer needs it.

Round 3 Docker builds use the repository root as the build context so `backend/Dockerfile` and `scripts/daytona/bootstrap.sh` consume the same `infra/packages.txt`. Build with `docker build -f backend/Dockerfile .`; the separate ClamAV image continues to use `backend` as its context. Deploy the primary first, then the matching Daytona release, and compare `/ready` version values before routing traffic.
