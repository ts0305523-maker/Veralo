# VERALO v4.0 - High availability and failover

Status: implementation scaffold added in Round 3. Production failover is **not verified** until the owner configures both origins, completes the staging drill, and confirms the health checks stay green.

## Architecture

The browser uses one API address:

`https://api.<your-domain>`

Cloudflare Worker routes that address to:

- Primary: Render Docker service.
- Backup: Daytona sandbox preview URL.
- Shared services: one PostgreSQL database and one S3-compatible object store.

Both application instances must run the same release and share the same security configuration. The backend role is environment-driven; do not maintain two code branches. The API listens before database initialization completes, then retries migrations or schema checks with exponential backoff; `/health` remains a liveness check while `/ready` stays down until dependencies are available.

## What this protects

The proxy can route around one application-server crash, failed deployment, or backend outage.

It does **not** protect against:

- PostgreSQL outage or data loss. Both application servers use the same database.
- Object-storage outage or data loss. Both application servers use the same bucket.
- Cloudflare outage or a broken Worker deployment.
- GitHub Pages outage for the static frontend.
- A backup that is stopped, missing dependencies, blocked by Daytona egress policy, or running incompatible code.

The database and object store remain single points of failure. Managed PostgreSQL HA, a promotable standby, and point-in-time recovery are outside this Round 3 implementation. The existing backup and restore-test scripts remain necessary.

## Failover behaviour

- `/health` is liveness only and stays cheap.
- `/ready` checks database connectivity, schema compatibility, storage, queue access, Daytona egress (backup only), disk, and ClamAV as an optional component.
- ClamAV failure marks upload routes unavailable and the instance degraded; it does not by itself make the whole API down. The proxy may route to a degraded instance because its required components remain available.
- The Worker checks primary health with a 10-second state window.
- If primary is down and backup is ready, traffic is sent to backup.
- Fail-back requires three successful primary probes.
- If neither backend is ready, the Worker returns JSON 503 with `Retry-After`.
- `X-Served-By` reports the responding instance.

Requests already in flight when an instance dies may fail once. The browser retry wrapper must not blindly retry unsafe requests. Large request bodies over 1 MiB are not replayed by the Worker.

## Idempotency and shared state

The `Idempotency-Key` middleware stores the request hash and response for 24 hours for the listed unsafe operations. Reusing the same key with a different body returns 422. The frontend must reuse the same key for the same retry attempt.

CSRF remains stateless double-submit validation: the cookie and header are compared on every instance. Sensitive login, share-link and client-upload-link rate limits use PostgreSQL so a backend switch does not reset the counters. PostgreSQL sessions carry the instance ID as `application_name`; the Round 3 connector audit events include it in their evidence.

The queue uses PostgreSQL `FOR UPDATE SKIP LOCKED` and visibility-timeout recovery. Scheduled scripts use PostgreSQL advisory locks through `scripts/run-locked.js`; only one instance should execute a given scheduled task.

## Database connection budget

`DB_POOL_MAX` is per application process. Keep the sum of all concurrently running API, worker, cron, and administrative pools below the database provider's connection cap, leaving capacity for migrations and operations.

Current defaults: Render API 10, Render worker 3, Daytona API 5, Daytona worker 2, and each of the 8 Render cron services has a one-connection pool. Each locked cron has a parent lock process and a child script, so the conservative worst-case budget is 10 + 3 + 5 + 2 + (8 × 2) = 36 PostgreSQL connections, before migrations or owner probes. Cron schedules are staggered, so normal peak usage should be lower, but verify the actual database connection cap and reduce pools or upgrade the database tier if it cannot support the conservative budget. Do not assume the Render `basic-256mb` database supports it. Do not copy these numbers into a small database without checking its maximum connections.

## Deployment and release order

1. Deploy the additive migration and new code to the primary.
2. Confirm primary `/ready` reports the expected schema and release.
3. Deploy the exact same release to Daytona.
4. Confirm backup `/ready` is green, including egress.
5. Confirm both instances use the same `JWT_SECRET`, `ENCRYPTION_KEY`, cookie domain, CORS origins, database and storage settings.
6. Enable `EDGE_LOCK` on both only after the Cloudflare Worker is deployed and has the matching `EDGE_SHARED_SECRET`.
7. Run `scripts/failover-drill.sh` against staging.
8. Check the owner dashboard's Backends card and verify release versions match.

Migrations are expand-then-contract and additive. Deploy the primary first, then the backup. Never let the backup run migrations.

## Operational runbook

### Primary unavailable

The Worker should switch to a ready backup automatically. Check the owner dashboard and Cloudflare alert. Do not manually change frontend API URLs.

### Both application servers unavailable

Start a third compatible backend with the same environment variables and release. Point the Worker origin at the new ready instance. Do not create a new database or bucket for a routine app-server outage.

### Database unavailable

Check the database provider status. Use the existing encrypted backup and restore-test procedure to restore into a new database. Update `DATABASE_URL` on both instances, verify `/ready`, then restore normal routing. A second backend does not make the database redundant.

### Bad deployment

Roll back the failing instance to the previous image/tag. Keep the other instance on the last known-good version. Avoid a database schema contraction until both instances run code that no longer needs the old schema.

### Secret rotation

Use the existing key-id support for encrypted credentials. Rotate shared secrets on both backends and the Worker in a coordinated order. Do not rotate `JWT_SECRET` or `ENCRYPTION_KEY` casually; plan session and encrypted-data consequences.

## Honest limits

- Expected health-state detection delay is up to about 10 seconds, plus origin connection time.
- The proxy itself is a dependency.
- Database and object storage are shared single points of failure.
- Backup egress must pass from inside Daytona; a green primary does not prove backup egress.
- The backup may use fewer OCR languages and has `RESEARCH_ENABLED=false`.
- A Daytona preview token may need renewal after expiry or sandbox restart. Until renewal is automated and tested, warm standby is the supported default.
- Cold standby startup time is not measured yet.
- Production availability has not been demonstrated by this code delivery.
