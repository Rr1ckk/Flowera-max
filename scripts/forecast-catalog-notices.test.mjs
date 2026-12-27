import test from "node:test";
import assert from "node:assert/strict";
import {forecastNotices} from "./forecast-catalog-notices.mjs";
const now=new Date("2026-12-24T12:00:00Z");
const enabledSince="2026-12-20T00:00:00Z";
const product=(id,firstPublishedAt)=>({productId:id,name:"Synthetic private marker",floweraPrice:100,floweraCategory:"Test",isActive:true,reviewStatus:"price_approved",images:["https://example.invalid/a"],firstPublishedAt});
const fixture={syncedAt:"2026-12-24T11:00:00Z",products:[product("1","2026-12-22T00:00:00Z"),product("2","2026-12-23T00:00:00Z"),product("3","2026-12-23T00:00:00Z"),product("4","2026-12-19T00:00:00Z")]};
const rows=(...counts)=>counts.map(n=>[{n}]);
test("grouped published events, one never queued, no text/recipient query",async()=>{
 const result=await forecastNotices({catalog:fixture,enabledSince,now,run:async(sql,values)=>{
  assert.equal(Object.keys(values).length,2);
  assert.match(sql,/SELECT COUNT\(\*\)/);
  assert.doesNotMatch(sql,/INSERT|UPSERT|UPDATE|DELETE|SELECT body|SELECT recipient|SELECT \*/i);
  assert.ok(Object.values(values).every(id=>/^arrivals-[a-f0-9]{64}$/.test(id)));
  return rows(0,0,2,2);
 }});
 assert.deepEqual(result,{events:2,arrivalEvents:2,staleEvents:0,neverQueued:1,eventsWithTwoAck:1,storedRows:2,acknowledgedRows:2,conditionalNewRowsLower:2,conditionalNewRowsUpper:4});
 assert.doesNotMatch(JSON.stringify(result),/Synthetic private marker|arrivals-/);
});
test("zero candidate events never query DB",async()=>{
 const result=await forecastNotices({catalog:{...fixture,products:[]},enabledSince,now,run:async()=>assert.fail()});
 assert.equal(result.events,0);
 assert.equal(result.conditionalNewRowsUpper,0);
});
test("stale event distinct and strict aggregate bounds",async()=>{
 const catalog={syncedAt:"2026-12-24T01:00:00Z",products:[]};
 const result=await forecastNotices({catalog,enabledSince,now,run:async(sql,values)=>{
  assert.match(Object.values(values)[0],/^stale-/);
  return rows(1,0);
 }});
 assert.equal(result.staleEvents,1);assert.equal(result.neverQueued,0);
 for(const data of [rows(0,1),rows(null,0),rows(1),[]]){
  await assert.rejects(forecastNotices({catalog,enabledSince,now,run:async()=>data}));
 }
});
test("unbounded candidate set fails before DB",async()=>{
 const products=Array.from({length:65},(_,i)=>product(String(i+1),new Date(Date.parse(enabledSince)+(i+1)*60000).toISOString()));
 await assert.rejects(forecastNotices({catalog:{...fixture,products},enabledSince,now,run:async()=>assert.fail()}));
});
