# PROJECT ZERO X v3.1 release notes

## Included in this source revision (v3.0 + v3.1)

### Platform / security (from v3.0)
- Startup schema bootstrap with advisory lock; additive migrations `003` and `004`.
- Database-backed sessions, per-session revocation, session listing, account suspension, password-reset session invalidation.
- TOTP MFA with encrypted secrets, login challenges, rate limiting and backup codes.
- Three-day trials and subscription checks on AI chat and the 12 intelligence workflows (owner bypass).
- Owner console: account suspension/plan overrides, analytics overview, draft country-pack version registration.
- User data export and password-confirmed account deletion (non-owner).
- Frontend settings for MFA, sessions, export and deletion.

### InvoiceBridge
- Image OCR (JPG/PNG/WebP) via Tesseract.js and text extraction for digital PDFs via `pdf-parse`.
- Conservative field suggestions (invoice number, date, total, net, VAT, currency, supplier, buyer, tax id) with mandatory human review.
- Duplicate detection via supplier+invoice fingerprint.
- Country-pack validation for KE, NG, PL, EG.
- CSV export with safer cell handling.
- Workspace ownership checks and restricted status transitions.

### Reconciliation & exceptions (strengthened in v3.1)
- Arithmetic mismatch, missing identity, future/old dates, zero/negative totals.
- Foreign-supplier advisory flags (currency mismatch, cross-border VAT patterns, supplier country vs workspace).
- Exception alert list with severity ordering and resolve workflow (note + resolved_by).
- Exception summary for dashboard cards.
- Reconciliation run history with item detail.

### Workflow recommendations (v3.1)
- Advisory recommendations generated from open exceptions, pending documents, stale reviews, busiest client workspaces and last reconciliation age.
- Refresh, list and dismiss endpoints; dashboard panel.
- Recommendations never auto-mutate documents or submit to authorities.

### Intelligence suite
- All 12 modules with module-specific prompts and authenticated backend workflow.
- Analysis history list and full run retrieval; runs persisted with provider/model metadata.
- Plan/trial gate on intelligence endpoints.

### Billing
- Stripe Checkout and Customer Portal using DB customer id.
- Idempotent webhook handling.
- Localized price display when operator configures `LOCAL_PRICES_JSON`.

### Integrations (honest status)
- KSeF / eTIMS: readiness flags and preparation only. Live submission/retrieval deliberately return 503/501 until official API credentials and certification exist.
- Accounting software: connection records are configuration placeholders; sync returns 501.
- See `docs/AUTHORITY-INTEGRATIONS.md`.

## Explicitly not complete
- Live KSeF or eTIMS submission/receipt retrieval.
- Production accounting-vendor API adapters.
- Scanned-PDF page rasterization (upload a clear page image for OCR).
- Persistent object storage, malware scanning, automated retention/deletion, backup/restore automation.
- Twenty fully reviewed country packs (four active; drafts require independent review before activation).
- Independent legal review, penetration testing or production certification.

## Checks in this environment
- `node --check` on backend JavaScript.
- Unit tests for field extraction, crypto, money parsing, reconciliation and foreign-supplier hints.
- Static local HTML reference check for core pages.

## Operator notes
Do not process real client accounting data until remaining security and integration risks are assigned, tested and signed off.
