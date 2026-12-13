// Private YDB daily ledger adapter. run(yql,params) MUST return an array
// of native result-set row arrays from ONE serializable read-write transaction.
// Never accept a session hash or actor identity from untrusted form fields.
import {normalizeDaily,periodMetrics,validDay,cityDay,defaultDailyTarget,validDailyTarget,validPlanMonth} from "./finance-core.mjs";
import {randomUUID} from "node:crypto";
const fail=code=>Object.assign(Error(code),{code});
const validSession=s=>typeof s==="string"&&/^[0-9a-f]{64}$/.test(s);
const actorSql="$actor=SELECT a.employee_id AS actor_id FROM staff_sessions AS s INNER JOIN staff_accounts AS a ON s.employee_id=a.employee_id WHERE s.session_hash=$session AND s.expires_at>CurrentUtcTimestamp() AND s.auth_method='password'u AND a.active=true AND a.password_version=s.password_version AND ((a.role='owner'u AND (a.employee_id='owner'u OR a.employee_id='founder'u)) OR (a.role='manager'u AND a.employee_id!='owner'u AND a.employee_id!='founder'u));";
const ownerSql="$owner=SELECT actor_id FROM $actor WHERE actor_id IN ('owner'u,'founder'u);";
const params=o=>Object.fromEntries(Object.entries(o).map(([k,v])=>["$"+k,v]));
const declaration=o=>Object.keys(o).map(k=>"DECLARE $"+k+" AS Utf8;").join("\n");
export const financeSchema=[
 "CREATE TABLE IF NOT EXISTS finance_days (day_key Utf8 NOT NULL, record_json Utf8 NOT NULL, version Uint64 NOT NULL, updated_by Utf8 NOT NULL, updated_at Timestamp NOT NULL, PRIMARY KEY(day_key));",
 "CREATE TABLE IF NOT EXISTS finance_audit (event_id Utf8 NOT NULL, day_key Utf8 NOT NULL, actor_id Utf8 NOT NULL, version Uint64 NOT NULL, previous_json Utf8, record_json Utf8 NOT NULL, created_at Timestamp NOT NULL, PRIMARY KEY(event_id));",
 "CREATE TABLE IF NOT EXISTS finance_plan_months (month_key Utf8 NOT NULL, target Uint64 NOT NULL, version Uint64 NOT NULL, updated_by Utf8 NOT NULL, updated_at Timestamp NOT NULL, PRIMARY KEY(month_key));"
];
function integer(n){
 const value=typeof n==="bigint"||typeof n==="string"?Number(n):n;
 if(!Number.isSafeInteger(value)||value<0)throw fail("UNAVAILABLE");
 return value;
}
function count(set){if(!Array.isArray(set)||set.length!==1)return -1;return integer(set[0].n)}
function decode(row,today){
 if(!row||typeof row.record_json!=="string"||row.record_json.length>8192)throw fail("UNAVAILABLE");
 try{
  const record=normalizeDaily(JSON.parse(row.record_json),today),version=integer(row.version);
  if(record.date!==row.day_key||version<1)throw Error();
  return {record,version};
 }catch{throw fail("UNAVAILABLE")}
}
export function createYdbFinance({run,clock=()=>new Date(),eventId=randomUUID}){
 if(typeof run!=="function")throw TypeError("Missing transaction runner");
 const execute=(values,query)=>run(declaration(values)+"\n"+actorSql+"\n"+query,params(values));
 const sessionCheck=s=>{if(!validSession(s))throw fail("FORBIDDEN")};
 async function list(session,{from,to}={}){
  sessionCheck(session);const today=cityDay(clock());
  if(!validDay(from)||!validDay(to)||from>to||to>today||(Date.parse(to)-Date.parse(from))/86400000>=366)throw fail("BAD_REQUEST");
  const month=from.slice(0,7);
  const sets=await execute({session,from,to,month},[
   "SELECT COUNT(*) AS n FROM $actor;",
   "SELECT d.day_key AS day_key,d.record_json AS record_json,d.version AS version FROM finance_days AS d CROSS JOIN $actor AS actor WHERE d.day_key >= $from AND d.day_key <= $to ORDER BY d.day_key LIMIT 367;",
   "SELECT p.target AS target,p.version AS version FROM finance_plan_months AS p CROSS JOIN $actor AS actor WHERE p.month_key=$month;"
  ].join("\n"));
  if(!Array.isArray(sets)||sets.length!==3)throw fail("UNAVAILABLE");
  if(count(sets[0])!==1)throw fail("FORBIDDEN");
  if(!Array.isArray(sets[1])||sets[1].length>366)throw fail("UNAVAILABLE");
  const entries=sets[1].map(row=>decode(row,today));
  if(!Array.isArray(sets[2])||sets[2].length>1)throw fail("UNAVAILABLE");
  const plan=sets[2].length?{target:integer(sets[2][0].target),version:integer(sets[2][0].version)}:{target:defaultDailyTarget,version:0};
  if(!validDailyTarget(plan.target)||(sets[2].length&&plan.version<1))throw fail("UNAVAILABLE");
  const summary=periodMetrics(entries.map(x=>x.record),{from,to,today,target:plan.target});
  return {entries,summary,plan};
 }
 async function save(session,input,{expectedVersion}={}){
  sessionCheck(session);const today=cityDay(clock());
  if(!Number.isSafeInteger(expectedVersion)||expectedVersion<0||expectedVersion>=Number.MAX_SAFE_INTEGER)throw fail("BAD_REQUEST");
  const record=normalizeDaily(input,today),event=eventId();
  if(typeof event!=="string"||!/^[A-Za-z0-9_-]{1,80}$/.test(event))throw fail("UNAVAILABLE");
  const sets=await execute({session,day:record.date,expected:String(expectedVersion),record:JSON.stringify(record),event},[
   "$current=SELECT day_key,record_json,version FROM finance_days WHERE day_key=$day;",
   "$currentCount=SELECT COUNT(*) AS n FROM $current;",
   "$allowed=SELECT a.actor_id AS actor_id,$day AS day_key FROM $actor AS a CROSS JOIN $currentCount AS c WHERE c.n=0ul AND CAST($expected AS Uint64)=0ul UNION ALL SELECT a.actor_id AS actor_id,d.day_key AS day_key FROM $actor AS a CROSS JOIN $current AS d WHERE d.version=CAST($expected AS Uint64) AND d.version>0ul;",
   "SELECT COUNT(*) AS n FROM $actor;",
   "SELECT COUNT(*) AS n FROM $allowed;",
   "INSERT INTO finance_audit (event_id,day_key,actor_id,version,previous_json,record_json,created_at) SELECT $event AS event_id,$day AS day_key,Unwrap(a.actor_id) AS actor_id,Unwrap(CAST($expected AS Uint64))+1ul AS version,d.record_json AS previous_json,$record AS record_json,CurrentUtcTimestamp() AS created_at FROM $allowed AS a LEFT JOIN $current AS d ON a.day_key=d.day_key;",
   "UPSERT INTO finance_days (day_key,record_json,version,updated_by,updated_at) SELECT $day AS day_key,$record AS record_json,Unwrap(CAST($expected AS Uint64))+1ul AS version,Unwrap(actor_id) AS updated_by,CurrentUtcTimestamp() AS updated_at FROM $allowed;"
  ].join("\n"));
  if(!Array.isArray(sets)||sets.length!==2)throw fail("UNAVAILABLE");
  if(count(sets[0])!==1)throw fail("FORBIDDEN");
  if(count(sets[1])!==1)throw fail("CONFLICT");
  return {record,version:expectedVersion+1};
 }
 async function savePlan(session,{month,target,expectedVersion}={}){
  sessionCheck(session);const today=cityDay(clock());
  if(!validPlanMonth(month)||month>today.slice(0,7)||!validDailyTarget(target)||!Number.isSafeInteger(expectedVersion)||expectedVersion<0||expectedVersion>=Number.MAX_SAFE_INTEGER)throw fail("BAD_REQUEST");
  const sets=await execute({session,month,target:String(target),expected:String(expectedVersion)},[
   ownerSql,
   "$current=SELECT month_key,version FROM finance_plan_months WHERE month_key=$month;",
   "$currentCount=SELECT COUNT(*) AS n FROM $current;",
   "$allowed=SELECT a.actor_id AS actor_id FROM $owner AS a CROSS JOIN $currentCount AS c WHERE c.n=0ul AND CAST($expected AS Uint64)=0ul UNION ALL SELECT a.actor_id AS actor_id FROM $owner AS a CROSS JOIN $current AS p WHERE p.version=CAST($expected AS Uint64) AND p.version>0ul;",
   "SELECT COUNT(*) AS n FROM $owner;",
   "SELECT COUNT(*) AS n FROM $allowed;",
   "UPSERT INTO finance_plan_months (month_key,target,version,updated_by,updated_at) SELECT $month AS month_key,Unwrap(CAST($target AS Uint64)) AS target,Unwrap(CAST($expected AS Uint64))+1ul AS version,Unwrap(actor_id) AS updated_by,CurrentUtcTimestamp() AS updated_at FROM $allowed;"
  ].join("\n"));
  if(!Array.isArray(sets)||sets.length!==2)throw fail("UNAVAILABLE");
  if(count(sets[0])!==1)throw fail("FORBIDDEN");
  if(count(sets[1])!==1)throw fail("CONFLICT");
  return {target,version:expectedVersion+1};
 }
 return {list,save,savePlan};
}
