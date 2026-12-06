import {randomUUID} from "node:crypto";
import {requirePermission} from "./access-policy.mjs";
import {hashPassword,normalizeLogin} from "./password-auth.mjs";

const error=(code,message)=>Object.assign(new Error(message),{code});
const bad=()=>error("BAD_REQUEST","Некорректные данные аккаунта.");
const conflict=()=>error("CONFLICT","Аккаунт уже изменён или данные заняты.");
const validId=id=>typeof id==="string"&&/^[A-Za-z0-9_-]{1,80}$/.test(id);
function name(value){
 if(typeof value!=="string"||!value.trim()||value.trim().length>80||/[\x00-\x1f\x7f]/.test(value))throw bad();
 return value.trim();
}
function login(value){
 if(value===null)return null;
 const normalized=normalizeLogin(value);if(!normalized)throw bad();return normalized;
}
function maxId(value){
 if(value===null)return null;
 if(typeof value!=="string"||!(/^[1-9][0-9]{0,15}$/).test(value)||!Number.isSafeInteger(Number(value)))throw bad();return value;
}
async function passwordHash(value){
 if(typeof value!=="string"||Buffer.byteLength(value)<12||Buffer.byteLength(value)>256)throw bad();
 return hashPassword(value);
}
function view(a){
 return {id:a.id,name:a.name,role:a.role,active:a.active,login:a.login??null,maxLinked:!!a.maxId,passwordEnabled:!!a.passwordHash,version:a.version};
}
function event(principal,account,action,now){
 return {actorId:principal.id,accountId:account.id,action,at:now,version:account.version};
}
function allowKeys(input,keys){
 if(!input||typeof input!=="object"||Array.isArray(input)||Object.keys(input).some(k=>!keys.includes(k)))throw bad();
}
export async function listAccounts(principal,store){
 requirePermission(principal,"accounts.manage");
 return (await store.listAccountsFor(principal)).map(view);
}
// Store operations must atomically recheck actor authorization, uniqueness, role
// quotas and expected version, and commit audit/session revocation together.
export async function createAccount(principal,input,store,now){
 requirePermission(principal,"accounts.manage");
 allowKeys(input,["name","role","login","password","maxId"]);
 if(!["manager","florist"].includes(input.role))throw bad();
 const a={id:randomUUID(),name:name(input.name),role:input.role,active:true,login:login(input.login??null),maxId:maxId(input.maxId??null),passwordHash:null,passwordVersion:0,version:0};
 if(Object.hasOwn(input,"password")){if(!a.login)throw bad();a.passwordHash=await passwordHash(input.password);a.passwordVersion=1;}
 if(a.login&&!a.passwordHash||!a.maxId&&!a.passwordHash)throw bad();
 if(await store.commitAccountCreate({principal,account:a,event:event(principal,a,"create",now)})!==true)throw conflict();
 return view(a);
}
export async function changeAccount(principal,id,input,store,now){
 requirePermission(principal,"accounts.manage");
 if(!validId(id))throw bad();
 allowKeys(input,["version","action","name","password","login","maxId"]);
 if(!Number.isSafeInteger(input.version)||input.version<0)throw bad();
 const previous=await store.findAccountById(id);
 if(!previous||previous.id!==id)throw error("NOT_FOUND","Аккаунт не найден.");
 // Owner recovery/transfer must use a separate secured procedure.
 if(previous.role==="owner")throw error("FORBIDDEN","Аккаунт владельца защищён.");
 if(previous.version!==input.version)throw conflict();
 const a={...previous,version:previous.version+1};let revoke="none";
 switch(input.action){
 case "rename":allowKeys(input,["version","action","name"]);a.name=name(input.name);break;
 case "block":allowKeys(input,["version","action"]);a.active=false;revoke="all";break;
 case "unblock":allowKeys(input,["version","action"]);a.active=true;revoke="all";break;
 case "password":allowKeys(input,["version","action","login","password"]);a.login=login(input.login??a.login);if(!a.login)throw bad();a.passwordHash=await passwordHash(input.password);a.passwordVersion=(a.passwordVersion??0)+1;revoke="password";break;
 case "max":allowKeys(input,["version","action","maxId"]);a.maxId=maxId(input.maxId);if(!a.maxId&&!a.passwordHash)throw bad();revoke="all";break;
 default:throw bad();
 }
 if(await store.commitAccountChange({principal,account:a,expectedVersion:previous.version,revoke,event:event(principal,a,input.action,now)})!==true)throw conflict();
 return view(a);
}
