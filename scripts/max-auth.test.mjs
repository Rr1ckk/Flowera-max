import test from "node:test";
import assert from "node:assert/strict";
import {createHmac} from "node:crypto";
import {verifyMaxLaunch,beginSession,authenticateSession,endSession} from "./max-auth.mjs";
const now=1796551200,botToken="synthetic-bot-token";
function sign({id=12345,date=now,extra={}}={}){
 const params={auth_date:String(date),user:JSON.stringify({id,first_name:"Test & +",role:"owner"}),query_id:"test-launch",...extra};
 const data=Object.keys(params).sort().map(k=>k+"="+params[k]).join("\n");
 const secret=createHmac("sha256","WebAppData").update(botToken).digest();
 const hash=createHmac("sha256",secret).update(data).digest("hex");
 return new URLSearchParams({...params,hash}).toString();
}
function store(){
 const accounts=new Map([["12345",{id:"f1",role:"florist",active:true}],["23456",{id:"o1",role:"owner",active:true}]]);
 const sessions=new Map(),used=new Set();
 return {accounts,sessions,async findAccountByMaxId(id){return accounts.get(id)},async findAccountById(id){return [...accounts.values()].find(a=>a.id===id)},async consumeLaunchAndCreateSession(v){if(used.has(v.replayKey))return false;used.add(v.replayKey);sessions.set(v.sessionHash,{accountId:v.accountId,expiresAt:v.expiresAt});return true},async findSession(id){return sessions.get(id)},async deleteSession(id){sessions.delete(id)}};
}
const login=s=>beginSession({initData:sign(),botToken,store:s,now});
test("valid signed launch yields only verified user ID",()=>{const r=verifyMaxLaunch(sign(),botToken,now);assert.equal(r.maxId,"12345");assert.equal(Object.hasOwn(r,"role"),false)});
test("modified user, wrong token, missing hash rejected",()=>{const p=new URLSearchParams(sign());p.set("user",'{"id":23456}');for(const [raw,key] of [[p.toString(),botToken],[sign(),"wrong"],["auth_date="+now,botToken]])assert.throws(()=>verifyMaxLaunch(raw,key,now),{code:"UNAUTHORIZED"})});
test("duplicate keys, malformed encoding rejected",()=>{for(const raw of [sign()+"&hash=0",sign()+"&user=x",sign()+"&bad=%ZZ"])assert.throws(()=>verifyMaxLaunch(raw,botToken,now))});
test("expired and future launches rejected",()=>{for(const date of [now-301,now+31])assert.throws(()=>verifyMaxLaunch(sign({date}),botToken,now))});
test("unregistered and disabled users cannot sign in",async()=>{const s=store();await assert.rejects(beginSession({initData:sign({id:999}),botToken,store:s,now}),{code:"UNAUTHORIZED"});s.accounts.get("12345").active=false;await assert.rejects(login(s),{code:"UNAUTHORIZED"})});
test("role comes from private account store, not signed profile or request",async()=>{const s=store();const r=await login(s);assert.equal(r.principal.role,"florist");assert.equal(r.principal.id,"f1");assert.equal(s.sessions.has(r.token),false);assert.equal((await authenticateSession({token:r.token,store:s,now})).role,"florist")});
test("one launch cannot create multiple sessions",async()=>{const s=store();const r=await Promise.allSettled([login(s),login(s)]);assert.equal(r.filter(x=>x.status==="fulfilled").length,1)});
test("session expiry and account disable revoke access",async()=>{const s=store();const r=await login(s);await assert.rejects(authenticateSession({token:r.token,store:s,now:r.expiresAt}),{code:"UNAUTHORIZED"});s.accounts.get("12345").active=false;await assert.rejects(authenticateSession({token:r.token,store:s,now}),{code:"UNAUTHORIZED"})});
test("role changes apply to existing sessions and logout invalidates token",async()=>{const s=store();const r=await login(s);s.accounts.get("12345").role="manager";assert.equal((await authenticateSession({token:r.token,store:s,now})).role,"manager");await endSession({token:r.token,store:s});await assert.rejects(authenticateSession({token:r.token,store:s,now}),{code:"UNAUTHORIZED"})});
