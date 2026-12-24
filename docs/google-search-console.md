# Flowera: candidate Search Console reader

This draft is server-only. It neither enables nor deploys any cabinet route,
scheduler, paid resource, or new permission. It uses only the exact Flowera URL
prefix and two read endpoints (search analytics and URL inspection).
All PR tests use simulated responses, never Google credentials.

Before integrating into the protected owner dashboard:
- Verify the authorized OAuth scope is exactly `webmasters.readonly` in the owner's
  Google settings; do not grant editing permissions. The service uses the exact
  configured URL-prefix only even if the Google user can read other properties.
- Rotate an exposed OAuth client secret; do not send any client secret, access
  token or refresh token through chat, repository contents, Pages, or CI logs.
- Register the rotated client ID/secret and the matching refresh token directly in
  existing protected secret storage after owner approval. Keep access tokens
  in server memory only. Bind the integration to an existing owner-only
  permission check before calling this adapter; never serve it through Pages.
- External OAuth apps in Testing may receive refresh tokens valid for only seven
  days. Verify the approved durable authorization method before enabling automatic
  refresh; stop on revoked credentials and show reauthorization required.
- Finalized Google metrics use Pacific calendar dates, with a three-day lag.
  Empty API rows mean insufficient data, not zero search traffic; errors mean
  data is unavailable. URL Inspection reflects Google's indexed version and
  cannot request indexing of products. Do not log queries or raw responses.
- The first integration should report totals and optionally check known published
  product IDs. Do not persist raw queries, automatically submit URLs or enable a
  scheduler until the owner agrees and the credential flow has been verified.

## Isolated owner UI candidate

The separate overlay reconstructs the reviewed #115 HUB branding package on top of #97, verifies
its pinned branding and marketing sources and changes one route import only. Two Google
modules are added; all other package entries must match the baseline. The new
wrapper checks both role and user ID before any network access. It keeps the existing
Yandex report and response headers, shows separately labeled Google dates, and
caches its 7/30-day totals for up to ten minutes. Missing credentials and Google
outages cannot turn into zero metrics or prevent the Yandex response.

This is not a release package for an assumed current production version: before
release, verify the actual active cabinet version and re-evaluate compatibility
with other pending marketing changes (including #102). No deployment workflow,
release manifest, production environment, secret references, or IAM rules have
been changed. A separate explicit approval and integration review are required.

Proposed secret environment references (values never in source code):
`FLOWERA_GOOGLE_SEARCH_CLIENT_ID`, `FLOWERA_GOOGLE_SEARCH_CLIENT_SECRET`,
`FLOWERA_GOOGLE_SEARCH_REFRESH_TOKEN`. Provision them through the existing
protected secret storage only; scopes and actual connectivity should be checked
in a protected test session before activating the live reader.

The branded archive test verifies that both owners see the Google block and the existing HUB logo and footer. This candidate does not attest to the active cloud version. Verify deployment metadata and protected secret references separately before any release.
