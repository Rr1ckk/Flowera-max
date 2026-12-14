// YDB staff adapter for the existing Flowera cabinet. No real account data.
// run(yql, params) must execute one serializable read-write transaction and
// return the first result set as native rows. Bind every parameter as Utf8.
import {randomUUID,randomBytes,createHash} from 'node:crypto';
import {normalizeLogin,hashPassword,verifyPassword} from './password-auth.mjs';

const roleSet=new Set(['owner','manager','florist']);
const ownerIds=new Set(['owner','founder']);
const noticePrefix='notice:max:';
const fail=code=>Object.assign(new Error(code),{code});
const validHash=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
const hash=x=>createHash('sha256').update(x).digest('hex');
const declarations=keys=>keys.map(k=>'DECLARE $'+k+' AS Utf8;').join('\n');
const params=obj=>Object.fromEntries(Object.entries(obj).map(([k,v])=>['$'+k,v]));
const principalSelect=`SELECT a.employee_id AS id,a.name AS name,a.role AS role,a.active AS active
FROM staff_sessions AS s INNER JOIN staff_accounts AS a ON s.employee_id=a.employee_id
WHERE s.session_hash=$session AND s.expires_at>CurrentUtcTimestamp()
AND s.auth_method='password'u AND a.active=true AND a.password_version=s.password_version`;
function principal(rows){
 if(!Array.isArray(rows)||rows.length!==1)return null;
 const a=rows[0];
 if(a.active!==true||!roleSet.has(a.role)||typeof a.id!=='string'||!a.id||typeof a.name!=='string')return null;
 if((a.role==='owner')!==ownerIds.has(a.id))return null;
 return {id:a.id,name:a.name,role:a.role,active:true};
}
export function createYdbStaff({run,attempt}){
 if(typeof run!=='function'||typeof attempt!=='function')throw TypeError('Dependencies required');
 const execute=(keys,sql,values)=>run(declarations(keys)+'\n'+sql,params(values));
 async function session(session){
  if(!validHash(session))return null;
  return principal(await execute(['session'],principalSelect+';', {session}));
 }
 async function login(raw,password){
  const login=normalizeLogin(raw);
  if(!login||typeof password!=='string'||Buffer.byteLength(password)>256)throw fail('UNAUTHORIZED');
  if(!await attempt())throw fail('RATE_LIMIT');
  const rows=await execute(['login','identity'],`SELECT a.employee_id AS id,a.password_hash AS passwordHash,a.role AS role,a.active AS active
 FROM staff_accounts AS a INNER JOIN staff_identities AS i ON a.employee_id=i.employee_id
 WHERE i.identity_key=$identity AND a.login=$login;`,{login,identity:'login:'+login});
  const a=Array.isArray(rows)&&rows.length===1?rows[0]:null;
  const valid=await verifyPassword(password,a?.passwordHash);
  if(!valid||!a||a.active!==true||!roleSet.has(a.role)||typeof a.id!=='string'||!a.id||(a.role==='owner')!==ownerIds.has(a.id))throw fail('UNAUTHORIZED');
  const token=randomBytes(32).toString('base64url'),session=hash(token);
  const created=await execute(['id','login','identity','passwordHash','role','session'],`
 $eligible=SELECT a.employee_id AS employee_id,a.password_version AS password_version
 FROM staff_accounts AS a INNER JOIN staff_identities AS i ON a.employee_id=i.employee_id
 WHERE a.employee_id=$id AND a.active=true AND a.role=$role AND a.login=$login
 AND i.identity_key=$identity AND a.password_hash=$passwordHash AND a.password_version>0ul;
 SELECT COUNT(*) AS n FROM $eligible;
 INSERT INTO staff_sessions (session_hash,employee_id,expires_at,auth_method,password_version)
 SELECT $session AS session_hash,employee_id AS employee_id,CurrentUtcTimestamp()+Interval('PT8H') AS expires_at,
 'password'u AS auth_method,password_version AS password_version FROM $eligible;`,
 {id:a.id,login,identity:'login:'+login,passwordHash:a.passwordHash,role:a.role,session});
  if(Number(created?.[0]?.n)!==1)throw fail('UNAUTHORIZED');
  return {token};
 }
 async function list(sessionHash){
  if(!validHash(sessionHash))throw fail('FORBIDDEN');
  // Recheck role inside the same statement as the data read.
  const rows=await execute(['session'],`$actor=${principalSelect} AND a.role='owner'u AND a.employee_id IN ('owner'u,'founder'u);
 SELECT a.employee_id AS id,a.name AS name,a.role AS role,a.active AS active
 FROM staff_accounts AS a CROSS JOIN $actor AS actor LIMIT 5;`,{session:sessionHash});
  if(!Array.isArray(rows)||rows.length<1||rows.length>5||!rows.some(a=>a.id==='owner'&&a.role==='owner'&&a.active===true))throw fail('FORBIDDEN');
  return rows.map(({id,name,role,active})=>({id,name,role,active}));
 }
 async function create(sessionHash,input,{founder=false}={}){
  if(!validHash(sessionHash))throw fail('FORBIDDEN');
  const actor=await session(sessionHash);
  if(actor?.role!=='owner'||(founder&&actor.id!=='owner'))throw fail('FORBIDDEN');
  if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!['name','role','login','password'].includes(k)))throw fail('BAD_REQUEST');
  const {role,password}=input,name=typeof input.name==='string'?input.name.trim():'',login=normalizeLogin(input.login);
  if(!(founder?role==='owner':['manager','florist'].includes(role))||!name||name.length>80||/[\x00-\x1f\x7f]/.test(name)||!login||login==='owner'||typeof password!=='string'||Buffer.byteLength(password)<12||Buffer.byteLength(password)>256)throw fail('BAD_REQUEST');
  const passwordHash=await hashPassword(password),id=founder?'founder':randomUUID(),event=randomUUID(),identity='login:'+login;
  // Atomic recheck of owner authorization, quota and uniqueness. INSERT (not
  // UPSERT) on primary keys protects against overwriting a concurrent account.
  // All statements MUST be run in ONE serializable transaction.
  const rows=await execute(['session','role','id','name','login','identity','passwordHash','event'],`
 $actor=${principalSelect} AND a.role='owner'u AND a.employee_id IN ('owner'u,'founder'u);
 $counts=SELECT COUNT(*) AS n FROM staff_accounts WHERE role=$role;
 $total=SELECT COUNT(*) AS total FROM staff_accounts;
 $dupe=SELECT COUNT(*) AS n FROM staff_identities WHERE identity_key=$identity;
 $loginDupe=SELECT COUNT(*) AS n FROM staff_accounts WHERE login=$login;
 $allowed=SELECT actor.id AS actor_id FROM $actor AS actor CROSS JOIN $counts AS c CROSS JOIN $total AS t CROSS JOIN $dupe AS d CROSS JOIN $loginDupe AS l
 WHERE (($role='owner'u AND actor.id='owner'u AND $id='founder'u AND c.n<2ul)
 OR ($role='manager'u AND c.n<1ul) OR ($role='florist'u AND c.n<2ul))
 AND t.total<5ul AND d.n=0ul AND l.n=0ul;
 SELECT COUNT(*) AS n FROM $allowed;
 INSERT INTO staff_accounts (employee_id,name,role,active,login,password_hash,password_version,version)
 SELECT $id AS employee_id,$name AS name,$role AS role,true AS active,$login AS login,
 $passwordHash AS password_hash,1ul AS password_version,0ul AS version FROM $allowed;
 INSERT INTO staff_identities (identity_key,employee_id) SELECT $identity AS identity_key,$id AS employee_id FROM $allowed;
 INSERT INTO staff_audit (event_id,actor_id,employee_id,action,created_at,detail)
 SELECT $event AS event_id,actor_id AS actor_id,$id AS employee_id,'create'u AS action,
 CurrentUtcTimestamp() AS created_at,'{"message":"password account"}'j AS detail FROM $allowed;`,
 {session:sessionHash,role,id,name,login,identity,passwordHash,event});
  if(Number(rows?.[0]?.n)!==1)throw fail('CONFLICT');
  return {id,name,role,active:true};
 }
 async function linkFlorist(sessionHash,{id,maxId}){
  if(!validHash(sessionHash))throw fail('FORBIDDEN');
  if(typeof id!=='string'||!/^[A-Za-z0-9_-]{1,80}$/.test(id)||typeof maxId!=='string'||!/^[1-9]\d{0,15}$/.test(maxId)
     ||!Number.isSafeInteger(Number(maxId)))throw fail('BAD_REQUEST');
  const actor=await session(sessionHash);
  if(actor?.role!=='owner')throw fail('FORBIDDEN');
  const identity=noticePrefix+maxId,event=randomUUID();
  const rows=await execute(['session','id','identity','event'],`
 $actor=${principalSelect} AND a.role='owner'u AND a.employee_id IN ('owner'u,'founder'u);
 $conflict=SELECT COUNT(*) AS n FROM staff_identities WHERE identity_key=$identity AND employee_id!=$id;
 $eligible=SELECT a.id AS actor_id FROM staff_accounts AS f CROSS JOIN $actor AS a CROSS JOIN $conflict AS c
 WHERE f.employee_id=$id AND f.role='florist'u AND f.active=true AND c.n=0ul;
 SELECT COUNT(*) AS n FROM $eligible;
 DELETE FROM staff_identities ON SELECT i.identity_key AS identity_key FROM staff_identities AS i CROSS JOIN $eligible AS e
 WHERE i.employee_id=$id AND i.identity_key LIKE 'notice:max:%'u AND i.identity_key!=$identity;
 UPSERT INTO staff_identities (identity_key,employee_id) SELECT $identity AS identity_key,$id AS employee_id FROM $eligible;
 INSERT INTO staff_audit (event_id,actor_id,employee_id,action,created_at,detail)
 SELECT $event AS event_id,actor_id AS actor_id,$id AS employee_id,'notification_link'u AS action,
 CurrentUtcTimestamp() AS created_at,'{"message":"MAX destination updated"}'j AS detail FROM $eligible;`,
 {session:sessionHash,id,identity,event});
  if(Number(rows?.[0]?.n)!==1)throw fail('CONFLICT');
 }
 async function floristRecipient(id){
  if(typeof id!=='string'||!/^[A-Za-z0-9_-]{1,80}$/.test(id))return null;
  const rows=await execute(['id'],`SELECT i.identity_key AS identity FROM staff_identities AS i
 INNER JOIN staff_accounts AS a ON i.employee_id=a.employee_id
 WHERE a.employee_id=$id AND a.role='florist'u AND a.active=true AND i.identity_key LIKE 'notice:max:%'u LIMIT 2;`,{id});
  // A successful empty lookup means browser-only. Keep ambiguous routes pending.
  if(rows.length===0)return false;
  if(rows.length!==1||typeof rows[0].identity!=='string'||!rows[0].identity.startsWith(noticePrefix))return null;
  const value=Number(rows[0].identity.slice(noticePrefix.length));
  return Number.isSafeInteger(value)&&value>0?value:null;
 }
 async function provisionFounder(invitation){
  const expiration=Math.floor(Date.now()/1000)+86400;
  const token=expiration+"."+randomBytes(32).toString('base64url');
  const key='founder-invite:'+hash(token);
  let rows;
  try {rows=await execute(['key','event','disabledHash'],`
 $occupied=SELECT COUNT(*) AS n FROM staff_accounts WHERE employee_id='founder'u OR login='anna'u;
 $identity=SELECT COUNT(*) AS n FROM staff_identities WHERE identity_key='login:anna'u;
 $primary=SELECT COUNT(*) AS n FROM staff_accounts WHERE employee_id='owner'u AND role='owner'u AND active=true;
 $ready=SELECT 'founder'u AS id FROM $occupied AS a CROSS JOIN $identity AS i CROSS JOIN $primary AS p
 WHERE a.n=0ul AND i.n=0ul AND p.n=1ul;
 SELECT COUNT(*) AS n FROM $ready;
 INSERT INTO staff_accounts (employee_id,name,role,active,login,password_hash,password_version,version)
 SELECT 'founder'u AS employee_id,'Анна'u AS name,'owner'u AS role,false AS active,'anna'u AS login,
 $disabledHash AS password_hash,0ul AS password_version,0ul AS version FROM $ready;
 INSERT INTO staff_identities (identity_key,employee_id)
 SELECT $key AS identity_key,'founder'u AS employee_id FROM $ready;
 INSERT INTO staff_audit (event_id,actor_id,employee_id,action,created_at,detail)
 SELECT $event AS event_id,'owner'u AS actor_id,'founder'u AS employee_id,'founder_invited'u AS action,
 CurrentUtcTimestamp() AS created_at,'{"message":"first password pending"}'j AS detail FROM $ready;`,{key,event:randomUUID(),disabledHash:"!founder-password-unset"});
  } catch(error) {
   const status=error.constructor?.status;
   throw fail(Number.isInteger(status) ? "FOUNDER_DB_"+status : "FOUNDER_DB_UNKNOWN");
  }

  if(Number(rows?.[0]?.n)!==1)throw fail('CONFLICT');
  try{await invitation(token)}catch(error){
   await execute(['key'],`
   $pending=SELECT a.employee_id AS id FROM staff_accounts AS a INNER JOIN staff_identities AS i ON a.employee_id=i.employee_id
   WHERE a.employee_id='founder'u AND a.active=false AND a.password_version=0ul AND i.identity_key=$key;
   DELETE FROM staff_accounts ON SELECT id AS employee_id FROM $pending;
   DELETE FROM staff_identities ON SELECT $key AS identity_key FROM $pending;`,{key});
   throw error;
  }
 }
 async function activateFounder(token,password){
  const now=Math.floor(Date.now()/1000);
  if(typeof token!=='string'||!/^\d{10}\.[A-Za-z0-9_-]{43}$/.test(token)||
     typeof password!=='string'||Buffer.byteLength(password)<12||Buffer.byteLength(password)>256)throw fail('BAD_REQUEST');
  const expiration=Number(token.split('.')[0]);
  if(expiration<now||expiration>now+86400)throw fail('FORBIDDEN');
  const key='founder-invite:'+hash(token);
  const find=`SELECT a.employee_id AS id FROM staff_accounts AS a INNER JOIN staff_identities AS i ON a.employee_id=i.employee_id
  WHERE a.employee_id='founder'u AND a.login='anna'u AND a.role='owner'u AND a.active=false AND a.password_version=0ul AND i.identity_key=$key`;
  if((await execute(['key'],find+';',{key})).length!==1)throw fail('FORBIDDEN');
  const passwordHash=await hashPassword(password);
  const rows=await execute(['key','passwordHash','event'],`
  $invite=${find};
  $identity=SELECT COUNT(*) AS n FROM staff_identities WHERE identity_key='login:anna'u;
  $ready=SELECT i.id AS id FROM $invite AS i CROSS JOIN $identity AS a WHERE a.n=0ul;
  SELECT COUNT(*) AS n FROM $ready;
  UPDATE staff_accounts ON SELECT id AS employee_id,true AS active,$passwordHash AS password_hash,1ul AS password_version FROM $ready;
  INSERT INTO staff_identities (identity_key,employee_id) SELECT 'login:anna'u AS identity_key,'founder'u AS employee_id FROM $ready;
  DELETE FROM staff_identities ON SELECT $key AS identity_key FROM $ready;
  INSERT INTO staff_audit (event_id,actor_id,employee_id,action,created_at,detail)
  SELECT $event AS event_id,id AS actor_id,id AS employee_id,'founder_activated'u AS action,CurrentUtcTimestamp() AS created_at,'{"message":"first password set"}'j AS detail FROM $ready;`,{key,passwordHash,event:randomUUID()});
  if(Number(rows?.[0]?.n)!==1)throw fail('FORBIDDEN');
 }
 return {session,login,list,create,linkFlorist,floristRecipient,provisionFounder,activateFounder};

}
