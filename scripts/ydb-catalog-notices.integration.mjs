import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {readFileSync} from "node:fs";
import {createOrderQuery} from "./ydb-orders.mjs";
import {createCatalogNoticeQueue} from "./ydb-catalog-notices.mjs";
import {processCatalogNotices} from "./catalog-notices-core.mjs";
import {runCatalogControl} from "./catalog-notices-runtime.mjs";
// Hard-coded local endpoint; no live cloud credentials, no real MAX transport.
assert.ok(!process.env.YDB_ENDPOINT,"Refuse SDK discovery override in local tests");
const sdk=createRequire(import.meta.url)("ydb-sdk");
const driver=new sdk.Driver({endpoint:"grpc://localhost:2136",database:"/local",authService:new sdk.AnonymousAuthService()});
try{
 assert.ok(await driver.ready(60000),"Local YDB unavailable");
 const ddl=readFileSync(new URL("../deploy/flowera-catalog-notices.yql",import.meta.url),"utf8").replace(/^--.*$/gm,"");
 for(const sql of ddl.split(";").map(s=>s.trim()).filter(Boolean)){
  await driver.queryClient.do({fn:async session=>{const r=await session.execute({text:sql+";"});await r.opFinished}});
 }
 const run=createOrderQuery(driver,sdk);
 const queue=createCatalogNoticeQueue(run);
 const event={id:"synthetic-concurrency",recipient:"33",text:"Synthetic notice"};
 await Promise.all([queue.enqueue(event),queue.enqueue(event)]);
 const claims=await Promise.all([queue.claim("33"),queue.claim("33")]);
 assert.equal(claims.filter(Boolean).length,1,"Only one concurrent claim allowed");
 const item=claims.find(Boolean);
 await queue.complete({...item,lease:"wrong-lease"});
 assert.equal((await run("SELECT delivered FROM flowera_catalog_notices WHERE notice_id='synthetic-concurrency'u AND recipient='33'u;"))[0].delivered,false);
 await queue.complete(item);
 await queue.enqueue({...event,text:"changed text"});
 assert.equal(await queue.claim("33"),null);
 assert.equal((await run("SELECT body FROM flowera_catalog_notices WHERE notice_id='synthetic-concurrency'u AND recipient='33'u;"))[0].body,event.text);
 const snapshot={syncedAt:"2026-12-13T18:00:00Z",products:[{productId:201,name:"Тестовый букет",isActive:true,isArchived:false,reviewStatus:"price_approved",floweraCategory:"Авторские букеты",floweraPrice:2000,images:["https://example.invalid/a.jpg"],firstPublishedAt:"2026-12-13T18:00:00Z"}]};
 let fail=true;const sent=[];
 const input={catalog:snapshot,owners:[11,22],queue,enabledSince:"2026-12-13T15:00:00Z",now:new Date("2026-12-13T18:05:00Z"),send:async(id,text)=>{if(id===22&&fail)throw Error("synthetic transport failure");assert.match(text,/Тестовый букет/);sent.push(id)}};
 assert.deepEqual(await processCatalogNotices(input),{delivered:1,failed:1});
 assert.deepEqual(await processCatalogNotices(input),{delivered:0,failed:0},"Lease blocks immediate repeat");
 // Advance only the test row's lease, not production time or any real order.
 await run("UPDATE flowera_catalog_notices SET notify_after=Unwrap(CurrentUtcTimestamp()-Interval('PT1M')) WHERE recipient='22'u AND delivered=false;");
 fail=false;
 assert.deepEqual(await processCatalogNotices(input),{delivered:1,failed:0});
 assert.deepEqual(await processCatalogNotices(input),{delivered:0,failed:0});
 assert.deepEqual(sent,[11,22]);
 const rows=await run("SELECT recipient,delivered FROM flowera_catalog_notices;");
 assert.equal(rows.length,3);assert.ok(rows.every(r=>r.delivered===true));
 const controlSent=[];
 let failControl=true;
 const controlSend=async(id,text)=>{assert.match(text,/Проверка уведомлений каталога/);if(id===22&&failControl)throw Error("synthetic");controlSent.push(id)};
 assert.equal(await runCatalogControl({run,owners:[11,22],send:controlSend}),false);
 assert.equal(await queue.claim("22"),null,"Regular queue must exclude control messages");
 await run("UPDATE flowera_catalog_notices SET notify_after=Unwrap(CurrentUtcTimestamp()-Interval('PT1M')) WHERE recipient='22'u AND notice_id='catalog-control-v1'u;");
 failControl=false;
 assert.equal(await runCatalogControl({run,owners:[11,22],send:controlSend}),true);
 assert.equal(await runCatalogControl({run,owners:[11,22],send:controlSend}),true);
 assert.deepEqual(controlSent,[11,22]);
 console.log("Local YDB: control acknowledgements and independent retries verified.");
 console.log("Local YDB: migration, deduplication, concurrent lease, separate retries and completion verified.");
}finally{await driver.destroy()}
