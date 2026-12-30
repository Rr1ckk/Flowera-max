import test from "node:test";
import assert from "node:assert/strict";
import {buildCatalog} from "./catalog-auto-sync.mjs";
import {compareSnapshots} from "./flowwow-compare.mjs";

const row=productId=>({productId,isActive:true,isArchived:false,name:"private",categoryId:1,
  subCategoryId:1,price:2800,images:["https://example.invalid/private"]});
const rows=[101,102,103,104,105].map(row);
const previous=buildCatalog(rows.map(({categoryId,subCategoryId,price,...p})=>({...p,sourceCategoryId:1,sourceSubCategoryId:1,
  flowwowPrice:2800})),{products:[]},"2020-01-01T00:00:00Z");
const read=async()=>JSON.stringify(previous);
function compare(a,b=a){
  const passes=[a,b];
  return compareSnapshots(read,()=>{
    const items=passes.shift();
    return async()=>({total:items.length,items:structuredClone(items)});
  });
}

test("independent paginated reads tolerate ordering and count visible coverage",async()=>{
  let calls=0;
  const result=await compareSnapshots(read,()=>{
    const items=++calls===1?rows:rows.toReversed();
    return async({page})=>({total:5,items:items.slice(page*3,page*3+3)});
  });
  assert.equal(calls,2);
  assert.equal(result.code,"consistent");
  assert.equal(result.visibleRetained,5);
});

test("only aggregate counts leave memory, absent IDs remain unresolved",async()=>{
  const items=[row(101),{...row(102),isActive:false,isArchived:true},{...row(103),isActive:false},
    {...row(104),categoryId:41,name:"луковица"},row(999)];
  assert.deepEqual(await compare(items),{code:"unconfirmed-absence",firstTotal:5,secondTotal:5,
    previous:5,retained:1,archived:1,inactive:1,filtered:1,absent:1,
    previousVisible:5,visibleRetained:1,newSourceIds:1});
});

test("equal totals cannot hide changes or invalid flags",async()=>{
  assert.equal((await compare(rows,[row(999),...rows.slice(1)])).code,"inconsistent");
  assert.equal((await compare(rows,[{...row(101),isActive:false},...rows.slice(1)])).code,"inconsistent");
  assert.deepEqual(await compare([{...row(101),isArchived:"private"}]),{code:"availability"});
});

test("retention fails for removed or no longer visible offers",async()=>{
  for(const change of [{isActive:false},{images:[]}]){
    const result=await compare(rows.map((p,i)=>i<2?{...p,...change}:p));
    assert.equal(result.code,"retention");
    assert.equal(result.visibleRetained,3);
  }
});

test("partial second read and arbitrary errors expose only a fixed failure code",async()=>{
  let pass=0;
  assert.deepEqual(await compareSnapshots(read,()=>{
    pass++;
    return async({page})=>({total:5,items:pass===1?rows:page?[]:[row(101)]});
  }),{code:"second-snapshot"});
  assert.deepEqual(await compareSnapshots(read,()=>{throw Error("private")}),{code:"first-snapshot"});
});
