# Project Zero X v4.0 completion patch report

## Implemented in this patch

- Added migration `013_v4_organisations_collaboration.sql` and registered it in the runtime migrator and migration idempotency checker.
- Added organisations, organisation members, workspace members, role assignment, seat checks, customer reviewer assignments, notifications, comments, saved views, email-in settings storage and a central audit log.
- Added workspace, seat and connector enforcement plus configured overage-cap checks. Usage consumption now reads the current plan from the database, so Stripe plan changes are reflected without waiting for a stale JWT claim.
- Strengthened Stripe subscription reconciliation for `customer.subscription.updated` and `customer.subscription.deleted`, including price-to-plan lookup, stale-event ordering, portal cancellation-at-period-end state and billing usage reporting.
- Added evidence-linked AI Fix All proposals, Group B proposal handling, explicit Group C manual-review outcomes, approval/rejection, separate corrected document copies and ZIP export of approved corrected data.
- Added assistant explain, summarise, search and report endpoints, plus a proposal-decision endpoint.
- Added OCR metadata for heuristic language hints, page-level multi-invoice grouping and document-type classification.
- Connected the invoice page's existing S3 multipart resumable upload API to a visible bulk uploader; added supplier and collaboration pages, customer reviewer UI, notifications, comments, saved views, version history, email-in settings and `cookies.html`.
- Added targeted tests for the new migration registration, ZIP generation and OCR helper behavior.

## Verification completed

- Backend syntax lint: passed, 83 JavaScript files checked.
- Local HTML link check: passed, 38 HTML files checked.
- Focused tests: passed, 13 tests (`core.test.js` and `organisations-fixall.test.js`).
- ZIP archive integrity: checked with `unzip -t`, passed.

## Still requires external/deployment verification

1. **Dependency lockfile:** npm registry access was unavailable while preparing this archive, so a complete `backend/package-lock.json` could not be generated. CI remains on `npm install --ignore-scripts`; reproducible `npm ci` is not complete. Generate and commit the lockfile in a network-enabled environment, then switch CI to `npm ci`.
2. **Full test suite / database migration:** the archive-preparation environment did not have backend npm dependencies (`pg` was absent) or a PostgreSQL service. The full database-backed suite and actual migration execution were not run here.
3. **Accounting integrations:** QuickBooks, Xero and the four Polish tools remain explicitly unavailable until real provider credentials, OAuth exchange/refresh, tenant mapping and successful live sync tests are supplied.
4. **Email-in:** remains disabled until signed inbound webhook verification and a verified receiving domain are configured.
5. **AI:** proposal and assistant generation requires at least one configured AI provider key. Without one, Fix All safely produces no proposed field changes.
6. **OCR quality:** language detection is currently a text-based heuristic; multi-invoice detection groups pages using invoice-header markers and will not reliably split two invoices printed on the same page. This is not a substitute for validating OCR quality on real multilingual documents.
7. **Corrected-copy format:** the ZIP contains approved corrected JSON data copies and identifiers, not newly rendered replacement PDFs. Every corrected copy remains in `needs_review` until the normal human validation process approves it.
