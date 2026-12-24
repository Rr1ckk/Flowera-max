# Gateway log privacy — isolated Monium verification plan

Status: P0 open (#77). No production log queries, no resource creation, no IAM change, no messages, no order writes, no release.

## What the evidence says

- Closed release run [49372518107](https://github.com/Rr1ckk/Flowera-max/actions/runs/49372518107) and read-only audit [49376054363](https://github.com/Rr1ckk/Flowera-max/actions/runs/49376054363) were successful on 14 Dec 2026. At that time function logging was disabled, Gateway logging was enabled; absence of customer data in log entries was not established.
- The previous [49382881544](https://github.com/Rr1ckk/Flowera-max/actions/runs/49382881544) installed the SDK successfully and failed on a cloud metadata HTTP 503 before confirming a synthetic request. The historical failing endpoint was not recorded. Do not equate 503 with a privacy incident or proof of a specific backend fault.
- Yandex documentation, updated 1 Dec 2026, states the legacy Cloud Logging API is no longer available for reading/writing; Monium is the replacement. Existing log access in Monium is described separately from historical exports. The read-only metadata script intentionally stops without a privacy pass.

## Before any real isolated test (separate authorization)

1. Review expected costs, duration and cleanup responsibilities; do not assume any paid usage is authorized. Use a disposable project/folder and distinct test Gateway with no production service account, database, MAX endpoint, or existing log destination. Confirm its identity and effective inherited access before sending anything. Keep the public catalogue and working Gateway unchanged.
2. Prefer an existing authorized reader restricted to the isolated project. If none, propose the documented `monium.logs.reader` role for that project only, for separate approval. Never grant broad folder/cloud editor or access to production data just to complete testing. Revoke temporary access and remove disposable resources only after approved cleanup.
3. Match the deployed candidate's relevant Gateway specification, integration, Function logging state and error paths in the disposable environment; compare nonsecret configuration and package digests. Route requests to an isolated harmless backend with no YDB, MAX or external side effect. Do not use any real name, address, phone, token, session or order ID.

## Evidence contract

- Generate unique synthetic correlation controls and distinct sensitive-field canaries for body contact fields, authorization/session headers and cookies. Do not put sensitive-field canaries into the request URL or use real credentials. Make a separate known observable correlation control for each test: accepted harmless response, validation error, unauthorized request and controlled backend error. Verify expected response and correlation at the test boundary, not just HTTP status.
- Query only the disposable project and the verified test gateway's service/cluster labels in a short explicit UTC time window. Monium selectors support conjunctions and message/meta substring matching. Discover the isolated labels from the disposable resource and independently confirm query scope; do not guess production label names. Use only approved Monium interfaces. Do not query or export production logs, traces or sessions.
- Prove each control reached the intended log destination (allow for ingestion delay). Inspect all matching isolated rows, including structured metadata, labels, messages and encoded forms of synthetic canaries; do not search only the message field. Confirm result completeness and all pages. No control, incomplete results, truncated data, unknown schema, service error or scope mismatch means inconclusive. Positive sensitive-field match means failure. Do not accept zero matches without positive controls.
- Retain only the non-sensitive aggregate verdict, scenario coverage, timestamps, package/configuration fingerprints and explicit limitations. Never print raw logs, headers, cookies, canary values or credentials into CI, PR comments or artifacts.
- A clean isolated test is evidence for that configuration only. It cannot certify old logs, every log destination or actual production privacy. Before any separately approved closed release, re-check live protected Gateway and Function metadata using safe GETs; confirm parity and agree on the handling of historical logs. Do not enable public intake on the basis of metadata or isolated evidence alone.

## Official documentation

- [Cloud Logging migration to Monium](https://yandex.cloud/ru/docs/logging/migration-to-monium)
- [Monium log query language](https://yandex.cloud/ru/docs/monium/logs/query)
- [Monium log explorer](https://yandex.cloud/ru/docs/monium/logs/logs-explorer)
- [Monium access management](https://yandex.cloud/ru/docs/monium/security/index)
- [API Gateway log configuration](https://yandex.cloud/ru/docs/api-gateway/operations/api-gw-logs-write)
