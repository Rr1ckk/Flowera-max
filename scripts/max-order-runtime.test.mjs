import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,rmSync,chmodSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {request} from "node:http";
import {readOrderConfig,createOrderServer,startOrderWorker} from "./max-order-runtime.mjs";
const origin="https://flowera.example";
test("runtime requires private directory, HTTPS and explicit manager",()=>{
 const dir=mkdtempSync(join(tmpdir(),"flowera-order-test-"));chmodSync(dir,0o700);
 const env={FLOWERA_ORIGIN:origin,FLOWERA_PRIVATE_DIR:dir,FLOWERA_ORDER_MANAGER_ID:"42",FLOWERA_BOT_TOKEN:"synthetic-token",FLOWERA_WEBHOOK_SECRET:"synthetic_secret_12345678901234567"};
 try{
 const cfg=readOrderConfig(env);assert.equal(cfg.port,8788);assert.equal(cfg.managerId,42);assert.equal(cfg.directOrders,false);assert.equal(readOrderConfig({...env,FLOWERA_DIRECT_ORDERS:"1"}).directOrders,true);
 assert.throws(()=>readOrderConfig({...env,FLOWERA_ORDER_MANAGER_ID:""}));
 assert.throws(()=>readOrderConfig({...env,FLOWERA_ORIGIN:"http://example.test"}));
 assert.throws(()=>readOrderConfig({...env,FLOWERA_WEBHOOK_SECRET:"short"}));
 }finally{rmSync(dir,{recursive:true,force:true})}
});
test("HTTP adapter accepts only configured host and exact webhook route",async()=>{
 let seen=0;
 const server=createOrderServer({origin,webhook:async req=>{seen++;assert.equal(req.headers.get("x-max-bot-api-secret"),"fake");assert.equal(await req.text(),"{}");return new Response("{}",{status:200})}});
 await new Promise(ok=>server.listen(0,"127.0.0.1",ok));
 const call=(path="/max/webhook",host="flowera.example",method="POST",body="{}")=>new Promise((ok,fail)=>{
 const req=request({hostname:"127.0.0.1",port:server.address().port,path,method,headers:{host,"content-type":"application/json","content-length":Buffer.byteLength(body),"x-max-bot-api-secret":"fake"}},res=>{res.resume();res.on("end",()=>ok(res.statusCode))});
 req.on("error",fail);req.end(body);
 });
 try{
 assert.equal(await call(),200);assert.equal(await call("/other"),404);assert.equal(await call("/api/orders"),404);
 assert.equal(await call("/max/webhook","wrong.example"),404);
 assert.equal(await call("/max/webhook","flowera.example","GET",""),405);
 assert.equal(await call("/max/webhook","flowera.example","POST","x".repeat(65537)),413);
 assert.equal(seen,1);
 }finally{await new Promise(ok=>server.close(ok))}
});
test("worker backs off after failures, resets after success, stops cleanly",async()=>{
 let next,delays=[],calls=0,failed=0;
 const stop=startOrderWorker(async()=>{calls++;if(calls===1)throw Error("offline");return true},{
 schedule(fn,ms){next=fn;delays.push(ms);return 1},cancel(){next=null},onFailure(){failed++}
 });
 const tick=async()=>{next();await new Promise(ok=>setImmediate(ok))};
 await tick();await tick();await stop();
 assert.deepEqual(delays,[0,2000,250]);assert.equal(failed,1);assert.equal(next,null);
});
