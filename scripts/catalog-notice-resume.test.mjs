// Offline resume-contract checks against the actual HUB selector and queue adapter.
// No credentials, network calls, real recipients, DB writes or MAX requests.
import test from "node:test";
import assert from "node:assert/strict";
import {catalogNotices,processCatalogNotices} from "./catalog-notices-core.mjs";
import {createCatalogNoticeQueue} from "./ydb-catalog-notices.mjs";

const activation="2026-12-24T15:22:00.000Z";
const old="2026-12-20T08:00:00.000Z";
const fresh="2026-12-24T15:30:00.000Z";
const at=new Date("2026-12-24T16:00:00.000Z");
const original="2026-12-14T00:00:00.000Z";
const owners=["101","102"]; // synthetic identifiers
const offer=(id,firstPublishedAt,patch={})=>({productId:id,firstPublishedAt,isActive:true,isArchived:false,
 reviewStatus:"price_approved",name:"Synthetic "+id,floweraCategory:"test",floweraPrice:1000,images:["https://example.invalid/synthetic.jpg"],...patch});
const snapshot=(products,syncedAt="2026-12-24T15:40:00.000Z")=>({products,syncedAt});
const select=(catalog,enabledSince=activation,now=at)=>catalogNotices(catalog,{enabledSince,now});
function mockQueue(rows=[]){
 const entries=new Map(rows.map(row=>[row.id+":"+row.recipient,{...row}]));
 const calls=[];
 return {entries,calls,
  async enqueue(row){calls.push(["enqueue",row.id,row.recipient]);const key=row.id+":"+row.recipient;
   if(!entries.has(key))entries.set(key,{...row,delivered:false});},
  async claim(recipient){calls.push(["claim",recipient]);return [...entries.values()].find(x=>x.recipient===recipient&&!x.delivered)||null;},
  async complete(row){calls.push(["complete",row.id,row.recipient]);entries.get(row.id+":"+row.recipient).delivered=true;}
 };
}

test("existing cutoff selects old groups; new fixed cutoff excludes old and boundary groups",()=>{
 const catalog=snapshot([offer("1",old),offer("2",activation),offer("3",fresh)]);
 const before=select(catalog,original),after=select(catalog);
 assert.equal(before.length,3);assert.equal(after.length,1);assert.equal(after[0].id,before[2].id);
 assert.match(after[0].text,/Synthetic 3/);assert.doesNotMatch(after[0].text,/Synthetic [12]/);
});

test("do not replay even when an old previously approved item changes price or name",()=>{
 const a=snapshot([offer("1",old),offer("2",fresh)]);
 const b=snapshot([offer("1",old,{floweraPrice:2000,name:"Renamed old"}),offer("2",fresh,{floweraPrice:3000})]);
 assert.equal(select(a)[0].id,select(b)[0].id);
 assert.equal(select(b).length,1);assert.doesNotMatch(select(b)[0].text,/Renamed old/);
});

test("no snapshot candidates + truly empty queue causes zero sends",async()=>{
 const queue=mockQueue(),sent=[];
 const result=await processCatalogNotices({catalog:snapshot([offer("1",old)]),owners,queue,
  send:async (...values)=>sent.push(values),enabledSince:activation,now:at});
 assert.deepEqual(result,{delivered:0,failed:0});assert.equal(sent.length,0);
 assert.equal(queue.calls.filter(c=>c[0]==="enqueue").length,0);
});

test("new events are delivered to two synthetic owners once, not repeated on rerun",async()=>{
 const queue=mockQueue(),sent=[],catalog=snapshot([offer("1",old),offer("2",fresh)]);
 const args={catalog,owners,queue,send:async (...values)=>sent.push(values),enabledSince:activation,now:at};
 assert.deepEqual(await processCatalogNotices(args),{delivered:2,failed:0});
 assert.deepEqual(await processCatalogNotices(args),{delivered:0,failed:0});
 assert.deepEqual(sent.map(x=>x[0]),[101,102]);
 assert.ok(sent.every(x=>x[1].includes("Synthetic 2")&&!x[1].includes("Synthetic 1")));
});

test("known hazard: cutoff alone cannot suppress a previously persisted pending row",async()=>{
 const catalog=snapshot([offer("1",old)]);
 const [oldEvent]=select(catalog,original);
 const queue=mockQueue([{...oldEvent,recipient:owners[0],delivered:false}]),sent=[];
 assert.equal(select(catalog).length,0);
 const result=await processCatalogNotices({catalog,owners,queue,send:async (...values)=>sent.push(values),enabledSince:activation,now:at});
 assert.equal(result.delivered,1);assert.equal(sent.length,1);assert.match(sent[0][1],/Synthetic 1/);
 // This deliberately demonstrates the production constraint: never resume with pending rows.
});

test("real YDB claim uses recipient and due state, not the activation cutoff",async()=>{
 const calls=[],queue=createCatalogNoticeQueue(async (query,params)=>{calls.push({query,params});return[];});
 await queue.claim(owners[0]);
 assert.equal(calls.length,1);assert.match(calls[0].query,/delivered=false/);
 assert.match(calls[0].query,/notify_after<=CurrentUtcTimestamp/);
 assert.match(calls[0].query,/notice_id!='catalog-control-v1'/);
 assert.doesNotMatch(calls[0].query,/activation|cutoff|firstPublishedAt/i);
 assert.deepEqual(Object.keys(calls[0].params).sort(),["lease","recipient"]);
});

test("stale-catalog alert is an ongoing condition and waits over eight hours after new cutoff",()=>{
 const catalog=snapshot([offer("1",old)],old);
 assert.equal(select(catalog,activation,new Date("2026-12-24T23:22:00Z")).length,0);
 const notices=select(catalog,activation,new Date("2026-12-24T23:22:01Z"));
 assert.equal(notices.length,1);assert.match(notices[0].id,/^stale-/);
 assert.doesNotMatch(notices[0].text,/Synthetic/);
});

test("invalid or future cutoff fails closed before touching queue or sending",async()=>{
 for(const when of ["not a timestamp","2026-12-31T00:00:00Z"]){
  const queue=mockQueue();
  await assert.rejects(processCatalogNotices({catalog:snapshot([offer("1",old)]),owners,queue,
   send:async()=>assert.fail("Unexpected send"),enabledSince:when,now:at}));
  assert.deepEqual(queue.calls,[]);
 }
});
