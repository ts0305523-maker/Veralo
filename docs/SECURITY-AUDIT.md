# Security audit status

Prepared 2026-12-15. This is a code-review status note, not an independent security audit.

## Improvements present in the repository

- Authentication middleware, role checks and email-verification middleware exist.
- Cookie-auth and CSRF middleware are present.
- Server-side request validation and route rate-limiting are used in several route families.
- S3 object-storage helpers use server-generated object keys and short-lived signed URLs.
- ClamAV integration and an ingestion service exist.
- Encryption helpers, audit-event tables and a key-rotation script exist.
- A tenant-isolation test now creates two users and two workspaces in PostgreSQL.
- GitHub Actions CI, CodeQL and Dependabot workflow definitions have been added.

## Open risks / not yet verified

- The test suite did not pass in this build environment; dependencies were not installed and the real PostgreSQL test was skipped.
- `package-lock.json` is missing. Dependency installation is not reproducible until a lockfile is committed.
- Complete organisation/workspace role enforcement is not implemented across every route.
- Quota enforcement is not complete across all meters or pooled organisations.
- Upload security still needs plan-size enforcement, complete file-signature checks, decompression-bomb tests, metadata-strip verification, fail-closed retry handling and quarantine lifecycle tests.
- Queue workers do not yet implement every declared job type or prove crash recovery/dead-letter semantics.
- CSP must be checked against the exact deployed origins; static-page policies and inline styles need a full audit.
- Provider credentials, object storage, ClamAV signatures, backup destinations and alert endpoints have not been provisioned or tested.
- Key rotation has not been run against a fixture database covering every encrypted field.
- No independent penetration test or DAST run has been completed.

## Required before production

1. Green CI with PostgreSQL, migration idempotency and tenant/role route tests.
2. `npm ci` from a committed lockfile and dependency audit with no unresolved high/critical issue.
3. Upload threat tests including EICAR, spoofed file signatures, large images/PDF pages, archive/decompression limits and ClamAV outage.
4. Confirm cookie domain, SameSite, CSRF, CORS, CSP, HSTS and exact `connect-src` for the real domains.
5. Verify key rotation, encrypted backups, restore, secret scanning and incident response.
6. Independent penetration test and remediation sign-off.

No certification, legal sign-off, penetration-test pass or authority approval is claimed.
