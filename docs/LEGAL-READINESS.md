# Legal readiness (prepared artefacts — not approved)

**Owner / lawyer must review and sign off. This document does not claim legal approval.**

## Artefacts to prepare

- Privacy policy and terms updates (include “validation aid, not advice” disclaimer).
- Data Processing Agreement (DPA) template.
- Subprocessor list (hosting, AI providers, Stripe, email, object storage).
- Retention policy (plan defaults proposed in the build spec: Free 30 days; paid plans 12 months or more; statutory retention for issued invoices overrides shorter workspace settings).
- Data-residency assessment.
- GDPR readiness checklist.
- POPIA readiness checklist (South Africa).
- Cookie notice.
- Breach notification procedure.
- Reviewer terms / acknowledgement (owner/lawyer supplies final wording).

## Disclaimer (mandatory on validation results, exports, terms)

> VERALO is a validation and preparation aid, not tax, legal or accounting advice. Check requirements with a qualified professional.

## Selling subscriptions across jurisdictions

Stripe Tax can be enabled behind a feature flag for calculation, tax-ID collection and tax lines on invoices.  
**Registration and filing in each jurisdiction remain the owner’s responsibility** and need an accountant. The platform does not claim to handle registration.

Stripe availability depends on the country where the **owner’s business is registered**.

## Jurisdiction data-protection regimes (starter table — open questions for lawyer)

| Region / examples | Primary regimes | Open questions |
|-------------------|-----------------|----------------|
| EU / EEA | GDPR | Lead supervisory authority; SCCs for non-EU processors |
| United Kingdom | UK GDPR | Adequacy / transfer tools |
| South Africa | POPIA | Responsible party registration |
| Kenya | Data Protection Act 2019 | Cross-border transfer conditions |
| Nigeria | NDPR | |
| United States | State laws (CCPA/CPRA etc.), sector rules | |
| Canada | PIPEDA + provincial | |
| Brazil | LGPD | |
| UAE / Saudi | National data protection laws | Localisation requirements |
| Others in the 67 | National laws vary | Per-country counsel |

This table is a starting point only. It is **not** legal advice.

## Additional open items for the owner and counsel

- **Terms:** `terms.html` is a placeholder. Counsel must supply final terms stating that the customer is the invoice issuer and remains responsible for invoice content, tax treatment and legal retention. VERALO supplies tools, not advice.
- **DPA:** prepare a controller/processor DPA with processing instructions, security measures, subprocessors, international transfers, deletion/return, audit rights and breach cooperation.
- **Subprocessors to assess and list before launch:** hosting/Render, PostgreSQL provider, S3-compatible storage provider, email provider, phone-verification provider, AI providers actually enabled, Stripe, and any monitoring/error-tracking provider. ClamAV is self-hosted in the proposed deployment; confirm whether any external scanning service is used (none is assumed here).
- **Retention:** define per-workspace policy and verify country-specific statutory retention periods. Product defaults and legal-retention overrides are not fully verified in code. Never represent the placeholder retention values as legal advice.
- **Data residency/transfers:** record hosting region, backup region, AI-provider processing regions, support access and transfer mechanism for each enabled subprocessor.
- **GDPR/POPIA:** complete lawful-basis, processor, data-subject request, access-control, breach-notification, retention and cross-border transfer assessments with counsel.
- **67-jurisdiction mapping:** a country-by-country table of applicable data-protection regimes, regulator, local representative/registration requirements, transfer restrictions and open legal questions is still NOT DONE. Do not infer this table from the tax country packs.
- **Cookie notice and consent:** document essential/authentication cookies and any analytics/marketing cookies; configure consent only for technologies actually enabled.
- **Breach response:** assign an incident owner, contact tree, evidence preservation, notification decision process and jurisdiction-specific deadlines.
- **Refund policy and subscription terms:** owner/lawyer must provide final wording; the current UI copy is not legal approval.
- **Independent penetration test and any authority/provider certifications:** OPEN. No test or certification is claimed.

Stripe Tax is disabled by default and is not a substitute for tax registration or filing. Enabling it requires an eligible Stripe account, verified registrations and an accountant's review.
