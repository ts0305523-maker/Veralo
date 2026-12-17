# VERALO v4.0 implementation status

Prepared: 15 December 2026. This is an engineering handoff, not a production-readiness or compliance statement.

## Verification performed in this delivery

- `node --check` passed for 75 JavaScript files.
- `backend/scripts/lint.js` passed.
- `backend/scripts/link-check.js` passed: 35 HTML files checked, all local `href`/`src` targets found.
- `npm test` was attempted. It did **not** pass in this container: 9 tests passed, 2 test files failed to load because dependencies (notably `pg`) are not installed, and the PostgreSQL tenant test was skipped because no test database was available. This is an environment limitation, not a passing test result.
- CI workflows were added but have not run on GitHub. `package-lock.json` could not be generated offline and remains missing. Do not treat CI as green.
- No production credentials, provider sandboxes, legal review, penetration test, or restore-test database were supplied. Those integrations remain unverified.

## Status meanings

- **DONE**: implemented and verified by automated tests in CI.
- **PARTIAL**: code or scaffolding exists, but important behaviour, tests, credentials, or operational verification are missing.
- **NOT DONE**: absent, a stub, or deliberately not enabled.

## Item-by-item status

| Item | Status | Evidence / remaining work |
|---|---|---|
| 1.1 Atomic quota counter and naming | PARTIAL | `consume()` strips `_per_month` and uses an atomic Postgres upsert. It is still user-scoped rather than organisation-pooled and is not applied to every meter. Concurrency and monthly-reset tests are not verified. |
| 1.2 Missing HTML pages and link checker | PARTIAL | The requested pages are present and the local link checker passes. CI execution and page-level functional/accessibility tests remain unverified. |
| 1.3 Pack report access control | PARTIAL | Auth, email verification and rate limiting are present on report/validation routes. Full workspace-role and duplicate-report tests remain missing. |
| 1.4 New plan IDs | PARTIAL | Migration maps legacy plans to Professional and the new plan set is used in core code. Checkout/webhook and admin-plan flows still need full end-to-end verification. |
| 1.5 Validation on document paths | PARTIAL | Create/update use the validation engine and approval blocks error findings. Export and every lifecycle path need a route-by-route test and confirmation. |
| 1.6 No silent Kenya default | PARTIAL | Workspace country is required and documents derive country from workspace. Audit all remaining fallbacks and add tests for unknown country. |
| 1.7 Real tenant-isolation test | PARTIAL | Placeholder replaced with a real PostgreSQL two-user/two-workspace test. It was skipped locally; it is not yet a full route-family isolation suite. |
| 1.8 Document cursor pagination | PARTIAL | Cursor pagination and a 100-row page are implemented. Assigned-to/filter/search coverage and pagination tests remain. |
| 1.9 Organisations, members and roles | NOT DONE | No complete organisation/membership migration and no conversion of every ownership check to role-based workspace membership. |
| 2.1 S3-compatible object storage | PARTIAL | S3 storage service and signed URL primitives exist. Production bucket, immutable/versioning policy, audit coverage, and cross-workspace tests are not verified. |
| 2.2 Upload hardening | PARTIAL | Ingest and ClamAV integration exist. Plan-specific size enforcement, complete magic-byte allow-list, image/PDF bomb protections before allocation, metadata stripping, quarantine lifecycle and EICAR tests are incomplete. |
| 2.3 Postgres job queue | PARTIAL | Postgres queue and worker scaffolding exist. Only a subset of required job types is handled; crash recovery, retries, dead-letter and two-worker tests are incomplete. |
| 2.4 Scanned PDF OCR | PARTIAL | Scanned-page rasterisation, text/scanned detection, Tesseract CLI, confidence and language packages exist. This delivery adds a pre-raster page-pixel check and ImageMagick 6-compatible preprocessing. Multi-invoice splitting, robust resource limits and the full language fixture suite remain. |
| 2.5 Document classification and schemas | PARTIAL | Basic extraction exists. Versioned schemas and deterministic multilingual classification for every requested type are not complete. |
| 2.6 Retention and secure deletion | PARTIAL | Retention job scaffolding exists. Legal-retention enforcement, object/version deletion certificates and end-to-end tests are not verified. |
| 2.7 Backups and restore test | PARTIAL | Backup, object backup and restore-test scripts exist; Render cron entries are configured. No encrypted backup or restore has been run with owner credentials. |
| 2.8 Resumable uploads | NOT DONE | Progress/session metadata exists, but durable byte storage, checksum/idempotency and resume-after-reload are not complete. |
| 2.9 Bulk upload UI | NOT DONE | Per-file queue UI and retry flow are not complete. |
| 2.10 Docker and Render | PARTIAL | Docker image, language packages and Render blueprint are present; this delivery adds backup utilities and fixes the Render cron placement. Blueprint validation, deploy and runtime checks remain. `package-lock.json` is still missing. |
| 3.1 Deterministic validation engine | PARTIAL | Rule evaluation and provenance scaffolding exist. Official checksum algorithms, inheritance/subnational logic, complete cross-border rules and generated regression tests remain incomplete. |
| 3.2 Country research pipeline | PARTIAL | Research modules/tables exist. Source discovery, snapshotting, LLM extraction and cross-checking are not verified as a production workflow. No country may be promoted based on this delivery alone. |
| 3.3 Change monitoring, kill switch and rollback | PARTIAL | Some admin/source-check scaffolding exists. Freshness downgrade, per-rule suspension, immutable rollback and affected-workspace notifications require tests and operational verification. |
| 3.4 Wrong-result reports and circuit breaker | PARTIAL | Reporting routes and storage exist. Distinct-workspace threshold downgrade and 30-day behaviour need tests. |
| 3.5 Reviewer portal and MFA | PARTIAL | Reviewer routes, page and MFA scaffolding exist. Invitation lifecycle, mandatory TOTP, two-reviewer promotion, scope isolation and expiry tests are not verified. |
| 3.6 Admin country dashboard | PARTIAL | Dashboard/API scaffolding exists. Complete source freshness, conflict, test, reviewer, export and action coverage needs verification. |
| 3.7 Country selector/status page | PARTIAL | Country selector/status pages exist. Pack freshness, all 67 jurisdiction data and UI assurance wording need verification. |
| 3.8 Per-country generated tests | NOT DONE | Full generated pack-test runner and complete test suite are not present/verified. |
| 3.9 Validation results screen | PARTIAL | Validation lab exists. Citation completeness, wrong-result workflow, AI panel and accessibility tests remain. |
| 4.1 Workspace-aware AI assistant | PARTIAL | Assistant routes/service exist. Full context filtering, all endpoints, labelled facts/rules/suggestions and per-user preferences are not verified. |
| 4.2 Prompt-injection defence | PARTIAL | Some untrusted-document delimiting/guard scaffolding exists. Adversarial fixture suite and deterministic action-blocking tests are not complete. |
| 4.3 AI proposal approval | PARTIAL | Proposal/approval scaffolding exists. Evidence verification, version history wiring and audit coverage need tests. |
| 4.4 AI explanation UI | PARTIAL | UI scaffolding exists. Complete panel, proposal actions and separate message meter are not verified. |
| 4.5 Natural-language search/reports | PARTIAL | Search/report scaffolding exists. Deterministic SQL filter execution and permission tests remain. |
| 4.6 AI capacity guard | PARTIAL | Provider request tracking and threshold scaffolding exist. Full token/minute metering, once-per-month alerts, degraded mode and test coverage remain. |
| 4.7 Bulk Fix All | NOT DONE | Full A/B/C routing, evidence review, corrected copies, ZIP/report, revalidation and metering are not complete. |
| 5.1 Payment-provider interface | PARTIAL | Provider abstraction and Stripe adapter exist. Interface conformance and failure tests remain. |
| 5.2 New plans and regional pricing | PARTIAL | Plan/price tables and checkout scaffolding exist. This delivery removes the implicit Group A fallback for unknown billing countries. Card-country mismatch handling and Stripe price sync need testing. |
| 5.3 Webhook robustness | PARTIAL | Event idempotency and several event handlers exist. Out-of-order replay, proration, dunning, refunds and full Stripe fixture tests remain. |
| 5.4 Trial and abuse controls | PARTIAL | Phone verification and trial scaffolding exist. Disposable-domain/device controls, one-trial-per-number, +4-day extension and end-to-end tests need verification. |
| 5.5 All-meter quota enforcement | NOT DONE | `consume()` is not wired to every document, AI, storage, seat, workspace, connector, email and intelligence meter; organisation pooling and overage caps are incomplete. |
| 5.6 Stripe Tax | NOT DONE | Feature-flagged Stripe Tax flow and registration/legal disclosures are not complete. |
| 5.7 Pricing, billing and owner pages | PARTIAL | Pages exist and read plan data. Verify all prices are API-sourced and remove every feature that is still stubbed before launch. |
| 5.8 Cost model | NOT DONE | No defensible cost-per-document and plan-margin model with current provider pricing has been completed. |
| 6.1 Cookie auth and token storage | PARTIAL | Cookie-auth scaffolding exists. Production cookie domain strategy, refresh rotation and removal of the localStorage bearer transition path need full verification. |
| 6.2 CSRF | PARTIAL | CSRF middleware exists. Full cross-origin/missing-token tests and deployment-origin verification remain. |
| 6.3 CSP and headers | PARTIAL | Server CSP/security headers and a static-page policy generator exist. Exact production connect-src hosts and removal of inline styles on every page remain. |
| 6.4 Database TLS | PARTIAL | TLS verification exists. CA-bundle support and startup/negative tests need verification. |
| 6.5 Email-verified policy | PARTIAL | Middleware exists on sensitive route families. Route-by-route enforcement tests remain. |
| 6.6 Organisations and members | NOT DONE | Organisation backfill, workspace membership, invitations, seat limits and role helper are not fully implemented. |
| 6.7 Tenant isolation | PARTIAL | One real-Postgres test has been added. Full route-family, role and reviewer-isolation suite is not done. |
| 6.8 Audit coverage | PARTIAL | Audit helper/events exist. Required event coverage and export remain incomplete. |
| 6.9 Key rotation | PARTIAL | Rotation script exists. Fixture-database run, all encrypted columns, versioned ciphertext and rollback verification are not established. |
| 6.10 Rate limits, health and logging | PARTIAL | Several route limits and health/status scaffolding exist. Complete route coverage, structured logs and live probes remain. |
| 6.11 CI and scanning | PARTIAL | CI, CodeQL and Dependabot workflows added. Gitleaks, green CI, dependency lockfile, migration idempotency and Docker scan are not verified. |
| 6.12 Privacy/legal artefacts | PARTIAL | Legal-readiness documentation exists. Lawyer-supplied terms/DPA, full 67-jurisdiction regime table, subprocessors and legal sign-off remain open. |
| 7.1 Pack-sourced invoice fields | PARTIAL | Country-pack field integration exists. Source display and unknown-field wording need full UI verification. |
| 7.2 Atomic invoice numbering | PARTIAL | Numbering scaffolding exists. Concurrency/gap-free behaviour and plan gating need tests. |
| 7.3 Invoice lifecycle and immutability | PARTIAL | Draft/issue/cancel flow exists. Immutable issued snapshot/PDF/hash and credit-note rules need verification. |
| 7.4 Tax calculation | PARTIAL | Basic tax calculation exists. Effective-date rates, pack rounding and sourced exemptions need test coverage. |
| 7.5 Validation before issue | PARTIAL | Validation is called and error findings block approval/issue paths. Warning confirmation and Tier 1 wording need verification. |
| 7.6 Supplier/buyer tax-ID lookup | PARTIAL | VIES lookup exists. HMRC and other official sources require credentials/research; invoice-maker integration is incomplete. |
| 7.7 FX on invoices | PARTIAL | FX columns/storage scaffolding added in migration. Rate-source selection, dated retrieval and invoice UI are not complete. |
| 7.8 PDF and structured export | PARTIAL | Export primitives exist. Accessible multilingual PDF templates and complete CSV/JSON mapping are not verified. |
| 7.9 Seller/customer/item catalogue | PARTIAL | Basic invoice-maker profiles and catalogue scaffolding exist. Plan gating and multi-client workspace flows remain. |
| 7.10 Mandate gate | PARTIAL | Government e-invoicing is disabled by default and mandate messaging exists. Full scope/confirmation/audit test matrix remains. |
| 7.11 Retention and issue quota | PARTIAL | Retention and quota scaffolding exist. Legal retention and issue-only counting need tests. |
| 7.12 Invoice-maker tests | NOT DONE | Required concurrency, immutability, credit-note, tax, mandate, language and footer tests are not complete. |
| 8.1 Polish accounting providers | NOT DONE | Fakturownia, wFirma, inFakt and iFirma live adapters remain unavailable pending official API research and sandbox credentials. |
| 8.2 Generic API adapter | PARTIAL | Adapter scaffolding exists. Configurable mapping, HTTPS-only policy and SSRF protections are not verified. |
| 8.3 QuickBooks/Xero | PARTIAL | OAuth initiation exists. Code exchange, secure token lifecycle, provider approval and live sync are not complete. |
| 8.4 Delivery options | PARTIAL | Share-link and CSV export primitives exist. Bulk ZIP, email delivery/bounce handling and approved auto-sync are incomplete. |
| 8.5 Rule-change alerts/re-check | PARTIAL | Change-event scaffolding exists. Affected-workspace targeting and no-auto-change re-check flow need tests. |
| 9.1 Live tax-ID lookup | PARTIAL | VIES and caching exist. HMRC OAuth and full validation/invoice UI coverage remain. |
| 9.2 Changed bank details alert | PARTIAL | Supplier-memory scaffolding exists. Mandatory acknowledgement blocking export/sync and audit tests remain. |
| 9.3 Resume work | PARTIAL | Activity/session endpoints exist. Frontend autosave, offline recovery and restore UX are not verified. |
| 9.4 While-you-were-away panel | PARTIAL | Activity aggregation exists. Complete dashboard panel and retry interactions need verification. |
| 9.5 Sample workspace onboarding | PARTIAL | Sample-workspace endpoint exists. Demo quota exclusion, deliberate findings and five-minute onboarding test remain. |
| 9.6 Notification centre | PARTIAL | Notification data/routes exist. Complete UI, unread state, preference enforcement and digest tests remain. |
| 10.1 Email-in inbox | NOT DONE | Webhook metadata exists; attachment ingestion through the secure pipeline and inbox UI are missing. |
| 10.2 Client upload links | NOT DONE | Link creation/resolve exists; public file intake, secure ingestion, CAPTCHA and received-file UI are missing. |
| 10.3 Supplier memory/coding | PARTIAL | Backend supplier-memory scaffolding exists. Full workspace isolation, approval and UI need tests. |
| 10.4 Comments and mentions | PARTIAL | API scaffolding exists. Document UI, notifications and client visibility tests remain. |
| 10.5 Notification preferences | PARTIAL | Preference routes/data exist. UI, quiet hours and digest sender are incomplete. |
| 10.6 Saved views/command search | PARTIAL | Saved-view/search scaffolding exists. Built-in views and permission-aware command search need verification. |
| 10.7 Automation rules | PARTIAL | Rule scaffolding exists. UI and tests proving rules cannot send/post automatically remain. |
| 10.8 Version history/undo | PARTIAL | Version endpoints exist. All edits, OCR, AI and bulk-fix wiring plus diff UI remain. |
| 10.9 Partner programme | NOT DONE | Referral-code endpoint only; tracking/ledger and legal terms are not complete. Feature remains disabled. |

