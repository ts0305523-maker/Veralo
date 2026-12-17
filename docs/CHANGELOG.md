# Changelog

## v4.0 implementation update — 2026-12-15

- Added missing linked static pages: settings, workspaces, signup, terms, reset-password, verify-email and validation-lab.
- Added a local HTML link checker and wired it into the CI workflow.
- Added a real PostgreSQL two-user/two-workspace tenant-isolation test in place of the previous middleware-existence placeholder.
- Added GitHub Actions CI, CodeQL and Dependabot configuration.
- Added Render web, worker, private ClamAV and scheduled-job service definitions.
- Added upload/OCR, storage, backup, trial, billing, AI-capacity and security environment-variable documentation.
- Improved scanned-PDF safety by checking page dimensions against the pixel budget before rasterisation and using ImageMagick 6-compatible preprocessing commands.
- Removed the implicit Group A billing-price fallback for unmapped billing countries.
- Added a signup-specific rate limit.
- Corrected the restore-result script name so Node's test discovery does not execute an operations helper as a test.
- Replaced the old release notes with an item-by-item DONE/PARTIAL/NOT DONE assessment.

### Known incomplete areas

See `V4-RELEASE-NOTES.md` and `KNOWN-LIMITATIONS.md`. The automated test suite is not green in the current build environment, the npm lockfile is missing, and production credentials/provider approvals are not available.


## 17 December 2026 - Round 3 update

- Added database-backed connector entitlements and connection limits by plan.
- Added organization-aware connector pause/resume handling for plan changes and limit downgrades.
- Added the provider catalogue endpoint and updated connector, pricing and billing usage screens.
- Added separate CSV export entitlements.
- Added primary/backup instance configuration, readiness checks, advisory job locks, shared sensitive-route rate limits, stateless CSRF and idempotency middleware.
- Added the Cloudflare single-address failover Worker and Daytona backup setup/deployment scripts.
- Added the Round 3 operations, environment, high-availability and Daytona deployment documentation.
- Production credentials, provider approvals, Daytona egress, Cloudflare routing and failover drills remain owner-operated verification items.
