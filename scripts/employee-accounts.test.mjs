import test from "node:test";
import assert from "node:assert/strict";
import {createAccount,changeAccount,listAccounts} from "./employee-accounts.mjs";
import {verifyPassword} from "./password-auth.mjs";
const owner={id:"o",role:"owner",active:true},manager={id:"m",role:"manager",active:true};
function setup(){
 const accounts=new Map([["o",{...owner,version:0,name:"Owner"}]]),events=[];
 const store={findAccountById:async id=>accounts.get(id),listAccountsFor:async()=>[...accounts.values()],
 commitAccountCreate:async({account,event})=>{if([...accounts.values()].some(a=>account.login&&a.login===account.login||account.maxId&&a.maxId===account.maxId))return false;if([...accounts.values()].filter(a=>a.role===account.role).length>=(account.role==="manager"?1:2))return false;accounts.set(account.id,account);events.push(event);return true},
 commitAccountChange:async({account,expectedVersion,revoke,event})=>{if(accounts.get(account.id)?.version!==expectedVersion)return false;accounts.set(account.id,account);events.push({...event,revoke});return true}};
 return {store,accounts,events};
}
test("owner creates employee with optional MAX and normalized browser login; no secrets returned",async()=>{
 const {store,accounts,events}=setup();
 const a=await createAccount(owner,{name:"Florist",role:"florist",login:" TEST.User ",password:"test-only long password"},store,100);
 assert.equal(a.login,"test.user");assert.equal(a.maxLinked,false);assert.equal(a.passwordEnabled,true);assert.equal(a.role,"florist");
 assert.equal(await verifyPassword("test-only long password",accounts.get(a.id).passwordHash),true);
 assert.equal(Object.hasOwn(a,"passwordHash"),false);assert.equal(Object.hasOwn(a,"maxId"),false);
 assert.equal(events[0].actorId,"o");assert.equal((await listAccounts(owner,store)).length,2);
});
test("permissions and owner protection",async()=>{
 const {store}=setup();
 await assert.rejects(listAccounts(manager,store),{code:"FORBIDDEN"});
 await assert.rejects(createAccount(manager,{},store,100),{code:"FORBIDDEN"});
 await assert.rejects(createAccount(owner,{name:"Other",role:"owner",maxId:"12"},store,100),{code:"BAD_REQUEST"});
 await assert.rejects(changeAccount(owner,"o",{action:"block",version:0},store,100),{code:"FORBIDDEN"});
});
test("two florist slots, unique identities, block and unblock revoke sessions, stale versions rejected",async()=>{
 const {store,events}=setup();
 const a=await createAccount(owner,{name:"One",role:"florist",maxId:"12"},store,100);
 await assert.rejects(createAccount(owner,{name:"Duplicate",role:"florist",maxId:"12"},store,100),{code:"CONFLICT"});
 await createAccount(owner,{name:"Two",role:"florist",maxId:"13"},store,100);
 await assert.rejects(createAccount(owner,{name:"Three",role:"florist",maxId:"14"},store,100),{code:"CONFLICT"});
 const b=await changeAccount(owner,a.id,{action:"block",version:0},store,101);assert.equal(b.active,false);assert.equal(events.at(-1).revoke,"all");
 await assert.rejects(changeAccount(owner,a.id,{action:"unblock",version:0},store,102),{code:"CONFLICT"});
 assert.equal((await changeAccount(owner,a.id,{action:"unblock",version:1},store,102)).active,true);assert.equal(events.at(-1).revoke,"all");
});
test("password reset increases credential version and MAX unlink requires another login method",async()=>{
 const {store,accounts,events}=setup();
 const a=await createAccount(owner,{name:"One",role:"manager",maxId:"12"},store,100);
 await assert.rejects(changeAccount(owner,a.id,{action:"max",version:0,maxId:null},store,101),{code:"BAD_REQUEST"});
 const b=await changeAccount(owner,a.id,{action:"password",version:0,login:"manager.test",password:"test-only long password"},store,102);
 assert.equal(b.passwordEnabled,true);assert.equal(accounts.get(a.id).passwordVersion,1);assert.equal(events.at(-1).revoke,"password");
 const c=await changeAccount(owner,a.id,{action:"max",version:1,maxId:null},store,103);assert.equal(c.maxLinked,false);assert.equal(events.at(-1).revoke,"all");
});