## Release blockers and owner-supplied dependencies

1. Install dependencies and commit a generated `backend/package-lock.json`; run the CI workflow against PostgreSQL and fix every failure.
2. Provide production S3-compatible document and separate backup buckets, access keys, ClamAV service, SMTP/inbound-email provider, phone-verification account, CAPTCHA keys, Stripe test/live account, AI provider credentials and verified monthly limits.
3. Provide provider sandbox accounts and production approval for QuickBooks, Xero and Polish accounting providers. Do not change their honest unavailable status before successful provider tests.
4. Approve trusted-source registry entries and any paid data licences; provide qualified reviewers and final reviewer terms.
5. Supply legal terms/privacy/DPA/refund wording and obtain qualified legal review; complete data-protection mapping for all 67 jurisdictions.
6. Run and document a restore test, key-rotation fixture test, staging migration and v3.1 rollback rehearsal.
7. Complete independent penetration testing. This has not been performed.

## Scope lock

Government e-invoicing and government-format output are **not part of v4.0**. Keep `GOV_EINVOICING_ENABLED=false`. The UI must say: “Government e-invoicing is not available yet. Coming in the next update.” Tier 1 is the honest default; no country is promoted without the documented evidence, gates and reviewer process.

No statement in this file means the product is compliant, certified, approved by a tax authority, legally reviewed or penetration-tested.


