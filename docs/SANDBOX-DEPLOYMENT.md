# Daytona backup deployment

This guide is for the Round 3 Daytona backup target. The current management helper is in `infra/daytona/` and uses the official `@daytona/sdk` package. Install and run that helper with Node.js 22.4 or newer; the VERALO backend itself remains on the existing Node.js runtime.

## Important Daytona version notes

Daytona's current TypeScript SDK is the `@daytona/sdk` package. The current SDK exposes `daytona.create()`, `daytona.get()` and `daytona.list()`. Sandbox operations use methods such as `setAutostopInterval()`, `setAutoArchiveInterval()`, `setAutoDeleteInterval()`, `setTtl()`, `getPreviewLink()` and `process.executeCommand()`. Review the current docs before upgrading the helper:

- TypeScript SDK: https://www.daytona.io/docs/en/typescript-sdk/daytona/
- Daytona SDK sandbox reference: https://www.daytona.io/docs/en/typescript-sdk/sandbox/
- Preview URLs: https://www.daytona.io/docs/en/typescript-sdk/sandbox/
- Lifecycle settings: https://www.daytona.io/docs/en/typescript-sdk/sandbox/
- Pricing: https://www.daytona.io/pricing

The current SDK reference requires Node.js 22.4 or later and documents the official `@daytona/sdk` package. The management helper is deliberately separate from `backend/`, which uses the existing Node runtime.

## Owner inputs

- Daytona project API key with the minimum required sandbox permissions.
- Existing sandbox ID or the fixed sandbox name `veralo-api-backup`.
- Region, confirmed against the account's available regions.
- 4 CPU / 8 GiB RAM / 10 GiB disk target, subject to current Daytona class and project limits.
- A local `.env.daytona` file copied from `infra/daytona/.env.daytona.example`.
- Shared PostgreSQL and S3-compatible storage reachable from the sandbox over TLS.
- Same JWT, encryption, cookie, CORS and edge-lock secrets as Render.
- Cloudflare Worker configuration and alert webhook.

Never commit `.env.daytona`, API keys, preview tokens, database URLs, or provider credentials.

## Configure the sandbox

From `infra/daytona/`:

```bash
npm install
cp .env.daytona.example .env.daytona
# Fill the local secret file, then:
DAYTONA_API_KEY=... DAYTONA_SANDBOX_ID=... DAYTONA_ENV_FILE=.env.daytona node create-or-update-sandbox.js
```

The helper gets the sandbox by ID or the VERALO label/name, or creates one if none is found. It applies environment values, disables auto-stop and wall-clock TTL, sets the maximum auto-archive interval, disables auto-delete, keeps the preview private, adds VERALO labels, starts the sandbox if stopped, and prints its ID, preview URL and preview token. The current SDK's `autoArchiveInterval=0` means the maximum interval, not 'never archive'. Existing resource sizes are reported and must be checked against the target. Treat the preview token as a sandbox credential, not as a harmless URL parameter.

The helper reports the resource allocation it can read. If the existing sandbox differs from the target, it stops with an error; resize it in the Daytona dashboard and rerun the helper. It does not silently claim a resize succeeded.

## Bootstrap and start

Clone the same project release into the sandbox using the owner's authenticated Git configuration. Then run the bootstrap as root (or through the platform's supported privileged execution), followed by:

```bash
scripts/daytona/bootstrap.sh
scripts/daytona/start.sh
```

The bootstrap reads the shared package list at `infra/packages.txt`, which is also consumed by the backend Dockerfile. The Daytona process supervisor starts ClamAV, the API and the queue worker. The API starts with `INSTANCE_ROLE=backup`, `RUN_MIGRATIONS=false`, and `RUN_SCHEDULED_JOBS=false`.

Do not run Docker or Cloudflare Tunnel inside the Daytona sandbox as part of this design. The preview URL is the inbound route.

## Preview URL and security

Set the Cloudflare Worker variables:

- `BACKUP_ORIGIN`: the standard Daytona preview URL.
- `DAYTONA_PREVIEW_TOKEN`: the matching private-preview token.
- `EDGE_SHARED_SECRET`: same random secret as the two backends.
- `BACKUP_MODE`: `warm` for the default.

The Worker sends `x-daytona-preview-token` and `X-Edge-Secret`. Keep the preview private. Do not make it public unless `EDGE_LOCK=true` is enabled and verified on the backend, including direct-origin rejection tests.

A Daytona standard preview token is not interchangeable with a signed preview URL. The official SDK returns a private-preview token from `getPreviewLink()` and requires it in `X-Daytona-Preview-Token`. Re-fetch and update the Worker secret after a sandbox is recreated or if the token changes. Until token renewal is automated and tested, use warm standby.

## Egress checks

Run `scripts/daytona/egress-check.sh` from inside the sandbox. It performs TCP reachability checks for:

Required:
- PostgreSQL
- S3-compatible storage
- Stripe API host
- At least one configured AI provider host (`AI_PROVIDER_HOSTS`)

Optional:
- VIES and HMRC (if enabled)
- SMTP
- Phone verification
- CAPTCHA
- ClamAV signature updates
- Accounting provider hosts

The check is a network reachability probe, not an API authentication or end-to-end integration test. The supervisor refreshes the report every five minutes; `/ready` marks it down if the report is older than 15 minutes. `/ready` remains down if a required host fails. Add the actual enabled AI provider hostnames to `AI_PROVIDER_HOSTS`; do not put API keys in this variable.

If the account's network tier blocks required destinations, the backup is not production-ready. Move to a tier or network configuration that permits the required egress, or use an approved outbound proxy. Verify current Daytona pricing and network policy before choosing.

## Resource tuning

- `WORKER_CONCURRENCY=2`
- `DB_POOL_MAX=5`
- `NODE_OPTIONS=--max-old-space-size=1536`
- `OMP_THREAD_LIMIT=1`
- Clean temporary files after jobs.
- Keep the existing upload size caps.
- `/ready` marks disk degraded below 1.5 GiB free.

Measure the real disk budget after installing the selected Tesseract language packs, ClamAV signatures, Node dependencies, application code, logs and temp files. The 10 GiB disk is tight. Keep `OCR_LANGS` to languages the owner has activated. The following table is a measurement checklist, not claimed measurements:

| Disk consumer | Measured size after bootstrap |
|---|---:|
| Base OS and shared system packages | Pending |
| Selected Tesseract language data | Pending |
| ClamAV signatures | Pending |
| Node dependencies | Pending |
| Application and release files | Pending |
| Rotated logs | Pending |
| Temporary OCR / conversion files | Pending |
| Free operating reserve | Pending |

The worker refuses files larger than 1 GiB when free temporary disk falls below 1.5 GiB. OCR temporary directories are removed in a `finally` block after each document.

## Warm and cold mode

Warm standby is the default: the sandbox stays running and costs usage while running. The owner must check current Daytona prices for the selected resources before leaving it on continuously.

Cold mode stops the sandbox to reduce usage. The Worker can call a configured `DAYTONA_START_URL` and `DAYTONA_API_KEY`, then wait for `/ready`; set the URL from the current official API docs rather than guessing it. Cold mode is **PARTIAL** in this delivery: startup, preview-token renewal after a stop/start, and measured cold-start timing still need an end-to-end staging test.

## Deployment automation

`.github/workflows/deploy-backup.yml` is a manual/release-tag workflow. It triggers the primary first, waits for `/ready` to report the exact release commit, then updates the Daytona sandbox and checks that the backup reports the same commit. Git access inside the sandbox must already be configured safely (for example with a read-only deploy key); do not embed a repository token in shell command strings or logs.
