import test from "node:test";
import assert from "node:assert/strict";
import {request} from "node:http";
import {mkdtempSync,rmSync,mkdirSync,realpathSync,statSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,dirname} from "node:path";
import {fileURLToPath} from "node:url";
import {DatabaseSync} from "node:sqlite";
import {readRuntimeConfig,privatePath,createCabinetServer} from "./cabinet-runtime.mjs";
import {openPrivateStore} from "./private-store.mjs";
import {provisionOwner,backupDatabase} from "./cabinet-maintenance.mjs";
import {createCabinetWeb} from "./cabinet-web.mjs";
const origin="https://cabinet.example.invalid",host=new URL(origin).host;
const testDir=()=>mkdtempSync(join(realpathSync(tmpdir()),"flowera-runtime-test-"));
test("configuration requires HTTPS, private path outside checkout and valid port",()=>{
 const dir=testDir();
 try{
  const env={FLOWERA_ORIGIN:origin,FLOWERA_BOT_TOKEN:"synthetic-secret",FLOWERA_PRIVATE_DIR:dir,FLOWERA_PORT:"8787"};
  assert.equal(readRuntimeConfig(env).directory,dir);
  assert.throws(()=>readRuntimeConfig({...env,FLOWERA_ORIGIN:"http://example.invalid"}));
  assert.throws(()=>readRuntimeConfig({...env,FLOWERA_PORT:"0"}));
  assert.throws(()=>privatePath(dirname(fileURLToPath(import.meta.url))));
  assert.throws(()=>readRuntimeConfig({...env,FLOWERA_BOT_TOKEN:""}));
 }finally{rmSync(dir,{recursive:true,force:true})}
});
test("local owner bootstrap validates input and cannot create a second owner; backup excludes sessions",async()=>{
 const root=testDir(),dir=join(root,"data"),back=join(root,"backup");mkdirSync(dir,{mode:0o700});mkdirSync(back,{mode:0o700});
 const store=openPrivateStore(dir);
 try{
  assert.equal(store.hasOwner(),false);
  await assert.rejects(provisionOwner(store,{name:"Test",login:"owner.test"}));
  await assert.rejects(provisionOwner(store,{name:"Test",maxId:"123",role:"owner"}));
  assert.equal(await provisionOwner(store,{name:"Test",login:"Owner.Test",password:"synthetic long password",maxId:"123"}),true);
  assert.equal(await provisionOwner(store,{name:"Other",maxId:"456"}),false);
  const a=store.findAccountByLogin("owner.test");assert.equal(a.role,"owner");assert.notEqual(a.passwordHash,"synthetic long password");
  assert.equal(store.createPasswordSession({accountId:a.id,sessionHash:"synthetic-session",expiresAt:200,now:100,expectedRole:"owner",passwordVersion:1}),true);
  const snapshot=backupDatabase(store,back,new Date("2026-01-01T00:00:00Z"));
  assert.equal(statSync(snapshot).mode&0o077,0);
  const copy=new DatabaseSync(snapshot,{readOnly:true});
  try{assert.equal(copy.prepare("SELECT count(*) AS n FROM accounts").get().n,1);assert.equal(copy.prepare("SELECT count(*) AS n FROM sessions").get().n,0)}finally{copy.close()}
  assert.ok(store.findSession("synthetic-session"));
 }finally{store.close();rmSync(root,{recursive:true,force:true})}
});
test("loopback HTTP bridge serves cabinet, forwards secure cookie and limits login attempts",async()=>{
 const dir=testDir(),store=openPrivateStore(dir);
 await provisionOwner(store,{name:"Test",login:"owner.test",password:"synthetic long password"});
 const handler=createCabinetWeb({store,origin,botToken:"test-only",passwordLogin:true,accountManagement:true});
 const server=createCabinetServer({handler,origin,clock:()=>1000});
 await new Promise(ok=>server.listen(0,"127.0.0.1",ok));
 const call=(path,{method="GET",headers={},data}={})=>new Promise((ok,fail)=>{
  const raw=data===undefined?undefined:JSON.stringify(data);
  const req=request({hostname:"127.0.0.1",port:server.address().port,path,method,headers:{Host:host,Origin:origin,...(raw===undefined?{}:{"Content-Type":"application/json","Content-Length":Buffer.byteLength(raw)}),...headers}},res=>{const parts=[];res.on("data",p=>parts.push(p));res.on("end",()=>ok({status:res.statusCode,headers:res.headers,body:Buffer.concat(parts).toString()}))});req.on("error",fail);req.end(raw);
 });
 try{
  assert.equal((await call("/cabinet")).status,200);
  assert.equal((await call("/cabinet",{headers:{Host:"evil.invalid"}})).status,404);
  assert.equal((await call("/api/me")).status,401);
  assert.equal((await call("/api/session/password",{method:"POST",data:{login:"owner.test",password:"x".repeat(33000)}})).status,413);
  const login=await call("/api/session/password",{method:"POST",data:{login:"owner.test",password:"synthetic long password"}});
  assert.equal(login.status,200);assert.match(login.headers["set-cookie"][0],/HttpOnly/);
  const cookie=login.headers["set-cookie"][0].split(";")[0];
  const me=await call("/api/me",{headers:{Cookie:cookie}});assert.equal(JSON.parse(me.body).principal.role,"owner");
  assert.equal((await call("/api/accounts",{headers:{Cookie:cookie}})).status,200);
  for(let i=0;i<29;i++)await call("/api/session",{method:"POST",data:{}});
  assert.equal((await call("/api/session",{method:"POST",data:{}})).status,429);
 }finally{await new Promise(ok=>server.close(ok));store.close();rmSync(dir,{recursive:true,force:true})}
});
