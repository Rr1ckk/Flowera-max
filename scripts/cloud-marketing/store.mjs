import {randomUUID} from "node:crypto";

const activeOwner = `SELECT a.employee_id AS id
FROM staff_sessions AS s INNER JOIN staff_accounts AS a ON s.employee_id=a.employee_id
WHERE s.session_hash=$session AND s.expires_at>CurrentUtcTimestamp()
AND s.auth_method='password'u AND a.employee_id='owner'u AND a.role='owner'u
AND a.active=true AND a.password_version=s.password_version`;

export function createYdbMarketing(run) {
  async function read() {
    const rows = await run("SELECT revision,payload FROM marketing_queue WHERE queue_key='vk-stories'u;", {});
    if (rows.length !== 1) throw new Error("Marketing schema unavailable");
    return {revision: rows[0].revision, items: JSON.parse(rows[0].payload)};
  }

  async function commit(revision, items, {session = null, media = null} = {}) {
    const payload = JSON.stringify(items);
    // Keep the state comfortably below the per-value limit. Never drop history.
    if (Buffer.byteLength(payload) > (media ? 750_000 : 1_500_000)) throw new Error("Marketing queue capacity");
    const parameters = {previous: revision, revision: randomUUID(), payload};
    if (session !== null) parameters.session = session;
    if (media) Object.assign(parameters, {digest: media.digest, jpeg: media.jpeg});
    const declarations = Object.keys(parameters).map(key => `DECLARE $${key} AS Utf8;`).join("\n");
    const owner = session === null ? "" : `$actor = ${activeOwner};`;
    const authorized = session === null ? "" : " CROSS JOIN $actor AS actor";
    const saveMedia = media ? `
UPSERT INTO marketing_media (digest, jpeg_base64)
SELECT $digest, $jpeg FROM $allowed;` : "";
    // run executes all statements in one serializable read-write transaction.
    const rows = await run(`${declarations}
${owner}
$allowed = SELECT q.queue_key AS queue_key FROM marketing_queue AS q${authorized}
WHERE q.queue_key='vk-stories'u AND q.revision=$previous;
SELECT COUNT(*) AS n FROM $allowed;
${saveMedia}
UPSERT INTO marketing_queue (queue_key,revision,payload)
SELECT queue_key,$revision,$payload FROM $allowed;`, parameters);
    return Number(rows[0]?.n) === 1;
  }

  async function media(digest) {
    const rows = await run("DECLARE $digest AS Utf8; SELECT jpeg_base64 FROM marketing_media WHERE digest=$digest;", {digest});
    return rows.length === 1 ? Buffer.from(rows[0].jpeg_base64, "base64") : null;
  }

  return {read, commit, media};
}
