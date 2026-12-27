# Combined HUB compatibility (offline only)

PR #142 is the independently checked editor + icon candidate. PR #122 remains a
draft: the legacy pickup privacy preflight is not green and must not be bypassed.
This composition checks their interaction without merging #122, changing a runtime
module on main, deploying, or authorizing changes to live orders/notifications.

The two input worktrees are pinned. The editor archive must match its recorded
digest. The order review's existing exact four-module hashes and narrow reviewed
source transformations are mandatory. The combined archive preserves every other
byte and includes exactly the earlier eight added files. It is reconstructed
twice, tested after extraction, and discarded on the ephemeral runner.

The local database harness exercises baseline and combined order status,
reservation, duplicate submission, notification receipt retry and staff
routing, then private draft authorization and shared version conflicts using
the same disposable database. All orders, recipients, prices and sessions are
synthetic. No credentials, cloud data, outbound messaging or live Gateway
calls are used. This job does not grant permission for prod deploy, schema
migration, public orders or notifications. The production privacy/rollback
and explicit release approval requirements are unchanged.
