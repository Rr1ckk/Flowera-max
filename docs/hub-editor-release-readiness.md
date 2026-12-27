# Closed HUB editor — release readiness

27.12.2026. Source #112 and #114 merged after green checks; the working HUB is still unchanged.

## Candidate, without any cloud mutation

- Reconstruct reviewed HUB source at `7c25720877ead5451cfaf9728b8ac98b631119cb`, associated with successful release run 50584842470. Do not substitute the current full working tree for the reviewed runtime. Actual active metadata and the retained reserve must be rechecked before release; reconstruction is not proof of the live package's bytes.
- Use the existing verified six-module private editor overlay; add only the approved 192×192 PNG and an HTML response decorator. The exact input icon SHA-256 is `2c561cdba91843fee306ea19a93b5d4753ec98ef45ad34f8145b4ceb9229818d`. The icon permits only embedded data images on successful identified cabinet HTML; never adds an external origin, changes scripts, forms, sessions, redirects, JSON or order handling. A native Android shortcut still requires a real device check.
- Verify the archive twice for reproducible bytes, run isolated package checks and the existing #114 browser/YDB checks. No cloud credentials, cloud resources or business data.

## Before activating the private editor — owner decision required

1. Re-read exact active version/status, environment/settings fingerprint and tag `hub-reserve-20261225` (approved reserve for `d4etiqdbqomspldfkv4t`). Compare closed Gateway, all existing routes, and relative YDB table descriptions; no customer rows or secrets in output. No release if the baseline or reserve differs. The 25–27 December evidence confirms reserve/backup existence, not an executed restore.
2. Verify an explicitly additive schema for `flowera_catalog_drafts` as exported by `catalogDraftSchema`, including its five columns and primary key. If table exists, compare and stop on drift. Creating it in the **working** YDB is a separate migration and is not approved by the source merge. Do not drop or rewrite it on rollback.
3. Reconstruct the tested package, verify the review SHA and exact archive digest. Deploy only after separately authorized maintenance window and verified limits. Keep `FLOWERA_CATALOG_DRAFTS_ENABLED` absent/disabled for the first stage. Before any route change, check anonymous login, working closed Gateway, confirmed previous reserve and read-only baseline health. No real orders or outbound MAX sends.
4. Prepare exact Gateway delta using `prepare_catalog_draft_gateway.py`: just GET `/cabinet/catalog` and GET/POST `/cabinet/api/catalog-draft`; no `/api/orders`, wildcard, auth or IAM changes. Keep prior specification for rollback. Verify the disabled routes deny access; all existing routes/settings remain equal.
5. Enable only after the separate isolated Gateway/Monium privacy positive-control gate, synthetic authorized editor validation and explicit production release approval. The shared editor saves drafts only; it does not publish prices or write public catalog data. Verify both owner sessions, denied unauthenticated/other roles, shared save conflict and unchanged published catalog; use synthetic test data and do not expose private session values. Do not automatically activate catalog notification queues.
6. Roll back to the verified reserve and prior Gateway spec if checks fail; retain any shared draft table/data. If rollback cannot be verified, stop and report rather than retry blindly. Confirm post-release actual working HUB on owners' devices and keep direct public order intake disabled pending its separate P0 gates.

Open blocker: isolated Monium project previously returned HTTP 404; support request pending. This is not evidence of a production outage or privacy leak. No new cloud expense, IAM, migration, route or release authorized by this document.
