# DAST checklist

Run only against an isolated staging deployment with test data and written authorisation.

1. Run OWASP ZAP baseline against the staging frontend and API; export HTML/JSON reports.
2. Run authenticated scans with separate owner, accountant, member, reviewer and unverified-user test accounts.
3. Test CSRF on cookie-authenticated state-changing routes, including missing and incorrect tokens and hostile Origin/Referer values.
4. Test CORS and CSP against the exact deployed origins. Confirm no wildcard `connect-src` and no unexpected script/style allowances.
5. Test IDOR across documents, workspaces, suppliers, connectors, share links, upload links, versions, comments, exports and signed downloads.
6. Test rate limits and lockouts on signup, login, phone verification, public links and report endpoints.
7. Test upload signature mismatch, size/page/pixel limits, ClamAV unavailable, EICAR quarantine, metadata stripping and object access controls.
8. Test SSRF protections in generic connectors and URL fetchers, including loopback, private IPv4/IPv6, link-local and redirect targets.
9. Test webhook signatures and replay handling for Stripe and inbound email.
10. Review findings manually; classify false positives with evidence. Block release on unresolved critical/high findings.

No DAST scan has been run for this delivery.
