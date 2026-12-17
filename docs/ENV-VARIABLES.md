# Environment variables

All secrets are supplied through Render, Daytona, GitHub Actions, or Cloudflare secret stores. Never commit actual values.

## Both application instances

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | Shared PostgreSQL connection string; TLS verification required in production. |
| `JWT_SECRET` | Identical signing secret on both instances. |
| `ENCRYPTION_KEY` | Identical 64-hex-character encryption key on both instances. |
| `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `S3_REGION` | Shared object storage. |
| `COOKIE_DOMAIN` | Parent domain for session cookies, e.g. `.your-domain.example`. |
| `FRONTEND_ORIGIN`, `CORS_ORIGINS` | Same allowed browser origins on both instances. |
| `EDGE_LOCK` | Enable only after Cloudflare Worker is deployed and tested. |
| `EDGE_SHARED_SECRET` | Same random secret on both backends and the Worker. |
| `INSTANCE_ID` | Unique short name for this instance. Required in production. |
| `INSTANCE_ROLE` | `primary` or `backup`. |
| `APP_VERSION` | Release tag or Git SHA. |
| `API_PUBLIC_ORIGIN` | The single public API origin, `https://api.<your-domain>`. |
| `DATABASE_SSL_REJECT_UNAUTHORIZED` | Must be `true` for the shared production database. |
| `RUN_MIGRATIONS` | Primary only. Backup must use `false`. |
| `RUN_SCHEDULED_JOBS` | Primary only. Backup must use `false`. |
| `DB_POOL_MAX` | Maximum Postgres pool connections for this process. |
| `DB_STATEMENT_TIMEOUT_MS` | Per-statement timeout, default 30000 ms. |
| `DB_QUERY_TIMEOUT_MS` | Client query timeout, default 35000 ms. |
| `DB_IDLE_TRANSACTION_TIMEOUT_MS` | Idle transaction timeout, default 60000 ms. |
| `WORKER_ENABLED` | Whether the queue worker runs in this deployment. |
| `WORKER_DB_POOL_MAX` | Smaller independent pool for the worker process. |
| `WORKER_CONCURRENCY` | Concurrent queue jobs for this worker process. |
| `PRIMARY_URL`, `BACKUP_URL` | Owner dashboard probe targets. |
| `DAYTONA_PREVIEW_TOKEN` | Private Daytona preview token used by the owner dashboard probe; keep it secret and update it if the preview token changes. |

## Daytona backup

| Variable | Purpose |
|---|---|
| `WORKER_CONCURRENCY` | Default 2. |
| `NODE_OPTIONS` | Default heap cap `--max-old-space-size=1536`. |
| `OMP_THREAD_LIMIT` | Default 1 for OCR. |
| `RESEARCH_ENABLED` | `false` on backup. |
| `OCR_LANGS` | Only language packs installed on the backup. |
| `EGRESS_STATUS_FILE` | Path to the generated egress report. |
| `AI_PROVIDER_HOSTS` | Comma-separated host URLs for at least one enabled AI provider. |
| `EGRESS_MAX_AGE_SECONDS` | Maximum age of the egress report; default 900 seconds. |
| `STRIPE_API_BASE_URL`, `EMAIL_API_BASE_URL`, `PHONE_VERIFY_API_BASE_URL`, `CAPTCHA_API_BASE_URL` | Optional external service hosts to include in the backup egress check. |
| `VIES_URL`, `HMRC_API_BASE_URL`, `ACCOUNTING_PROVIDER_HOSTS` | Optional validation and enabled accounting-provider hosts to check. |
| `TMP_DIR` | Temporary processing directory. |

## Cloudflare Worker secrets and variables

`PRIMARY_ORIGIN`, `BACKUP_ORIGIN`, `EDGE_SHARED_SECRET`, `DAYTONA_PREVIEW_TOKEN`, `ALERT_WEBHOOK_URL`, `BACKUP_MODE`, `ORIGIN_TIMEOUT_MS`. Cold mode additionally needs `DAYTONA_API_KEY`, `DAYTONA_SANDBOX_ID`, and a verified `DAYTONA_START_URL`.

## Render

The API and worker use Render's per-instance `RENDER_INSTANCE_ID` as their unique instance ID. If that platform variable is unavailable for a service, set a unique `INSTANCE_ID` explicitly. Render sets `INSTANCE_ROLE=primary`, `RUN_MIGRATIONS=true`, and `RUN_SCHEDULED_JOBS=true`. Set `EDGE_LOCK=true` only when the Worker is ready.

## GitHub Actions deployment inputs

- Secrets: `RENDER_DEPLOY_HOOK`, `DAYTONA_API_KEY`, `DAYTONA_SANDBOX_ID`, and `DEPLOY_GIT_TOKEN` (optional; use a narrowly scoped repository-read token if the code repository is separate). The workflow falls back to the current repository's `github.token`.
- Variables: `PRIMARY_URL`, `DEPLOY_REPOSITORY_URL` (tokenless HTTPS URL), and `DAYTONA_DEPLOY_PATH`.
- The release tag must identify the exact commit deployed to both instances.
