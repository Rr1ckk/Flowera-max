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
