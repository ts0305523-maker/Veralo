# Cost model — not approved / not complete

The build specification requires a source-backed cost-per-document and plan-margin model using current provider prices. This file intentionally does not invent provider prices or usage assumptions. No production provider accounts, workload traces or billing invoices were supplied, so the model cannot be responsibly completed yet.

## Inputs required

| Cost area | Required evidence | Status |
|---|---|---|
| Object storage | Chosen S3-compatible provider, region, GB-month, requests, egress and backup retention price | NOT VERIFIED |
| Database | Render/Postgres plan, storage, compute, backup and connection costs | NOT VERIFIED |
| Worker/OCR | Actual worker plan, CPU/memory runtime per page, OCR page distribution | NOT MEASURED |
| Malware scanning | ClamAV host/compute and signature-update cost | NOT MEASURED |
| AI | Provider price by model, prompt/completion tokens per task, fallback rate, cached-call rate | NOT MEASURED |
| Email/SMS | Email per-message price, phone verification country/channel price and retry rate | NOT VERIFIED |
| Payments | Stripe fees by owner registration country, card mix, currency and tax treatment | NOT VERIFIED |
| Support/operations | Monitoring, error tracking, backup storage, incident and support allocation | NOT MEASURED |

## Calculation template

For each plan and month:

`variable_cost = storage + backup_storage + database_share + worker_cpu + OCR_compute + malware_scan + AI_tokens + email + SMS + payment_fees + egress`

`gross_margin = (net_revenue_ex_tax - variable_cost) / net_revenue_ex_tax`

`cost_per_document = attributable_variable_cost / successfully_processed_invoices`

Measure at typical usage, 80% of plan limits, full plan limits, and peak retry/fallback usage. Compare each plan's variable cost with the specification target of 30% of net price. Include overage revenue and spend caps separately. The owner must approve the final assumptions and prices before launch.

## Release status

NOT DONE. Do not use this worksheet as a pricing approval or profitability claim.
