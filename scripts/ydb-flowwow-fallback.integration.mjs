import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {readFileSync} from "node:fs";
import {createOrderQuery} from "./ydb-orders.mjs";
import {createFallbackJournal} from "./ydb-flowwow-fallback.mjs";
import {runCatalogFallback} from "./flowwow-fallback-runner.mjs";
// Fixed loopback endpoint. No cloud environment or credentials are read.
const sdk=createRequire(import.meta.url)("ydb-sdk");
const driver=new sdk.Driver({endpoint:"grpc://localhost:2136",database:"/local",authService:new sdk.AnonymousAuthService()});
try{
 assert.ok(await driver.ready(60000),"Local YDB unavailable");
 const ddl=readFileSync(new URL("../deploy/flowera-flowwow-fallback.yql",import.meta.url),"utf8").replace(/^--.*$/gm,"").trim();
 await driver.queryClient.do({fn:async session=>{const r=await session.execute({text:ddl});await r.opFinished}});
 const run=createOrderQuery(driver,sdk);
 const journal=createFallbackJournal(run);
 const key="flowwow:2026-12-15T04:00:00.000Z";
 const results=await Promise.all(Array.from({length:8},()=>journal.reserveAttempt(key)));
 assert.equal(results.filter(Boolean).length,1);
 assert.equal(await createFallbackJournal(run).reserveAttempt(key),false);
 assert.equal(await journal.recordOutcome(key,"unknown"),true);
 assert.equal(await journal.recordOutcome(key,"unknown"),true);
 assert.equal(await journal.recordOutcome(key,"accepted"),false);
 assert.equal(await journal.recordOutcome("flowwow:2026-12-15T05:00:00.000Z","accepted"),false);
 assert.equal(await journal.reserveAttempt(key),false);
 await assert.rejects(journal.reserveAttempt("invalid"),/Invalid/);
 const readState=async()=>({now:"2026-12-15T12:00:00Z",syncedAt:"2026-12-15T03:00:00Z",publishedSyncedAt:"2026-12-15T03:00:00Z",
  mainCatalogSha:"a".repeat(64),publishedCatalogSha:"a".repeat(64),runs:[],workflowEnabled:true,runHistoryComplete:true});
 let posts=0;
 const dispatch=async()=>{posts++;throw new Error("synthetic lost response");};
 const options={...journal,readState,dispatch,enabled:true};
 const outcomes=await Promise.all([runCatalogFallback(options),runCatalogFallback(options)]);
 assert.equal(posts,1);
 assert.ok(outcomes.some(o=>o.reason==="dispatch-unconfirmed"));
 assert.equal((await runCatalogFallback({...options,...createFallbackJournal(run)})).reason,"already-reserved");
 assert.equal(posts,1);
 const rows=await run("SELECT generation,outcome FROM flowera_flowwow_fallback_attempts;");
 assert.equal(rows.length,2);assert.ok(rows.every(r=>r.outcome==="unknown"));
 console.log("Local YDB: unique claims, terminal outcomes and lost-response deduplication verified.");
}finally{await driver.destroy();}
