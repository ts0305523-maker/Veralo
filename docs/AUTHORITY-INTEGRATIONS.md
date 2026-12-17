# KSeF and eTIMS integration status

## Current behavior

The application can prepare and validate invoice records for the Poland and Kenya country packs. The `/api/integrations/status` endpoint reports readiness flags. The submission endpoints deliberately return HTTP 503 and state that no invoice was sent.

## Why this is not a live connector

A live connector cannot safely be implemented by guessing a generic REST URL. It must match the authority's current API version, request schema, authentication and signing rules, taxpayer permissions, environment and acknowledgement/error model.

### Poland — KSeF
Required before implementation:
- Confirm the active KSeF API version and official OpenAPI/schema package.
- Implement the applicable authentication flow and certificate/authorization handling.
- Build FA(3) mapping and validation against the current schema.
- Implement session lifecycle, upload, status polling, UPO/receipt storage and retry/idempotency.
- Test against the official test environment and obtain production permissions.

### Kenya — eTIMS
Required before implementation:
- Confirm the taxpayer's eTIMS integration method and onboarding/device requirements.
- Obtain official integration documentation and sandbox credentials.
- Implement the correct taxpayer/device authentication and payload schema.
- Implement acknowledgement, invoice numbering/QR or control-unit response handling as required by the selected integration.
- Complete sandbox and production certification/approval.

## Safety rule

Never mark a document as submitted until the authority returns a verifiable success acknowledgement. Store the authority reference, payload hash, timestamps and response metadata. Do not retry non-idempotent operations without checking their prior status.

The environment flags in `.env.example` only indicate that an operator has supplied configuration values. They do not prove that the connector works or that the taxpayer is authorized.
