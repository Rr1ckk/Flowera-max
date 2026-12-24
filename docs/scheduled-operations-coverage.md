# Scheduled operations coverage (24 Dec 2026)

Refs #77. Read-only inspection of main Actions history in the 48-hour UTC window 2026-12-22 13:45:50–2026-12-24 13:45:50. Counts are observed run records, not a reconstruction of exact missed cron slots. Every observed scheduled run in the table completed successfully.

| Workflow | Configured | Nominal runs | Observed | Largest gap between observed runs |
| --- | --- | ---: | ---: | ---: |
| Sync Flowwow catalog | 6 hours | 8 | 7 | 553 min |
| Catalog notifications | 30 min | 96 | 8 | 476 min |
| Retry pending MAX notifications | 15 min | 192 | 8 | 429 min |

Latest checked sync [51597666131](https://github.com/Rr1ckk/Flowera-max/actions/runs/51597666131) validated and saved 155 catalog entries / 147 exportable offers. Subsequent Pages run [51597712055](https://github.com/Rr1ckk/Flowera-max/actions/runs/51597712055) validated and deployed successfully. This confirms a successful release event, not per-item freshness or full parity.

Latest checked retry [51553193385](https://github.com/Rr1ckk/Flowera-max/actions/runs/51553193385) acknowledged the private handler, not receipt by any particular owner. Latest checked catalog notice [51548286056](https://github.com/Rr1ckk/Flowera-max/actions/runs/51548286056) reported that the active release did not meet its activation guard, so this successful run skipped the handler. Which runtime condition differed remains unverified. Do not remove the guard or resend manually.

GitHub documents that [scheduled jobs may be delayed or dropped](https://docs.github.com/en/actions/how-tos/troubleshoot-workflows#scheduled-workflows-running-at-unexpected-times). This is a plausible contributor, not proof of the reason for every observed gap.

## Monitor

`flowera-scheduled-coverage.yml` runs offline tests on PRs. Its separate manual report on trusted main reads metadata for only the four workflows with ephemeral actions:read access. It reports 48-hour counts, gaps, latest success, and whether a subsequent Pages success was observed. It does not interpret skipped handlers as delivery proof and never fetches logs, dispatches tasks, writes catalog data, sends notifications or touches cloud. Report errors are inconclusive; anomalies in a complete snapshot remain report findings rather than failed jobs. No schedule or alerts were added to avoid repeated failure emails and shared scheduler dependence.

For reliable unattended monitoring, use a separately authorized independent scheduler (not GitHub cron alone), on a low-frequency window. Alert only on first state change and recovery, retain aggregate state, and never invoke retry or sync from the observer until independently approved. Investigate activation-marker mismatch read-only first. Existing Flowwow read-only observation/fallback work and draft #82 must be reviewed before any new cloud worker is activated.
