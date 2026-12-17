# Next update brief — Government e-invoicing

This file is the starting brief for the release after v4.0 (spec sections 1.11 and 5).

## Goal
Produce working, error-free government e-invoices for selected countries, added one country at a time.

## Already in v4.0 (do not rebuild)
- Mandate flags and invoice-model data in country packs
- `GOV_EINVOICING_ENABLED` feature flag (default false)
- Waitlist (`gov_waitlist`) and “Notify me”
- Honest “coming soon” status on integrations and pricing
- Canonical invoice model direction (EN 16931 awareness) — extend, do not replace
- Standard Invoice Maker (section 20) — government formats are the missing layer

## Build when enabling the flag
1. Re-verify official docs for each Route A country (Poland KSeF, Malaysia MyInvois, Kenya eTIMS, Saudi ZATCA, …).
2. Generators + official schema validation before any submit.
3. Adapter interface: authenticate, submit, status, retrieve, acknowledge, health.
4. Sandbox first; production only after owner certification/approval.
5. Never fake success. Status vocabulary from section 11.
6. Per-country add-on pricing (config); only sell when adapter is operational.

## Wording
Never claim the platform creates, submits, or gets government e-invoices accepted until the authority response says so.
