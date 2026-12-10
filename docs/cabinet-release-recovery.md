# Cabinet release recovery

Cloud writes are not triggered by ordinary code pushes. A deliberate release manifest change or manual dispatch starts the guarded deployment. YDB probe remains manual-only. Storefront publishing and offline unit tests remain enabled.

Verified active baseline d4eohia42bknqet44ipl was created by successful GitHub Actions run 48591073973, commit 5aaa40bdc60099de006933bde6aeaaa4a0442063. Its marketing package and reader were compared against the current candidate: only the administrator/founder display labels differ. The release checks the exact active version, origin, service account, deployment provenance and existing Lockbox reference; it preserves the previous immutable version for rollback. No database migration or role change is included. A new release must have its own reviewed baseline and manifest; repeated release against a different version must stop.

Finance remains unpublished. Direct GitHub YDB reads were denied; do not grant broad rights to fix this. Verify the existing runtime service account's database access and use an isolated transactional test before migration. The existing cloud login has not yet been verified for the founder account; the renamed manager label alone does not enable it.
