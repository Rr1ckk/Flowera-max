import test from "node:test";
import assert from "node:assert/strict";
import {createCabinetWeb} from "./cabinet-web.mjs";
import {accountActions,remainingSlots,buildCreate,buildChange,createApi} from "./cabinet-web/client-core.mjs";
test("cabinet serves only allowlisted assets with secure headers",async()=>{
 const store=Object.fromEntries(["findAccountByMaxId","findAccountById","consumeLaunchAndCreateSession","findSession","deleteSession","listTasksFor","findTask","commitTaskUpdate"].map(key=>[key,async()=>undefined]));
 const origin="https://cabinet.example.invalid",web=createCabinetWeb({store,origin,botToken:"test-only"});
 const request=(path,method="GET")=>web(new Request(origin+path,{method}));
 const html=await request("/cabinet");assert.equal(html.status,200);assert.equal(html.headers.get("cache-control"),"no-store");assert.match(html.headers.get("content-security-policy"),/script-src 'self'/);assert.match(await html.text(),/loginForm/);
 for(const p of ["/cabinet/client.mjs","/cabinet/client-core.mjs","/cabinet/style.css","/cabinet/logo.svg"])assert.equal((await request(p)).status,200);
 for(const p of ["/","/manager.html","/scripts/private-store.mjs","/flowera.sqlite","/cabinet/../../.env"])assert.equal((await request(p)).status,404);
 assert.equal((await request("/cabinet","POST")).status,405);assert.equal((await request("/api/me")).status,401);
});
test("account controls preserve fixed roles and blocked accounts occupy slots",()=>{
 assert.deepEqual(accountActions({role:"owner",active:true}),[]);
 assert.deepEqual(accountActions({role:"florist",active:false}),["rename","password","max","unblock"]);
 assert.deepEqual(remainingSlots([{role:"manager",active:false},{role:"florist",active:true}]),{manager:0,florist:1});
});
test("forms send only fields for selected account action",()=>{
 const a={role:"florist",active:true,version:3};
 assert.deepEqual(buildCreate({name:"Test",role:"florist",login:"",password:"",maxId:"123"}),{name:"Test",role:"florist",maxId:"123"});
 assert.throws(()=>buildCreate({name:"Test",role:"florist",login:"test",password:"",maxId:""}));
 assert.deepEqual(buildChange(a,"max",{maxId:""}),{version:3,action:"max",maxId:null});
 assert.deepEqual(buildChange(a,"block",{role:"owner",password:"secret"}),{version:3,action:"block"});
 assert.throws(()=>buildChange({role:"owner",active:true},"block",{}));
});
test("client API restricts paths, refuses redirects and uses same-origin cookies",async()=>{
 let call;const api=createApi(async(path,options)=>{call={path,options};return new Response(JSON.stringify({ok:true}),{headers:{"Content-Type":"application/json"}})});
 assert.deepEqual(await api("/api/logout",{}),{ok:true});
 assert.equal(call.options.redirect,"error");assert.equal(call.options.credentials,"same-origin");assert.equal(call.options.cache,"no-store");
 await assert.rejects(api("https://evil.invalid/api/logout",{}));
 const denied=createApi(async()=>new Response("",{status:401}));await assert.rejects(denied("/api/me"),{status:401});
});

test("same-origin client permits shift and claim routes",async()=>{
 const calls=[];const api=createApi(async(path)=>{calls.push(path);return new Response("{}",{headers:{"Content-Type":"application/json"}})});
 await api("/api/shifts");await api("/api/shifts/f1",{action:"open"});await api("/api/open-tasks");await api("/api/open-tasks/t1/claim",{version:1});
 assert.equal(calls.length,4);await assert.rejects(api("/api/shifts/../../private"));
});
