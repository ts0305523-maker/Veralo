# Known limitations

This list describes the current code package, not the intended roadmap.

- No government e-invoicing, government submission or government-format output in v4.0. `GOV_EINVOICING_ENABLED` must remain false.
- Country packs are not automatically promoted by the presence of tables or research modules. Tier 1 remains the safe default until evidence, all gates and required human review are recorded.
- Accounting sync for QuickBooks, Xero, Fakturownia, wFirma, inFakt and iFirma is not a verified production capability. OAuth initiation or an adapter record is not a successful sync.
- Email-in attachment processing and client upload-link file intake are not complete.
- Resumable upload byte persistence and complete bulk upload/fix workflows are not complete.
- Quotas are not enforced for every requested meter and are not pooled at organisation level. Do not rely on current counters for commercial enforcement.
- Organisation membership, seat management and complete accountant-role isolation are incomplete.
- AI assistant context filtering, injection-resistance tests, proposal approval, and 60/80/95% capacity controls need full test verification.
- Stripe checkout/webhook handling is incomplete for every new plan, regional mismatch, proration, refund, dunning and Stripe Tax.
- Scanned PDF OCR exists but multi-invoice splitting, complete resource isolation and the full multilingual regression suite are not verified.
- S3, ClamAV, retention, backup and restore scripts require real infrastructure credentials and successful operational tests.
- The current test command is not green in this environment because dependencies are not installed; the PostgreSQL isolation test was skipped. `package-lock.json` is missing.
- Legal review, tax/accounting review, authority certification and independent penetration testing are open.


## Round 3 availability limitations

- Render and Daytona share one PostgreSQL database and one object store. Neither is protected by application failover.
- Cloudflare and GitHub Pages remain additional dependencies.
- The Daytona standby is not considered ready until its own egress report passes.
- The backup disables the research pipeline and may have fewer OCR language packs.
- Cold standby still needs measured start time and preview-token renewal after stop/start. Warm standby is the supported default until then.
- The proxy cannot safely replay large request bodies over 1 MiB.
- Production failover, the weekly drill, database HA, and live provider sync have not been verified by this code-only delivery.
