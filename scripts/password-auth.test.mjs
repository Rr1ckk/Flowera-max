import test from "node:test";
import assert from "node:assert/strict";
import {hashPassword,verifyPassword,normalizeLogin,beginPasswordSession} from "./password-auth.mjs";
import {authenticateSession,endSession} from "./max-auth.mjs";
const password="synthetic test password!";
const hash=await hashPassword(password);
function store(){
 const account={id:"f1",role:"florist",active:true,passwordHash:hash,passwordVersion:1},sessions=new Map();let attempts=0;
 return {account,sessions,async consumePasswordAttempt(){return ++attempts<=5},async findAccountByLogin(login){return login==="florist.test"?account:undefined},async createPasswordSession(v){if(!account.active||account.passwordVersion!==v.passwordVersion||account.role!==v.expectedRole)return false;sessions.set(v.sessionHash,v);return true},async findAccountById(id){return id===account.id?account:undefined},async findSession(k){return sessions.get(k)},async deleteSession(k){sessions.delete(k)}};
}
const login=(s,extra={})=>beginPasswordSession({login:"Florist.Test",password,store:s,now:1000,...extra});
test("password hashes use random salt and reject wrong passwords",async()=>{assert.notEqual(await hashPassword(password),hash);assert.equal(await verifyPassword(password,hash),true);assert.equal(await verifyPassword("incorrect password",hash),false);assert.equal(await verifyPassword(password,"invalid"),false);await assert.rejects(hashPassword("short"))});
test("login normalized and malformed names rejected",()=>{assert.equal(normalizeLogin(" Florist.Test "),"florist.test");assert.equal(normalizeLogin("x"),"");assert.equal(normalizeLogin("../test"),"")});
test("browser login shares session and role model with MAX",async()=>{const s=store(),r=await login(s);assert.equal(r.principal.role,"florist");assert.equal(s.sessions.has(r.token),false);assert.equal((await authenticateSession({token:r.token,store:s,now:1001})).id,"f1");await endSession({token:r.token,store:s});await assert.rejects(authenticateSession({token:r.token,store:s,now:1002}),{code:"UNAUTHORIZED"})});
test("invalid password, unknown or blocked account cannot sign in",async()=>{const s=store();await assert.rejects(login(s,{password:"wrong password"}),{code:"UNAUTHORIZED"});await assert.rejects(login(s,{login:"unknown"}),{code:"UNAUTHORIZED"});s.account.active=false;await assert.rejects(login(s),{code:"UNAUTHORIZED"});assert.equal(s.sessions.size,0)});
test("password reset revokes existing browser sessions",async()=>{const s=store(),r=await login(s);s.account.passwordVersion++;await assert.rejects(authenticateSession({token:r.token,store:s,now:1002}),{code:"UNAUTHORIZED"})});
test("login attempts limited before password derivation",async()=>{const s=store();s.consumePasswordAttempt=async()=>false;s.findAccountByLogin=async()=>{throw Error("must not query")};await assert.rejects(login(s),{code:"RATE_LIMIT"})});
test("concurrent credential change cannot issue a stale session",async()=>{const s=store();s.createPasswordSession=async()=>false;await assert.rejects(login(s),{code:"UNAUTHORIZED"})});
