# Country Engine (Level 1)

## Assurance tiers

| Tier | Badge | How reached | Meaning |
|------|-------|-------------|---------|
| 1 | Basic checks (grey) | Default for every jurisdiction | Universal arithmetic & presence checks only. Country-specific rules show as **not_checked** unless a cited source exists. |
| 2 | Source-verified (amber) | All promotion gates G1–G9 pass (deterministic code) | Country rules exist; each has a citation; critical values corroborated by ≥2 independent sources. |
| 3 | Expert-reviewed (green) | Authorised human reviewer(s) approve in the reviewer portal | Preferred: two independent reviewers. Expires after 6 months or on source change → drops to Tier 2. |

**Hard rule:** An LLM may never set or change a tier. Tier changes write an audit event.

## Promotion gates (Tier 2)

G1 Schema valid  
G2 Every rule has a citation  
G3 Critical values corroborated by ≥2 independent sources  
G4 No unresolved conflicts  
G5 Source snapshots ≤ configurable age (default 90 days)  
G6 All generated tests pass  
G7 False-valid rate on defect set = 0  
G8 Regression: previous version tests still pass (or explained by effective dates)  
G9 E-invoicing mandate flag present (true/false/unknown, sourced)

If any gate fails → jurisdiction stays Tier 1; failure list visible in admin.

## Research pipeline (design)

1. Source discovery (prefer official government domains)  
2. LLM extraction **with mandatory citation**; rules without citation rejected  
3. Cross-check critical values against trusted_source_registry  
4. Conflict → exclude value, stay Tier 1 for that rule, alert admin  
5. Automatic test generation (official examples, synthetic valid, synthetic defective, property tests)  
6. Gate run → Tier 2 only if all pass  

Owner-approved entries in `trusted_source_registry` only. Paid data providers need licence.

## Adding a country

1. Insert identity row into `country_packs` (or run seed).  
2. Collect sources → `pack_sources`.  
3. Build versioned rules JSONB with provenance.  
4. Generate tests → `pack_tests`.  
5. Run gates → `pack_gate_runs`.  
6. If gates pass, set `assurance_tier = 2` and `current_version_id` via deterministic code path only.  

No code change required for a new ISO country — data only.

## Special handling

- **US:** no federal VAT; model states as `jurisdictions`. Never present a single US rate.  
- **Canada:** GST/HST/PST/QST by province.  
- **EU:** shared module + national overrides; every rule shows origin.  
- **GB, NO, CH:** separate packs, not inherited from EU unless a source supports it.  

## User signals

“Report a wrong result” → `rule_reports`.  
If N independent workspaces (default 3) report the same rule within 30 days → auto-flag + downgrade that rule’s pack to Tier 1 pending review.  
Users are never told their report “reviewed” or “confirmed” anything unless a gate/reviewer did.

## Reviewer portal (data model ready)

- Role `reviewer` + `reviewer_scopes` (country-scoped).  
- MFA required.  
- Cannot see customer documents.  
- Actions: approve / reject / request changes; qualification statement stored.  
- Two approvals → “Reviewed by 2 experts”.  
- Reviews expire (default 6 months).
