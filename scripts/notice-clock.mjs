// Private timer-only build. IAM on the function is the authentication boundary.
// Payload selects a job, it is not a credential.
export function parseTick(event, enabled, now = Date.now()) {
  if (enabled !== "approved" || !Array.isArray(event?.messages) ||
      event.messages.length !== 1 || Object.keys(event).some(k => k !== "messages")) return null;
  const message = event.messages[0];
  const meta = message?.event_metadata;
  const job = message?.details?.payload;
  const time = Date.parse(meta?.created_at);
  if (meta?.event_type !== "yandex.cloud.events.serverless.triggers.TimerMessage" ||
      typeof meta.event_id !== "string" || !meta.event_id.trim() ||
      (job !== "catalog" && job !== "max") || !Number.isFinite(time) ||
      time > now + 30000 || now - time >= 300000) return null;
  const period = job === "catalog" ? 900000 : 300000;
  return {job, slot:Math.floor(time / period) * period};
}

const params = "DECLARE $job AS Utf8; DECLARE $slot AS Uint64;";
export function clockStore(run) {
  return {
    async start(tick) {
      // Both rows are seeded by the migration. Missing row fails closed.
      const rows = await run(params + `
        $ready = SELECT job FROM flowera_notice_clock
          WHERE job=$job AND last_slot < $slot AND
            (busy_until IS NULL OR busy_until <= CurrentUtcTimestamp());
        SELECT job FROM $ready;
        UPDATE flowera_notice_clock ON SELECT job,$slot AS last_slot,
          CurrentUtcTimestamp() AS last_start,'running'u AS state,
          Unwrap(CurrentUtcTimestamp()+Interval('PT2M')) AS busy_until FROM $ready;
      `, tick);
      return rows.length === 1;
    },
    finish(tick, ok) {
      return run(params + `
        UPDATE flowera_notice_clock SET busy_until=NULL,
          state=${ok ? "'ok'u,last_success=CurrentUtcTimestamp()" : "'failed'u"}
          WHERE job=$job AND last_slot=$slot;
      `, tick);
    }
  };
}

export async function executeTick(tick, db, work) {
  if (!await db.start(tick)) return "skipped";
  let ok = false;
  try {
    ok = await work() === true;
  } catch {
    // Never propagate provider responses, tokens or order data.
  }
  await db.finish(tick, ok);
  return ok ? "ok" : "failed";
}
