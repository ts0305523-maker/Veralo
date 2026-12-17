# Integrations guide

## Status rule

A connection record, OAuth consent screen or stored credential is not a successful integration. A provider is Operational only after an authenticated health probe and a successful sandbox operation. Never report sync success from a stub.

## Current v4.0 position

| Provider / service | Current status | Owner action needed |
|---|---|---|
| QuickBooks Online | OAuth initiation only; live sync not verified | Developer app, redirect URI, sandbox company, production review and API credentials |
| Xero | OAuth initiation only; live sync not verified | Developer app, redirect URI, demo organisation, production review and API credentials |
| Fakturownia | Adapter unavailable | Official API documentation review, test account and credentials |
| wFirma | Adapter unavailable | Official API documentation review, test account and credentials |
| inFakt | Adapter unavailable | Official API documentation review, test account and credentials |
| iFirma | Adapter unavailable | Official API documentation review, test account and credentials |
| Generic API adapter | Scaffold only | HTTPS endpoint, auth method, allow-list, field mapping and SSRF test plan |
| VIES | Live lookup with cache | Respect rate limits; treat failure as “could not check”, not a positive result |
| HMRC VAT | Not configured | HMRC developer account/OAuth app and current official API review |
| Stripe | Adapter exists; full billing lifecycle not verified | Test/live keys, webhook secret, product/price setup and test fixtures |
| Phone verification | Provider abstraction exists | Owner selects and provisions SMS/WhatsApp verification provider |
| S3-compatible storage | Code exists | Bucket, keys, TLS endpoint, retention/versioning and backup bucket |
| ClamAV | Code/service template exists | Private daemon, network access and daily signature updates |
| Email | SMTP scaffolding | Transactional sender, SPF/DKIM/DMARC and inbound provider if email-in is enabled |

## Provider research required before implementation

For each accounting provider, use its current official developer documentation and record: API base URL/version, authentication and token refresh, permitted scopes, rate limits, sandbox availability, supported import/export operations, chart-of-account/tax-code/contact operations, webhook support, data-processing terms, costs, app review/certification requirements and deprecation policy. Store the exact official documentation URLs and retrieval date in this document before coding an adapter.

No provider API facts have been asserted here without current documentation review. Do not enable paid third-party rule-data or accounting services without the owner's licence/approval.

## Security requirements

- Store credentials encrypted with versioned key IDs; never log tokens.
- Restrict outbound URLs to HTTPS and block loopback, private, link-local and metadata-service IP ranges, including after redirects and DNS resolution.
- Bind OAuth state to the initiating user/session; validate it on callback.
- Refresh tokens securely; revoke on disconnect where the provider supports revocation.
- Use idempotency keys and external IDs; record each sync cursor, attempt and error.
- Keep honest statuses such as Awaiting credentials, Awaiting provider approval, Degraded, Suspended and Operational.

## Government e-invoicing scope

Government submission, KSeF/eTIMS/Peppol integration and government-format output are excluded from v4.0. Keep the feature flag disabled. See `NEXT-UPDATE-GOVERNMENT-EINVOICING.md` for the next-release brief.


## Round 3 plan entitlements

Live connector access is database-driven through `plan_connector_providers`:

| Plan | Live provider access | Live connection limit |
|---|---|---:|
| Free | None | 0 |
| Solo | None; file exports only | 0 |
| Professional | One of Fakturownia, wFirma, inFakt, iFirma | 1 |
| Accountant | Fakturownia, wFirma, inFakt, iFirma | 15 |
| Accountant Plus | All six providers plus generic API | 50 |
| Enterprise | All providers | Custom |

QuickBooks Online and Xero live access starts at Accountant Plus. File exports are separate: generic CSV is available on paid plans; QuickBooks and Xero CSV exports are available from Solo; Polish-provider CSV exports are available from Professional.

Plan permission does not imply the provider adapter is operational. Keep statuses honest: unavailable, awaiting credentials, awaiting provider approval, connected, or error. Do not report a live integration as connected until a real provider response and test call pass. See the Connectors page for the current per-provider state.

Plan downgrades also pause excess connections when the new plan's connection count is lower. The oldest eligible connections are retained; paused credentials remain encrypted. Re-upgrade resumes eligible connections up to the new plan limit. Check the audit log for each pause/resume event.

Paused connections do not count toward the live connection meter. They remain visible in the organisation connection list with the pause reason; their encrypted credentials are retained but no sync is permitted until the plan and connection limit allow resumption.
