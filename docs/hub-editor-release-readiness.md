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


## 28.12.2026 — baseline after icon-only release #147

Successful release [52281479780](https://github.com/Rr1ckk/Flowera-max/actions/runs/52281479780) created ACTIVE version `d4efgcm12tsf9k9mjrf2` and verified guest HTML containing the approved icon. The known deployed artifact SHA256 is `4ba7633c2d9f3774b6196f4be71ff1a3ad9974a4baee2ad03f5a5a34638fe0bb`. The prior reserved version is now a rollback anchor, not the active version. Reconstruct the released artifact and compare the combined package directly to it; the icon and decorator must remain byte-identical, and baseline YDB compatibility tests must use the released icon artifact. This is an offline check, not fresh production metadata, privacy certification or approval to stage/migrate/enable the editor. Before the next release establish a verified rollback anchor for the then-current version; do not overwrite the existing reserve. Do not change any cloud data or routes here.


## 28.12.2026 — isolated combined candidate evidence and closed editor release gate (#77, #148)

This section supersedes the earlier pending-Monium statement and the obsolete
pre-icon active baseline above. It does not authorize a live action.

### Evidence already available (do not rerun)

- Main `daf44b7d33059cc77c3fd890404bb26bd1c7c4a9`; #148 CI
  [52282000620](https://github.com/Rr1ckk/Flowera-max/actions/runs/52282000620)
  and [52282000495](https://github.com/Rr1ckk/Flowera-max/actions/runs/52282000495)
  succeeded. Combined ZIP SHA-256:
  `edc7a8da82142866fb1dda1e9cab65cd9c21e8c686652ecb30ac0a853b2a5084`.
  Published icon ZIP SHA-256:
  `4ba7633c2d9f3774b6196f4be71ff1a3ad9974a4baee2ad03f5a5a34638fe0bb`.
- Prior isolated cloud session's final report (28 Dec, ~20:10 Ulyanovsk):
  archive digest matched the reviewed archive; guest HTML included the icon;
  draft API returned 401 to a guest and 403 to a manager; synthetic owner 1
  saved and synthetic owner 2 read the same version. Monium had ten Gateway
  records; the URL positive-control marker was present, no synthetic body,
  Authorization or cookie markers were found in the examined messages,
  labels or metadata. Gateway, function, YDB and two test service accounts
  were removed; all four resource lists were empty. Reported cost below
  the authorized 1 RUB cap; final billing is not independently confirmed.
  This is a retained session summary, not a fresh inspection of raw logs;
  exact test harness/wrapper configuration and full runtime exception paths
  are not independently verified in this turn. Do not infer historical
  log privacy, actual owner production access, all routes, or full P0.
- Earlier offline evidence covers concurrent version conflicts, authorization,
  existing order compatibility and the closed mobile checkout. No new
  tests or cloud requests are required to re-establish those results.
- Latest documented rollback anchor: `hub-icon-reserve-20261228` on the
  icon-only version `d4efgcm12tsf9k9mjrf2` (then also `$latest`);
  older `hub-reserve-20261225` remains separate. Reserve existence is not
  an executed restore. Check actual metadata immediately before any mutation.
- #122 is still draft. Its historical pickup preflight is pinned to an older
  activation and remains blocking for that release; do not invoke or bypass
  its production workflow. The pinned combined overlay's order-service source
  explicitly discards pickup recipient/recipientphone/address, and #148 tested
  the combined baseline. Use the current combined release-specific gate,
  explicitly review the four order module changes against the closed baseline
  before authorizing that release, and retain the historical/privacy gate
  for any separately scoped change or public launch.

### Pending live gate; fail closed

No new defect in the tested editor has been established. The remaining items
are release actions and actual owner acceptance. No public order intake, real
notifications, finance overlay #57, catalog publication or employee onboarding
is part of this release. The editor is shared **draft-only**: a save is not a
Flowwow, Pages, VK or price publication.

1. **Read-only immediate preflight:** confirm the current active icon-only
   version, reserve tag above, function private, runtime/service identity,
   secret references, resources/limits and environment fingerprint (never
   print values), function logging disabled, and unchanged Gateway with its
   seven cabinet paths plus static GET root. Confirm no public order route,
   no wildcard and no new permission. Save the exact existing Gateway spec
   privately with its SHA-256; do not commit it. Describe the existing YDB
   schema only, not customer rows; ensure the two owner accounts are active
   and password-authenticated without reading their credentials. Check the
   affected existing resource quotas/billing; no new paid resource or limit
   increase. Stop on drift, absent access, ambiguous state, or an unreviewed
   change. Recheck just before each mutation; prevent concurrent releases.
2. **Artifact and approval:** use only the exact combined ZIP SHA above;
   if the archive is gone, reconstruct from the pinned sources using the
   reviewed deterministic builders and compare the resulting digest. Do not
   substitute main, rerun successful scenario suites, or publish an archive
   of different bytes. The existing icon-only release workflow is not a
   combined deployment workflow and must not be repurposed by changing its
   manifest. A guarded combined release command/workflow still needs to be
   prepared/reviewed if execution is automated. Explicit owner approval of
   the exact version, scope, staging, migration and rollback is required
   before production actions. A source PR merge is not approval.
3. **Stage A — approved disabled package:** deploy a new version with the
   same settings and existing routes, only the reviewed ZIP delta; keep
   `FLOWERA_CATALOG_DRAFTS_ENABLED` absent or not equal to `1`. Verify
   active metadata, private function, closed intake, guest icon/login,
   existing owner navigation and unaffected old routes. Do not create
   real orders, send messages or repeat cloud scenario suites. Stop before
   proceeding if any check fails.
4. **Stage B — separately authorized additive migration:** inspect the
   working YDB table description. If absent, create only the table exported
   by `catalogDraftSchema` in `scripts/ydb-catalog-drafts.mjs`:
   `flowera_catalog_drafts(draft_key Utf8 NOT NULL PRIMARY KEY,
   payload_json Utf8 NOT NULL, version Uint64 NOT NULL,
   updated_by Utf8 NOT NULL, updated_at Timestamp NOT NULL)`.
   Compare all five columns, types, non-nullability, key and schema options;
   if existing and exact, no DDL is necessary; any drift means stop. No
   migration to other tables, backfill, deletion, IAM or new database.
5. **Stage C — approved private routes:** run the existing offline
   `prepare_catalog_draft_gateway.py` against the exact captured spec and
   digest, verify only GET /cabinet/catalog and GET+POST
   /cabinet/api/catalog-draft are added, all old paths/settings equal and
   integration/SA unchanged. Apply only this delta after approval with the
   flag still disabled; confirm the editor routes are 404 and retain the
   previous spec. No wildcard or public /api paths.
6. **Stage D — approved enablement and acceptance:** create a version of the
   same digest/settings with only `FLOWERA_CATALOG_DRAFTS_ENABLED=1`;
   check guest denial, login, both owners' read/navigation, icon and unchanged
   published catalog. The already passed synthetic shared-save/conflict tests
   are not repeated; actual owner draft save is an acceptance step only with
   their agreement (no real assortment/price publishing, no synthetic rows
   overwriting business drafts). If owners cannot sign in or agreement is
   missing, do not mark MVP complete. Verify the public intake remains closed.

### Rollback (scope to be included in owner approval)

- Stop further stages on any incorrect status, access leak, route drift,
  package/settings mismatch, schema mismatch, failed owner access, unintended
  public publication or unknown cloud operation outcome. Read actual latest
  and Gateway state first; never retry a create/update blindly.
- If editor access is enabled, disable it using a verified version or restore
  the exact captured closed Gateway specification; if safe to proceed and
  original spec/anchor still match, restore the exact icon-only reserve
  `hub-icon-reserve-20261228` as latest using a supported version-copy
  operation with the original settings. Do not move or overwrite either
  reserve. Verify ACTIVE status, private function, original 7 cabinet paths
  + static root, guest icon/login and closed public intake. If the failed
  deployment outcome or concurrent changes are unclear, stop and inspect
  before any operation. Rollback is not considered successful without
  post-restore checks.
- Leave the additive table and all draft/order history intact. Never restore
  a stale database snapshot, drop the table, rewrite orders or roll back
  balances. If the failure cannot be contained without those actions, stop
  and request a distinct recovery decision.
- Residual P0: historical and full real-runtime log/privacy verification,
  existing order/notification production behavior, actual mobile owner
  acceptance and public intake gates remain open. The previous report
  does not settle them and this release must not switch public orders on.
