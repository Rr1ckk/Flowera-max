import {scrypt,randomBytes,createHash,timingSafeEqual} from "node:crypto";
import {promisify} from "node:util";
const derive=promisify(scrypt);
const options={N:32768,r:8,p:3,maxmem:64*1024*1024};
const denied=()=>Object.assign(new Error("Вход не подтверждён."),{code:"UNAUTHORIZED"});
const ttl=8*3600;
const digest=value=>createHash("sha256").update(value).digest("hex");
export function normalizeLogin(value){
 if(typeof value!=="string")return "";
 const login=value.trim().toLowerCase();
 return /^[a-z0-9][a-z0-9._-]{2,39}$/.test(login)?login:"";
}
const passwordOK=value=>typeof value==="string"&&Buffer.byteLength(value,"utf8")>=12&&Buffer.byteLength(value,"utf8")<=256;
// Fixed cost and format; never accept arbitrary work factors from stored strings.
export async function hashPassword(password){
 if(!passwordOK(password))throw Error("Пароль должен содержать не менее 12 байт и не более 256 байт.");
 const salt=randomBytes(16);
 const key=await derive(password,salt,32,options);
 return "scrypt-v1:"+salt.toString("hex")+":"+key.toString("hex");
}
export async function verifyPassword(password,encoded){
 if(typeof password!=="string"||Buffer.byteLength(password,"utf8")>256)return false;
 const match=typeof encoded==="string"&&/^scrypt-v1:([a-f0-9]{32}):([a-f0-9]{64})$/.exec(encoded);
 // Unknown account gets the same expensive operation as an existing one.
 const salt=match?Buffer.from(match[1],"hex"):Buffer.alloc(16);
 const expected=match?Buffer.from(match[2],"hex"):Buffer.alloc(32);
 const actual=await derive(password,salt,32,options);
 return timingSafeEqual(actual,expected)&&!!match&&passwordOK(password);
}
// The private store must atomically rate-limit attempted logins (including unknown
// names) and enforce an overall ingress limit. Never use a process-local limiter.
// Session creation must compare current credential version, role and active status.
export async function beginPasswordSession({login,password,store,now=Math.floor(Date.now()/1000)}){
 const normalized=normalizeLogin(login);
 if(!normalized||typeof password!=="string"||Buffer.byteLength(password,"utf8")>256)throw denied();
 if(await store.consumePasswordAttempt({login:normalized,now})!==true)throw Object.assign(new Error("Повторите вход позже."),{code:"RATE_LIMIT"});
 const account=await store.findAccountByLogin(normalized);
 const valid=await verifyPassword(password,account?.passwordHash);
 if(!valid||!account||typeof account.id!=="string"||!account.id.trim()||account.active!==true||!["owner","manager","florist"].includes(account.role)||!Number.isSafeInteger(account.passwordVersion)||account.passwordVersion<1)throw denied();
 const token=randomBytes(32).toString("base64url"),expiresAt=now+ttl;
 const created=await store.createPasswordSession({sessionHash:digest(token),accountId:account.id,passwordVersion:account.passwordVersion,expectedRole:account.role,expiresAt,authMethod:"password",now});
 if(created!==true)throw denied();
 return {token,expiresAt,principal:{id:account.id,role:account.role,active:true}};
}
