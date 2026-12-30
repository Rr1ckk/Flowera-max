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

test("absent, archived, filtered, empty survivors and visibility loss stop",async()=>{
  for(const mutate of [
    r=>r[0].productId=999,r=>r[0].isArchived=true,r=>r.forEach(p=>p.isActive=true),
    r=>Object.assign(r[49],{categoryId:41,name:"луковица"}),
    r=>r.slice(0,139).forEach(p=>p.isActive=false),r=>r[49].images=[],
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

import {diagnostics} from "./flowwow-recover-once.mjs";
async function refusal(change){
  const f=fixture(),trace=diagnostics();
  change(f);
  try{await planRecovery(f.args,trace);}
  catch(error){
    const report=trace.report(error);
    for(const [key,value] of Object.entries(report))if(key!=="code")assert.ok(Number.isSafeInteger(value));
    return report;
  }
  assert.fail("unexpected recovery");
}

test("recovery diagnostics distinguish source failures without disclosing errors",async()=>{
  for(const [message,code] of [["https://example.invalid/?secret=private","first-request"],
    ["Flowwow HTTP retries exhausted: 503","first-request-http-retries"]]){
    const r=await refusal(f=>{f.args.makeLoader=()=>async()=>{throw Error(message);};});
    assert.equal(r.code,code);
    assert.doesNotMatch(JSON.stringify(r),/private|secret|503/);
  }
  const short=await refusal(f=>f.rows.pop());
  assert.equal(short.code,"first-pagination-page-size");
  const changed=await refusal(f=>{
    let pass=0;
    f.args.makeLoader=()=>async()=>{f.rows[0].name="private"+(++pass);return {total:298,items:structuredClone(f.rows)};};
  });
  assert.equal(changed.code,"source-content");
  assert.equal(changed.changed,1);
  assert.equal(changed.changedText,1);
  assert.equal(changed.firstTotal,298);
  const absent=await refusal(f=>{f.rows[0].productId=991234;f.rows[1].isArchived=true;});
  assert.equal(absent.code,"source-absent");
  assert.equal(absent.absent,1);
  assert.equal(absent.archived,1);
  assert.equal(absent.inactive,47);
});

test("recovery diagnostics preserve counts through candidate and export guards",async()=>{
  const filtered=await refusal(f=>Object.assign(f.rows[49],{categoryId:41,name:"луковица"}));
  assert.equal(filtered.code,"candidate-catalog-retention");
  assert.equal(filtered.catalogRetained,97);
  const visible=await refusal(f=>f.rows[49].images=[]);
  assert.equal(visible.code,"candidate-visible-retention");
  assert.equal(visible.visibleRetained,90);
  const feed=await refusal(f=>f.rows[48].images=[]);
  assert.equal(feed.code,"feeds-retention");
  assert.equal(feed.exportRequired,91);
  assert.equal(feed.exportRetained,90);
  const prior=await refusal(f=>f.args.oldFeeds["vk.yml"]+='<offer id="999999"></offer>');
  assert.equal(prior.code,"vk-prior-membership");
  assert.equal(prior.vkPriorExtra,1);
  assert.equal(prior.yandexVerified,242);
  assert.equal(prior.vkVerified,242);
  assert.doesNotMatch(JSON.stringify(prior),/999999/);
});

test("recovery diagnostics distinguish approval format, time and expiry",()=>{
  const token=approvalTime("",1000)+"@"+"a".repeat(64);
  for(const [input,time,code] of [["private",0,"approval-format"],[token,0,"approval-time"],[token,1801001,"approval-expired"]]){
    const trace=diagnostics();
    assert.throws(()=>approvalTime(input,time,trace));
    assert.deepEqual(trace.report(),{code});
  }
});

test("recovery diagnostics identify dropped publication settings and dynamic visible coverage",async()=>{
  const settings=await refusal(f=>f.args.previous.retainedApprovals.push({
    productId:999999,firstPublishedAt:"2025-01-01T00:00:00Z",floweraCategory:"",
    floweraPrice:null,priceMode:null,priceSource:null,reviewStatus:"needs_review"
  }));
  assert.equal(settings.code,"first-published");
  assert.equal(settings.publishedMismatch,1);
  assert.equal(settings.manualMismatch,0);
  const f=fixture(),trace=diagnostics();
  f.rows[146].isActive=true;
  f.rows[49].isActive=false;
  const {summary}=await planRecovery(f.args,trace);
  const counts=trace.report();
  assert.equal(summary.visibleRetained,90);
  assert.equal(counts.visibleRetained,90);
  assert.equal(counts.expectedVisible,90);
});

test("dynamic recovery accepts 50 inactive including 49 visible and binds the exact set",async()=>{
  const f=fixture(),trace=diagnostics();
  f.rows[49].isActive=false;
  const plan=await planRecovery(f.args,trace).catch(error=>assert.fail(trace.report(error).code));
  assert.equal(f.calls(),2);
  assert.deepEqual(plan.summary,{inactive:50,retained:97,visibleRetained:90,added:151,
    newlyVisible:151,repriced:0,exported:241});
  f.rows[1].isActive=true;
  f.rows[50].isActive=false;
  const swapped=await planRecovery(f.args);
  assert.deepEqual(swapped.summary,plan.summary);
  assert.notEqual(swapped.approval,plan.approval);
});

test("dynamic recovery handles a different paginated total and rejects second-read drift",async()=>{
  const f=fixture();
  while(f.rows.length<1001)f.rows.push({...f.rows[200],productId:f.rows.length+1,isActive:false});
  let reads=0;
  f.args.makeLoader=()=>async({page,limit})=>{
    reads++;
    return {total:f.rows.length,items:structuredClone(f.rows.slice(page*limit,(page+1)*limit))};
  };
  const plan=await planRecovery(f.args);
  assert.equal(reads,4);
  assert.equal(JSON.parse(plan.artifacts["data/flowwow-products.json"]).total,1001);
  f.args.makeLoader=()=>{
    f.rows[0].isActive=!f.rows[0].isActive;
    return async({page,limit})=>({total:f.rows.length,items:structuredClone(f.rows.slice(page*limit,(page+1)*limit))});
  };
  const trace=diagnostics();
  await assert.rejects(planRecovery(f.args,trace));
  assert.equal(trace.report().code,"source-content");
});
