import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,rmSync,chmodSync,realpathSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createHmac} from "node:crypto";
import {openPrivateStore} from "./private-store.mjs";
import {createCabinetApi} from "./cabinet-api.mjs";
const origin="https://cabinet.example.invalid",botToken="test-only-secret",now=1796551200;
function signed(id,query="test"){const p={auth_date:String(now),user:JSON.stringify({id}),query_id:query};const key=createHmac("sha256","WebAppData").update(botToken).digest();const hash=createHmac("sha256",key).update(Object.keys(p).sort().map(k=>k+"="+p[k]).join("\n")).digest("hex");return new URLSearchParams({...p,hash}).toString()}
test("private persistent store and owner account routes enforce permissions, quotas, revocation and unique identities",async()=>{
 const dir=mkdtempSync(join(realpathSync(tmpdir()),"flowera-private-test-"));chmodSync(dir,0o700);
 let store;
 try{
  store=openPrivateStore(dir);
  const owner={id:"owner-test",name:"Owner",role:"owner",active:true,version:0,maxId:"111",login:null,passwordHash:null,passwordVersion:0};
  assert.equal(store.bootstrapOwner(owner),true);assert.equal(store.bootstrapOwner(owner),false);
  const api=createCabinetApi({store,botToken,origin,passwordLogin:true,accountManagement:true,clock:()=>new Date(now*1000)});
  const call=(path,{method="GET",data,cookie="",requestOrigin=origin}={})=>api(new Request(origin+path,{method,headers:{"Origin":requestOrigin,"Cookie":cookie,"Content-Type":"application/json"},...(method==="POST"?{body:JSON.stringify(data??{})}:{})}));
  const post=(path,data,cookie)=>call(path,{method:"POST",data,cookie});
  const authCookie=async r=>{assert.equal(r.status,200);return r.headers.get("set-cookie").split(";")[0]};
  assert.equal((await call("/api/accounts")).status,401);
  const cookie=await authCookie(await post("/api/session",{initData:signed(111)}));
  const add=async data=>post("/api/accounts",data,cookie);
  let r=await add({name:"Manager",role:"manager",maxId:"222"});assert.equal(r.status,201);
  const manager=(await r.json()).account,mc=await authCookie(await post("/api/session",{initData:signed(222)}));
  assert.equal((await call("/api/accounts",{cookie:mc})).status,403);
  assert.equal((await add({name:"Second manager",role:"manager",maxId:"333"})).status,409);
  r=await add({name:"Florist 1",role:"florist",maxId:"333",login:"florist.one",password:"test-only long password"});assert.equal(r.status,201);
  const f=(await r.json()).account;assert.equal(Object.hasOwn(f,"passwordHash"),false);
  assert.equal((await add({name:"Duplicate",role:"florist",maxId:"333"})).status,409);
  assert.equal((await add({name:"Florist 2",role:"florist",maxId:"444"})).status,201);
  assert.equal((await add({name:"Florist 3",role:"florist",maxId:"555"})).status,409);
  const fc=await authCookie(await post("/api/session",{initData:signed(333)}));
  const pc=await authCookie(await post("/api/session/password",{login:"florist.one",password:"test-only long password"}));
  assert.equal((await post("/api/accounts/"+f.id,{action:"block",version:0},mc)).status,403);
  assert.equal((await post("/api/accounts/"+owner.id,{action:"block",version:0},cookie)).status,403);
  assert.equal((await post("/api/accounts/"+f.id,{action:"password",version:0,password:"replacement test password"},cookie)).status,200);
  assert.equal((await call("/api/me",{cookie:pc})).status,401);
  assert.equal((await call("/api/me",{cookie:fc})).status,200);
  assert.equal((await post("/api/accounts/"+f.id,{action:"block",version:1},cookie)).status,200);
  assert.equal((await post("/api/accounts/"+f.id,{action:"unblock",version:2},cookie)).status,200);
  assert.equal((await call("/api/me",{cookie:fc})).status,401);
  assert.equal((await post("/api/session",{initData:signed(333)})).status,401);
  assert.equal((await post("/api/accounts/"+f.id,{action:"rename",version:0,name:"Stale"},cookie)).status,409);
  assert.equal((await call("/api/accounts",{cookie})).status,200);
  store.close();store=openPrivateStore(dir);
  assert.equal(store.findAccountById(manager.id).role,"manager");
  assert.equal(store.findAccountById(f.id).version,3);
  assert.equal(store.listAccountsFor(owner).length,4);
 }finally{store?.close();rmSync(dir,{recursive:true,force:true})}
});
test("private store refuses an accessible directory",()=>{
 const dir=mkdtempSync(join(realpathSync(tmpdir()),"flowera-insecure-test-"));
 try{chmodSync(dir,0o755);assert.throws(()=>openPrivateStore(dir),/Unsafe private directory/)}finally{rmSync(dir,{recursive:true,force:true})}
});
