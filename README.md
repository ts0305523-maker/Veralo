# VERALO (PROJECT ZERO X) v4.0

**Public brand:** VERALO  
**Internal codename:** PROJECT ZERO X

Static HTML/CSS/JS frontend, Node.js/Express backend, PostgreSQL, Docker/Render deployment.

## What is present

- 67 jurisdiction records seeded at Tier 1. Tier 1 is the honest default; country packs are not automatically source-verified.
- Deterministic validation and country-pack provenance scaffolding.
- Invoice maker with draft/issue/cancel flow and mandate messaging.
- New plan/price tables and Stripe provider scaffolding.
- S3-compatible storage helpers, scanned-PDF OCR pipeline, Postgres job queue and ClamAV integration scaffolding.
- Reviewer, country dashboard, assistant and operations pages/routes at varying levels of completion.
- Additive migration series and Docker/Render deployment templates.

## Start locally

```bash
cp backend/.env.example backend/.env
# Fill local-only secrets and service endpoints.
docker compose up -d --build
```

The local API is exposed on port 8080 and MinIO on 9001. Use a separate test database and test credentials. Do not point local scripts at production.

## Honest limits

This repository is an incomplete v4.0 implementation, not a production-ready accounting or tax-compliance service. Read `docs/V4-RELEASE-NOTES.md` and `docs/KNOWN-LIMITATIONS.md` before deploying.

- Government e-invoicing and government-format output are excluded from v4.0. Keep `GOV_EINVOICING_ENABLED=false`.
- Accounting connectors are not verified for live sync. OAuth initiation does not mean a working integration.
- Email-in attachment intake, client upload file intake, resumable byte storage and full bulk-fix are incomplete.
- Quota enforcement is not complete across all meters or pooled organisations.
- Country research/gates/reviewer promotion must not be treated as operational until source evidence and all required tests pass.
- The current test run is not green in the supplied environment. Dependencies were unavailable, the PostgreSQL test was skipped, and `package-lock.json` is missing.
- Legal review, tax/accounting review, authority certification and independent penetration testing have not been completed.

## Documentation

- `docs/V4-RELEASE-NOTES.md` — item-by-item DONE/PARTIAL/NOT DONE assessment.
- `docs/KNOWN-LIMITATIONS.md` — launch limitations.
- `docs/COUNTRY-ENGINE.md` — tiers, gates and research workflow.
- `docs/INTEGRATIONS-GUIDE.md` — connector and provider status.
- `docs/SECURITY-AUDIT.md` and `docs/DAST-CHECKLIST.md` — security status and test plan.
- `docs/OPERATIONS.md` and `docs/RELEASE-PROCESS.md` — deploy, backup, restore and rollback.
- `docs/LEGAL-READINESS.md` — artefacts requiring owner/lawyer review.
- `docs/COST-MODEL.md` — cost inputs; not yet approved.


## v4.0 completion patch (migration 013)

This patch adds organisation tenancy and member roles, workspace membership, seat/workspace/connector limit enforcement, overage-cap checks, customer reviewer assignments, central audit logging, collaboration APIs, evidence-linked Fix All proposals, versioned corrected copies and ZIP export. It also adds assistant explain/summarise/search/report endpoints and extends OCR metadata with heuristic language detection, page-level multi-invoice grouping and document-type classification.

New frontend pages: `suppliers.html`, `collaboration.html`, and `cookies.html`. The invoice page now exposes the existing S3 multipart resumable uploader and a reviewer-controlled Fix All workflow.

Apply database migrations through the normal startup migration runner. Migration 013 is additive. Stripe portal subscription updates and deletions are reconciled from signed webhooks; portal cancellation-at-period-end is surfaced separately from immediate cancellation.

**Deployment gates remain intentional:** QuickBooks, Xero and the Polish accounting adapters remain unavailable until provider credentials, OAuth token exchange, refresh, tenant mapping and successful live sync tests are configured. Email-in remains disabled until inbound signature and domain verification are configured. AI features require at least one configured AI provider key.

**Build verification note:** the environment used to prepare this archive had no npm registry access, so it could not generate a complete `package-lock.json`. CI therefore remains on `npm install --ignore-scripts`; reproducible `npm ci` is not yet resolved. Run `npm install --package-lock-only` in a network-enabled build environment, commit `backend/package-lock.json`, then switch CI to `npm ci --ignore-scripts`. Full database-backed tests also need the backend dependencies and PostgreSQL service available.
