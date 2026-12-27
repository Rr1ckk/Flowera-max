// Dedicated durable journal. The injected query must commit a serializable read-write transaction.
// No production connection, schema migration or permission changes in this module.
const validKey=key=>typeof key==="string"&&/^flowwow:\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(key)&&Number.isFinite(Date.parse(key.slice(8)))&&new Date(Date.parse(key.slice(8))).toISOString()===key.slice(8);
const allowed=new Set(["accepted","unknown","not-sent"]);
export function createFallbackJournal(run){
 if(typeof run!=="function")throw new Error("Missing journal transaction");
 return {
  async reserveAttempt(key){
   if(!validKey(key))throw new Error("Invalid fallback key");
   const rows=await run(`DECLARE $key AS Utf8;
$prior=SELECT generation FROM flowera_flowwow_fallback_attempts WHERE generation=$key;
$new=SELECT $key AS generation FROM (SELECT 1 AS marker) AS candidate WHERE NOT EXISTS (SELECT generation FROM $prior);
SELECT generation FROM $new;
INSERT INTO flowera_flowwow_fallback_attempts (generation,outcome,created_at,updated_at)
SELECT generation,'reserved'u AS outcome,CurrentUtcTimestamp() AS created_at,CurrentUtcTimestamp() AS updated_at FROM $new;`,{key});
   if(!Array.isArray(rows)||rows.length>1||(rows.length===1&&rows[0].generation!==key))throw new Error("Unverified reservation result");
   return rows.length===1;
  },
  async recordOutcome(key,outcome){
   if(!validKey(key)||!allowed.has(outcome))throw new Error("Invalid fallback outcome");
   const rows=await run(`DECLARE $key AS Utf8; DECLARE $outcome AS Utf8;
$allowed=SELECT generation FROM flowera_flowwow_fallback_attempts WHERE generation=$key AND (outcome='reserved'u OR outcome=$outcome);
SELECT generation FROM $allowed;
UPDATE flowera_flowwow_fallback_attempts ON SELECT generation,$outcome AS outcome,CurrentUtcTimestamp() AS updated_at FROM $allowed;`,{key,outcome});
   if(!Array.isArray(rows)||rows.length>1||(rows.length===1&&rows[0].generation!==key))throw new Error("Unverified outcome result");
   return rows.length===1;
  }
 };
}
