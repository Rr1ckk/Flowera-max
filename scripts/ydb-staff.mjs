// YDB staff adapter for the existing Flowera cabinet. No real account data.
// run(yql, params) must execute one serializable read-write transaction and
// return the first result set as native rows. Bind every parameter as Utf8.
import {randomUUID,randomBytes,createHash} from 'node:crypto';
import {normalizeLogin,hashPassword,verifyPassword} from './password-auth.mjs';

const roleSet=new Set(['owner','manager','florist']);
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
 if((a.role==='owner')!==(a.id==='owner'))return null;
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
  if(!valid||!a||a.active!==true||!roleSet.has(a.role)||typeof a.id!=='string'||!a.id||(a.role==='owner')!==(a.id==='owner'))throw fail('UNAUTHORIZED');
  const token=randomBytes(32).toString('base64url'),session=hash(token);
  const created=await execute(['id','login','identity','passwordHash','role','session'],`
 $eligible=SELECT a.employee_id AS employee_id,a.password_version AS password_version
 FROM staff_accounts AS a INNER JOIN staff_identities AS i ON a.employee_id=i.employee_id
 WHERE a.employee_id=$id AND a.active=true AND a.role=$role AND a.login=$login
 AND i.identity_key=$identity AND a.password_hash=$passwordHash AND a.password_version>0ul;
 SELECT COUNT(*) AS n FROM $eligible;
 INSERT INTO staff_sessions (session_hash,employee_id,expires_at,auth_method,password_version)
 SELECT $session,employee_id,CurrentUtcTimestamp()+Interval('PT8H'),'password'u,password_version FROM $eligible;`,
 {id:a.id,login,identity:'login:'+login,passwordHash:a.passwordHash,role:a.role,session});
  if(Number(created?.[0]?.n)!==1)throw fail('UNAUTHORIZED');
  return {token};
 }
 async function list(sessionHash){
  if(!validHash(sessionHash))throw fail('FORBIDDEN');
  // Recheck role inside the same statement as the data read.
  const rows=await execute(['session'],`$actor=${principalSelect} AND a.employee_id='owner'u AND a.role='owner'u;
 SELECT a.employee_id AS id,a.name AS name,a.role AS role,a.active AS active
 FROM staff_accounts AS a CROSS JOIN $actor AS actor LIMIT 5;`,{session:sessionHash});
  if(!Array.isArray(rows)||rows.length<1||rows.length>4||!rows.some(a=>a.id==='owner'&&a.role==='owner'&&a.active===true))throw fail('FORBIDDEN');
  return rows.map(({id,name,role,active})=>({id,name,role,active}));
 }
 async function create(sessionHash,input){
  if(!validHash(sessionHash))throw fail('FORBIDDEN');
  const actor=await session(sessionHash);
  if(actor?.role!=='owner')throw fail('FORBIDDEN');
  if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!['name','role','login','password'].includes(k)))throw fail('BAD_REQUEST');
  const {role,password}=input,name=typeof input.name==='string'?input.name.trim():'',login=normalizeLogin(input.login);
  if(!['manager','florist'].includes(role)||!name||name.length>80||/[\x00-\x1f\x7f]/.test(name)||!login||login==='owner'||typeof password!=='string'||Buffer.byteLength(password)<12||Buffer.byteLength(password)>256)throw fail('BAD_REQUEST');
  const passwordHash=await hashPassword(password),id=randomUUID(),event=randomUUID(),identity='login:'+login;
  // Atomic recheck of owner authorization, quota and uniqueness. INSERT (not
  // UPSERT) on primary keys protects against overwriting a concurrent account.
  // All statements MUST be run in ONE serializable transaction.
  const rows=await execute(['session','role','id','name','login','identity','passwordHash','event'],`
 $actor=${principalSelect} AND a.employee_id='owner'u AND a.role='owner'u;
 $counts=SELECT COUNT(*) AS n FROM staff_accounts WHERE role=$role;
 $total=SELECT COUNT(*) AS total FROM staff_accounts;
 $dupe=SELECT COUNT(*) AS n FROM staff_identities WHERE identity_key=$identity;
 $loginDupe=SELECT COUNT(*) AS n FROM staff_accounts WHERE login=$login;
 $allowed=SELECT actor.id AS actor_id FROM $actor AS actor CROSS JOIN $counts AS c CROSS JOIN $total AS t CROSS JOIN $dupe AS d CROSS JOIN $loginDupe AS l
 WHERE (($role='manager'u AND c.n<1ul) OR ($role='florist'u AND c.n<2ul)) AND t.total<4ul AND d.n=0ul AND l.n=0ul;
 SELECT COUNT(*) AS n FROM $allowed;
 INSERT INTO staff_accounts (employee_id,name,role,active,login,password_hash,password_version,version)
 SELECT $id,$name,$role,true,$login,$passwordHash,1ul,0ul FROM $allowed;
 INSERT INTO staff_identities (identity_key,employee_id) SELECT $identity,$id FROM $allowed;
 INSERT INTO staff_audit (event_id,actor_id,employee_id,action,created_at,detail)
 SELECT $event,actor_id,$id,'create'u,CurrentUtcTimestamp(),'password account'u FROM $allowed;`,
 {session:sessionHash,role,id,name,login,identity,passwordHash,event});
  if(Number(rows?.[0]?.n)!==1)throw fail('CONFLICT');
  return {id,name,role,active:true};
 }
 return {session,login,list,create};
}
