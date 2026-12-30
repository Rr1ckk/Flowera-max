import test from "node:test";
import assert from "node:assert/strict";
import {approvalTime,planRecovery} from "./flowwow-recover-once.mjs";
import {buildCatalog} from "./catalog-auto-sync.mjs";

function fixture(){
  const rows=Array.from({length:298},(_,i)=>({productId:i+1,name:"Fixture",categoryId:1,
    subCategoryId:1,price:2800,isActive:i>=48 && i!==146,isArchived:false,
    images:["https://example.invalid/test.jpg"]}));
  const previous=buildCatalog(rows.slice(0,147).map(p=>({productId:p.productId,name:p.name,
    isActive:true,isArchived:false,images:p.images,sourceCategoryId:1,sourceSubCategoryId:1,
    flowwowPrice:2800})),{products:[],hiddenProductIds:["140","141","142","143","144","145","146","147"]},
    "2026-01-01T00:00:00Z");
  for(const i of [0,48])Object.assign(previous.products[i],{floweraPrice:1234,priceMode:"manual",priceSource:"manual"});
  const xml=rows.slice(0,139).map(p=>'<offer id="'+p.productId+'"></offer>').join("");
  let calls=0;
  const args={previous,shopId:"1",seasonBytes:'{"mode":"off"}',revision:"a".repeat(40),
    syncedAt:"2026-01-02T00:00:00.000Z",oldFeeds:{"vk.yml":xml,"yandex.yml":xml},
    makeLoader:()=>async()=>{calls++;return {total:298,items:structuredClone(rows)};}};
  return {rows,args,calls:()=>calls};
}

test("two reads, exact loss, retained manual approvals and stable fingerprint",async()=>{
  const f=fixture(),plan=await planRecovery(f.args);
  assert.equal(f.calls(),2);
  assert.deepEqual(plan.summary,{inactive:49,retained:98,visibleRetained:91,added:151,
    newlyVisible:151,repriced:0,exported:242});
  const d=JSON.parse(plan.artifacts["data/flowera-catalog-draft.json"]);
  assert.equal(d.products.find(p=>p.productId===49).floweraPrice,1234);
  assert.equal(d.retainedApprovals.find(p=>p.productId===1).floweraPrice,1234);
  assert.deepEqual(d.hiddenProductIds,f.args.previous.hiddenProductIds);
  f.rows.reverse();
  assert.equal((await planRecovery(f.args)).approval,plan.approval);
  const g=fixture();
  g.rows[1].isActive=true;g.rows[49].isActive=false;
  assert.notEqual((await planRecovery(g.args)).approval,plan.approval);
  const h=fixture();
  h.rows[49].price=5600;
  const changed=await planRecovery(h.args);
  assert.equal(changed.summary.repriced,1);
  assert.notEqual(changed.approval,plan.approval);
});

test("absent, archived, filtered, changed counts, hidden loss swaps and visibility loss stop",async()=>{
  for(const mutate of [
    r=>r[0].productId=999,r=>r[0].isArchived=true,r=>r[0].isActive=true,
    r=>Object.assign(r[49],{categoryId:41,name:"луковица"}),
    r=>{r[146].isActive=true;r[49].isActive=false;},r=>r[49].images=[],
    r=>r[48].images=[]
  ]){
    const f=fixture();mutate(f.rows);
    await assert.rejects(planRecovery(f.args));
  }
});

test("second snapshot drift and prior feed mismatch stop",async()=>{
  const f=fixture();
  let n=0;
  f.args.makeLoader=()=>async()=>{f.rows[0].price=++n;return {total:298,items:structuredClone(f.rows)};};
  await assert.rejects(planRecovery(f.args));
  const g=fixture();g.args.oldFeeds["vk.yml"]+='<offer id="999"></offer>';
  await assert.rejects(planRecovery(g.args));
});

test("approval expires and rejects malformed or future timestamps",()=>{
  const stamp=approvalTime("",1000),token=stamp+"@"+"a".repeat(64);
  assert.equal(approvalTime(token,2000),stamp);
  for(const time of [0,1801001])assert.throws(()=>approvalTime(token,time));
  assert.throws(()=>approvalTime("wrong"));
});