---

## Round 3 update - 17 December 2026

This section records the implementation state after applying `PROJECT_ZERO_X_v4_0_ROUND_3_COMBINED.txt` to the completed v4.0 project.

| Area | Status | What changed / what remains |
|---|---|---|
| Connector plan entitlements | DONE - code added | New `plan_connector_providers` table; provider-by-provider server checks; Professional 1, Accountant 15, Accountant Plus 50, Enterprise custom; QuickBooks/Xero restricted to Accountant Plus and Enterprise. |
| Connector downgrade handling | DONE - code added | Disallowed providers are paused without deleting encrypted credentials; upgrades resume eligible providers; excess connections are paused when a lower plan limit is reached; each transition writes an audit event. |
| Connector UI and pricing | DONE - code added | Seven provider cards, website links, honest statuses, upgrade links, connection usage meter, and database-derived provider lists/limits on pricing. |
| CSV export ladder | DONE - code added | Generic CSV on paid plans; QuickBooks/Xero CSV from Solo; Polish-provider CSV from Professional. |
| Dual-instance configuration | DONE - code added | Primary/backup roles, schema compatibility checks, `/health`, `/ready`, per-instance response header, and owner backend status endpoint. |
| Shared job/rate-limit state | DONE - code added | PostgreSQL advisory lock wrapper for scheduled scripts, PostgreSQL-backed sensitive rate limits, and stateless CSRF verification. |
| Idempotency | PARTIAL | Middleware and frontend key/retry handling added for listed critical routes. Full concurrent-request and route-by-route integration tests still need to pass in CI. |
| Cloudflare failover Worker | PARTIAL | One-origin routing, health checks, 3-probe fail-back, bounded retries, 1 MiB replay cap, heartbeat, alerts and cold-start hook added. The Worker has not been deployed or tested against real Render/Daytona origins. |
| Daytona backup tooling | PARTIAL | SDK-based create/update helper, shared package list, bootstrap/start supervisor, egress check, preview URL handling and release deploy helper added. Real account permissions, resource sizing, egress, token handling and lifecycle behaviour must be verified by the owner. |
| Backup deployment workflow | PARTIAL | Primary-first workflow and matching release SHA checks added. It requires the Render deploy hook, primary URL, Daytona API key/sandbox ID, repository access and GitHub variables/secrets. It has not been executed. |
| Disk budget | PARTIAL | Low-disk readiness state and large-file refusal threshold added. Actual 10 GiB usage table remains unmeasured and is marked Pending in the Daytona guide. |
| Provider integrations | NOT DONE / unchanged | No provider is marked live merely because its plan includes it. Real credentials, app review, customer-side API subscriptions, provider approval and successful provider test calls are still required. |
| Production failover drill | NOT DONE | Run `scripts/failover-drill.sh` against staging, then repeat weekly and after infrastructure changes. |
| Database high availability | NOT DONE / out of scope | Both application servers still share one PostgreSQL database and one object store. Database HA/PITR must be selected separately. |
| Last proxy switch in owner UI | NOT DONE | The dashboard shows both backends and version drift, but the Worker switch timestamp is not persisted to the application database. |

### Validation performed during this file update

- JavaScript syntax check: 148 JavaScript files checked, zero syntax errors.
- Shell syntax check: 8 scripts checked, zero syntax errors.
- Focused local tests: 20 passed across 10 test files, covering proxy failover/retry, instance configuration, edge-secret middleware, stateless CSRF, readiness/schema compatibility, disk/egress checks, heartbeat, and mocked Daytona cold-start behaviour.
- YAML/TOML parsing: `render.yaml`, both GitHub Actions workflows and `wrangler.toml` parsed successfully.
- PostgreSQL integration tests were added (connector plan transitions, idempotency, advisory locks, shared rate limits and queue recovery) but were not executed in this environment.
- Docker image builds, Daytona SDK operations against a real account, Cloudflare Worker deployment, Render deployment, real provider OAuth, and the staging failover drill were not executed.

Do not treat this file update as a production-readiness certification. Complete the owner-input checklist and CI/staging verification first.
