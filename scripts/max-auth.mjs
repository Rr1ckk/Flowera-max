import {createHmac, timingSafeEqual, createHash, randomBytes} from "node:crypto";

const MAX_AGE=300, CLOCK_SKEW=30, SESSION_TTL=8*3600;
const denied=()=>Object.assign(new Error("Вход не подтверждён."),{code:"UNAUTHORIZED"});
const digest=v=>createHash("sha256").update(v).digest("hex");
const hmac=(key,value)=>createHmac("sha256",key).update(value).digest();

// Only accept the raw signed initData from MAX Bridge, never initDataUnsafe.
// The bot token must be supplied from server-only secret storage.
export function verifyMaxLaunch(raw,botToken,now=Math.floor(Date.now()/1000)){
 if(typeof raw!=="string"||!raw||raw.length>16384||typeof botToken!=="string"||!botToken||!Number.isSafeInteger(now))throw denied();
 const params=new Map();
 for(const pair of raw.split("&")){
  const i=pair.indexOf("=");
  if(i<1)throw denied();
  let key,value;
  try{key=decodeURIComponent(pair.slice(0,i));value=decodeURIComponent(pair.slice(i+1).replace(/\+/g," "))}
  catch{throw denied()}
  if(!/^[a-zA-Z0-9_]+$/.test(key)||params.has(key)||/[\r\n]/.test(value))throw denied();
  params.set(key,value);
 }
 const hash=params.get("hash");
 if(!/^[a-f0-9]{64}$/i.test(hash??""))throw denied();
 params.delete("hash");
 const data=[...params].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,v])=>k+"="+v).join("\n");
 const expected=hmac(hmac("WebAppData",botToken),data);
 if(!timingSafeEqual(expected,Buffer.from(hash,"hex")))throw denied();
 const date=params.get("auth_date");
 if(!/^\d{1,12}$/.test(date??""))throw denied();
 const issued=Number(date);
 if(!Number.isSafeInteger(issued)||issued>now+CLOCK_SKEW||now-issued>MAX_AGE)throw denied();
 let user;
 try{user=JSON.parse(params.get("user"))}catch{throw denied()}
 if(!user||!Number.isSafeInteger(user.id)||user.id<=0)throw denied();
 // Discard all other identity fields; do not log initData.
 return {maxId:String(user.id),replayKey:hash.toLowerCase(),expiresAt:issued+MAX_AGE+1};
}
function activeAccount(account){
 return !!account&&typeof account.id==="string"&&account.id.trim()&&account.active===true&&["owner","manager","florist"].includes(account.role);
}
function principal(account){return {id:account.id,role:account.role,active:true}}

// Storage contract: consumeLaunchAndCreateSession MUST atomically reject reused
// replayKey values and create the session; no in-memory fallback in production.
// All timestamps are Unix seconds. Store only session hashes, never raw tokens.
// findAccountByMaxId and findAccountById must read the authoritative private store.
export async function beginSession({initData,botToken,store,now=Math.floor(Date.now()/1000)}){
 const launch=verifyMaxLaunch(initData,botToken,now);
 const account=await store.findAccountByMaxId(launch.maxId);
 if(!activeAccount(account))throw denied();
 const token=randomBytes(32).toString("base64url");
 const expiresAt=now+SESSION_TTL;
 const created=await store.consumeLaunchAndCreateSession({replayKey:launch.replayKey,replayExpiresAt:launch.expiresAt,sessionHash:digest(token),accountId:account.id,expectedMaxId:launch.maxId,expiresAt,now});
 if(created!==true)throw denied();
 return {token,expiresAt,principal:principal(account)};
}
export async function authenticateSession({token,store,now=Math.floor(Date.now()/1000)}){
 if(typeof token!=="string"||!(/^[A-Za-z0-9_-]{43}$/).test(token))throw denied();
 const session=await store.findSession(digest(token));
 if(!session||!Number.isSafeInteger(session.expiresAt)||session.expiresAt<=now)throw denied();
 const account=await store.findAccountById(session.accountId);
 if(!activeAccount(account)||account.id!==session.accountId)throw denied();
 if(session.authMethod==="password"&&(!Number.isSafeInteger(session.passwordVersion)||account.passwordVersion!==session.passwordVersion))throw denied();
 return principal(account);
}
export async function endSession({token,store}){
 if(typeof token==="string"&&/^[A-Za-z0-9_-]{43}$/.test(token))await store.deleteSession(digest(token));
}
