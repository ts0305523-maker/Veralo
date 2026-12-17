# VERALO API failover Worker

The frontend uses one API origin: `https://api.<your-domain>`. Point that hostname at this Worker.
The Worker sends traffic to the primary Render service and, when needed, the Daytona preview origin.

## Required Worker variables / secrets

- `PRIMARY_ORIGIN`: Render service origin, without a path.
- `BACKUP_ORIGIN`: Daytona preview origin, without a path.
- `EDGE_SHARED_SECRET`: random value of at least 32 characters, identical on both backends.
- `DAYTONA_PREVIEW_TOKEN`: only if the preview URL is private.
- `BACKUP_MODE`: `warm` (default) or `cold`.
- `ALERT_WEBHOOK_URL`: optional alert webhook.
- `ORIGIN_TIMEOUT_MS`: optional request timeout.

Cold mode additionally requires `DAYTONA_API_KEY`, `DAYTONA_SANDBOX_ID`, and `DAYTONA_START_URL`.
`DAYTONA_START_URL` must be set from the current Daytona API documentation for the owner's account.
This repository intentionally does not guess an undocumented Daytona endpoint.

## Routing behaviour

- Primary health is probed through `/ready`; cached state is refreshed every 10 seconds.
- Primary failure moves traffic to a healthy backup.
- Fail-back requires three consecutive successful primary probes.
- GET/HEAD/OPTIONS can retry on network failure or 502/503/504.
- Unsafe methods retry only on a connection failure before a response, a 502/503/504 platform response,
  or a timeout when an `Idempotency-Key` is present. Application 500s and 4xx responses are not retried.
- Request bodies are replayed only when `Content-Length` is known and at most 1 MiB.
- API responses are never cached. `X-Served-By` is added for diagnostics.
- The scheduled heartbeat checks the backup every five minutes and attempts a configured cold start.

## Deployment

1. Deploy this Worker from `infra/failover-proxy`.
2. Add the secrets and variables above in Cloudflare.
3. Route `api.<your-domain>/*` to this Worker.
4. Configure both backend origins with `EDGE_LOCK=true`, `EDGE_SHARED_SECRET`, and identical cookie/CORS settings.
5. Keep the direct origins private where the platform supports it.
6. Run the staging failover drill before production and weekly thereafter.

The Worker does not make the shared PostgreSQL database or object store highly available. They remain single
points of failure and need independent backups / database HA planning.
