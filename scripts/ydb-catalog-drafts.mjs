// Private shared owner draft. The supplied run must execute all statements in
// ONE serializable read-write transaction, returning native result-set arrays.
// Session hash must be derived by the server from the authenticated session.
// Schema is exported for a future explicitly authorized migration; no DDL here.
import {normalizeCatalogDraft,maxDraftBytes} from './catalog-draft-core.mjs';
const fail=code=>Object.assign(Error(code),{code});
const draftKey='catalog';
const owners=new Set(['owner','founder']);
const actorSql="$actor=SELECT a.employee_id AS actor_id FROM staff_sessions AS s INNER JOIN staff_accounts AS a ON s.employee_id=a.employee_id WHERE s.session_hash=$session AND s.expires_at>CurrentUtcTimestamp() AND s.auth_method='password'u AND a.active=true AND a.password_version=s.password_version AND a.role='owner'u AND (a.employee_id='owner'u OR a.employee_id='founder'u);\n$actorCount=SELECT COUNT(*) AS n FROM $actor;\n$authorized=SELECT a.actor_id AS actor_id FROM $actor AS a CROSS JOIN $actorCount AS c WHERE c.n=1ul;";
export const catalogDraftSchema=["CREATE TABLE IF NOT EXISTS flowera_catalog_drafts (draft_key Utf8 NOT NULL, payload_json Utf8 NOT NULL, version Uint64 NOT NULL, updated_by Utf8 NOT NULL, updated_at Timestamp NOT NULL, PRIMARY KEY(draft_key));"];
function sessionCheck(s){if(typeof s!=='string'||!/^[0-9a-f]{64}$/.test(s))throw fail('FORBIDDEN')}
function integer(n){
 if(typeof n==='string'&&!/^\d+$/.test(n)||!['string','number','bigint'].includes(typeof n))throw fail('UNAVAILABLE');
 const v=Number(n);if(!Number.isSafeInteger(v)||v<0)throw fail('UNAVAILABLE');return v;
}
function count(set){if(!Array.isArray(set)||set.length!==1||!set[0])throw fail('UNAVAILABLE');return integer(set[0].n)}
function authorized(sets){if(!Array.isArray(sets)||sets.length!==2)throw fail('UNAVAILABLE');if(count(sets[0])!==1)throw fail('FORBIDDEN')}
function decode(row){
 try{
  if(!row||row.draft_key!==draftKey||!owners.has(row.updated_by)||typeof row.payload_json!=='string'||Buffer.byteLength(row.payload_json,'utf8')>maxDraftBytes)throw Error();
  const version=integer(row.version);if(version<1)throw Error();
  return {draft:normalizeCatalogDraft(JSON.parse(row.payload_json)),version,updatedBy:row.updated_by};
 }catch{throw fail('UNAVAILABLE')}
}
export function createYdbCatalogDrafts({run}){
 if(typeof run!=='function')throw TypeError('Missing transaction runner');
 async function execute(values,query){
  try{return await run(Object.keys(values).map(k=>`DECLARE $${k} AS Utf8;`).join('\n')+'\n'+actorSql+'\n'+query,Object.fromEntries(Object.entries(values).map(([k,v])=>['$'+k,v])))}catch{throw fail('UNAVAILABLE')}
 }
 async function get(session){
  sessionCheck(session);
  const sets=await execute({session,key:draftKey},[
   'SELECT COUNT(*) AS n FROM $actor;',
   'SELECT d.draft_key AS draft_key,d.payload_json AS payload_json,d.version AS version,d.updated_by AS updated_by FROM flowera_catalog_drafts AS d CROSS JOIN $authorized AS a WHERE d.draft_key=$key LIMIT 2;'
  ].join('\n'));
  authorized(sets);
  if(!Array.isArray(sets[1])||sets[1].length>1)throw fail('UNAVAILABLE');
  return sets[1].length?decode(sets[1][0]):{draft:null,version:0,updatedBy:null};
 }
 async function save(session,input,{expectedVersion}={}){
  sessionCheck(session);
  if(!Number.isSafeInteger(expectedVersion)||expectedVersion<0||expectedVersion>=Number.MAX_SAFE_INTEGER)throw fail('BAD_REQUEST');
  const draft=normalizeCatalogDraft(input);
  const sets=await execute({session,key:draftKey,expected:String(expectedVersion),payload:JSON.stringify(draft)},[
   '$current=SELECT draft_key,version FROM flowera_catalog_drafts WHERE draft_key=$key;',
   '$currentCount=SELECT COUNT(*) AS n FROM $current;',
   '$allowed=SELECT a.actor_id AS actor_id FROM $authorized AS a CROSS JOIN $currentCount AS c WHERE c.n=0ul AND CAST($expected AS Uint64)=0ul UNION ALL SELECT a.actor_id AS actor_id FROM $authorized AS a CROSS JOIN $current AS d WHERE d.version=CAST($expected AS Uint64) AND d.version>0ul;',
   'SELECT COUNT(*) AS n FROM $actor;',
   'SELECT actor_id FROM $allowed;',
   'UPSERT INTO flowera_catalog_drafts (draft_key,payload_json,version,updated_by,updated_at) SELECT $key AS draft_key,$payload AS payload_json,Unwrap(CAST($expected AS Uint64))+1ul AS version,Unwrap(actor_id) AS updated_by,CurrentUtcTimestamp() AS updated_at FROM $allowed;'
  ].join('\n'));
  authorized(sets);
  if(!Array.isArray(sets[1])||sets[1].length>1)throw fail('UNAVAILABLE');
  if(!sets[1].length)throw fail('CONFLICT');
  if(!owners.has(sets[1][0]?.actor_id))throw fail('UNAVAILABLE');
  return {draft,version:expectedVersion+1,updatedBy:sets[1][0].actor_id};
 }
 return {get,save};
}
