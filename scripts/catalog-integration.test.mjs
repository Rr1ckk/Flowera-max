import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp, mkdir, writeFile, readFile, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {spawnSync} from "node:child_process";
const root=fileURLToPath(new URL(".",import.meta.url));
const fixture=()=>({products:[{productId:101,name:"Тест & букет",description:"Тест <описание>",isActive:true,isArchived:false,reviewStatus:"price_approved",floweraCategory:"Монобукеты",floweraPrice:2000,flowwowPrice:"2800",images:["https://example.invalid/a.jpg"]},{productId:102,name:"Второй букет",description:"",isActive:true,isArchived:false,reviewStatus:"price_approved",floweraCategory:"Авторские букеты",floweraPrice:3000,images:["https://example.invalid/b.jpg"]}]});
const settings={mode:"auto",from:"2026-12-05",through:"2027-01-14"};
async function sandbox(run){
 const dir=await mkdtemp(join(tmpdir(),"flowera-test-"));
 try{await mkdir(join(dir,"data"));await mkdir(join(dir,"assets","seasonal"),{recursive:true});await writeFile(join(dir,"data","flowera-catalog-draft.json"),JSON.stringify(fixture()));await writeFile(join(dir,"assets","seasonal","settings.json"),JSON.stringify(settings));await run(dir)}
 finally{await rm(dir,{recursive:true,force:true})}
}
function cli(dir,file,env={},ok=true){const result=spawnSync(process.execPath,[join(root,file)],{cwd:dir,env:{...process.env,...env},encoding:"utf8",timeout:10000});assert.equal(result.error,undefined);if(ok)assert.equal(result.status,0,result.stderr);else assert.notEqual(result.status,0);return result.stdout}
const readCatalog=dir=>readFile(join(dir,"data","flowera-catalog-draft.json"),"utf8");
const readSeason=dir=>readFile(join(dir,"assets","seasonal","settings.json"),"utf8");
const patch=[{id:"101",oldPrice:2000,oldCategory:"Монобукеты",oldHidden:false,price:2300,category:"Композиции",hidden:false},{id:"102",oldPrice:3000,oldCategory:"Авторские букеты",oldHidden:false,price:3000,category:"Авторские букеты",hidden:true}];
const edit=(dir,mode,changes=patch,ok=true)=>cli(dir,"edit-flowera-batch.mjs",{FLOWERA_EDIT_BATCH:JSON.stringify(changes),FLOWERA_EDIT_MODE:mode},ok);
const season=(dir,mode,p,ok=true)=>cli(dir,"edit-flowera-season.mjs",{FLOWERA_SEASON_PATCH:JSON.stringify(p),FLOWERA_EDIT_MODE:mode},ok);
test("real CLI preview leaves catalog byte-identical",()=>sandbox(async dir=>{const before=await readCatalog(dir);assert.match(edit(dir,"preview"),/Changed products: 2/);assert.equal(await readCatalog(dir),before)}));
test("real CLI saves price, category and hidden status; both feeds agree",()=>sandbox(async dir=>{edit(dir,"save");const result=JSON.parse(await readCatalog(dir));assert.equal(result.products[0].floweraPrice,2300);assert.equal(result.products[0].floweraCategory,"Композиции");assert.equal(result.products[0].flowwowPrice,"2800");assert.deepEqual(result.hiddenProductIds,["102"]);for(const f of ["yandex","vk"]){cli(dir,"generate-"+f+"-yml.mjs");const xml=await readFile(join(dir,f+".yml"),"utf8");assert.match(xml,/<offer id="101"/);assert.doesNotMatch(xml,/<offer id="102"/);assert.match(xml,/<price>2300<\/price>/);assert.match(xml,/<categoryId>4<\/categoryId>/);assert.match(xml,/Тест &amp; букет/);assert.match(xml,/Тест &lt;описание&gt;/)}}));
test("stale second item aborts entire batch and leaves original file intact",()=>sandbox(async dir=>{const before=await readCatalog(dir);edit(dir,"save",[patch[0],{...patch[1],oldPrice:1}],false);assert.equal(await readCatalog(dir),before)}));
test("same package cannot overwrite already updated catalog",()=>sandbox(async dir=>{edit(dir,"save");const before=await readCatalog(dir);edit(dir,"save",patch,false);assert.equal(await readCatalog(dir),before)}));
test("season preview and save are separate and do not touch catalog",()=>sandbox(async dir=>{const before=await readSeason(dir),catalog=await readCatalog(dir);const p={before:settings,after:{...settings,mode:"off"}};season(dir,"preview",p);assert.equal(await readSeason(dir),before);season(dir,"save",p);assert.equal(JSON.parse(await readSeason(dir)).mode,"off");assert.equal(await readCatalog(dir),catalog)}));
test("season rejects stale and invalid dates without writing",()=>sandbox(async dir=>{const before=await readSeason(dir);season(dir,"save",{before:{...settings,mode:"off"},after:settings},false);season(dir,"save",{before:settings,after:{...settings,from:"2026-02-30"}},false);assert.equal(await readSeason(dir),before)}));

test("seasonal exports prioritize approved winter products without changing categories or prices",()=>sandbox(async dir=>{
 const data=fixture();const base=data.products[0];data.products.push({...base,productId:78130362,name:"Амариллис"},{...base,productId:78126530,name:"Нобилис"},{...base,productId:78030466,name:"Зимнее утро",reviewStatus:"needs_review"});
 await writeFile(join(dir,"data","flowera-catalog-draft.json"),JSON.stringify(data));
 for(const mode of ["newyear","off"]){
  await writeFile(join(dir,"assets","seasonal","settings.json"),JSON.stringify({...settings,mode}));
  for(const f of ["yandex","vk"]){cli(dir,"generate-"+f+"-yml.mjs");const xml=await readFile(join(dir,f+".yml"),"utf8");const ids=Array.from(xml.matchAll(/<offer id="(\d+)"/g),m=>m[1]);assert.deepEqual(ids,mode==="newyear"?["78126530","78130362","101","102"]:["101","102","78130362","78126530"]);assert.match(xml,/<price>2000<\/price>/);if(f==="yandex")assert.match(xml,/\?bouquet=78126530<\/url>/);}
 }
}));


import {collectFlowwowSnapshot} from "./flowwow-snapshot-guard.mjs";
const snapshotPage=(total,ids)=>({total,items:ids.map(productId=>({productId}))});
const collectFixture=(pages,options={})=>collectFlowwowSnapshot(async ({page})=>{
  assert.ok(page<pages.length,"unexpected extra page");
  return pages[page];
},{limit:2,...options});
test("Flowwow snapshot accepts stable complete pagination",async()=>{
  assert.deepEqual(await collectFixture([snapshotPage(3,[1,2]),snapshotPage("3",[3])]),[{productId:1},{productId:2},{productId:3}]);
});
test("Flowwow snapshot rejects total changes in both directions",async()=>{
  for(const total of [2,4]) await assert.rejects(collectFixture([snapshotPage(3,[1,2]),snapshotPage(total,[3])]),/total changed/);
});
test("Flowwow snapshot rejects an empty initial or intermediate page",async()=>{
  await assert.rejects(collectFixture([snapshotPage(0,[])]),/empty/);
  await assert.rejects(collectFixture([snapshotPage(3,[1,2]),snapshotPage(3,[])]),/Incomplete/);
});
test("Flowwow snapshot rejects duplicate IDs even with different representations",async()=>{
  await assert.rejects(collectFixture([snapshotPage(3,[1,2]),snapshotPage(3,["1"])]),/duplicate/);
});
test("Flowwow snapshot rejects invalid IDs and malformed totals",async()=>{
  for(const id of [null,0,"",{},1.5,Number.MAX_SAFE_INTEGER+1]) await assert.rejects(collectFixture([snapshotPage(1,[id])]),/product ID/);
  for(const total of [null,true,-1,1.5," ",Number.MAX_SAFE_INTEGER+1]) await assert.rejects(collectFixture([snapshotPage(total,[1])]),/Invalid/);
});
test("Flowwow snapshot rejects oversized pages and excess items",async()=>{
  await assert.rejects(collectFixture([snapshotPage(3,[1,2,3])]),/oversized/);
  await assert.rejects(collectFixture([snapshotPage(1,[1,2])]),/oversized/);
});
test("Flowwow snapshot bounds pagination and propagates transport failure",async()=>{
  await assert.rejects(collectFixture([snapshotPage(3,[1,2])],{maxPages:1}),/page limit/);
  await assert.rejects(collectFlowwowSnapshot(async()=>{throw new Error("fixture transport failure")}),/fixture transport failure/);
});


import {buildCatalog} from "./catalog-auto-sync.mjs";
import {editProduct} from "./catalog-edit-core.mjs";
const syncFixture=(productId,overrides={})=>({productId,name:"Fixture bouquet",isActive:true,isArchived:false,sourceCategoryId:1,sourceSubCategoryId:1,flowwowPrice:2800,flowwowCurrency:"RUB",images:["https://example.invalid/fixture.jpg"],...overrides});
const syncT1="2026-12-01T10:00:00Z",syncT2="2026-12-02T10:00:00Z",syncT3="2026-12-03T10:00:00Z";
const syncEmpty={products:[],hiddenProductIds:[],retainedApprovals:[]};
// Synthetic approved descriptions only; never modify the checked-in offers.
test("manual description survives sync and other edits without affecting neighboring products",()=>{
  const manual="Описание & <цветы> 🌷";
  const old=buildCatalog([syncFixture(101,{description:"Source 1"}),syncFixture(102,{description:"Source 2"})],syncEmpty,syncT1);
  Object.assign(old.products[0],{description:manual,descriptionOverride:manual});
  const edited=editProduct(old,{id:101,price:2300,category:"Композиции",hidden:true}).catalog;
  const source=[syncFixture(101,{description:"Fresh source 1"}),syncFixture(102,{description:"Fresh source 2"})];
  const before=JSON.stringify({source,edited});
  const next=validatePreviousDraft(buildCatalog(source,edited,syncT2));
  assert.equal(next.products[0].description,manual);
  assert.equal(next.products[0].descriptionOverride,manual);
  assert.equal(next.products[0].floweraPrice,2300);
  assert.equal(next.products[0].floweraCategory,"Композиции");
  assert.deepEqual(next.hiddenProductIds,["101"]);
  assert.equal(next.products[1].description,"Fresh source 2");
  assert.equal(Object.hasOwn(next.products[1],"descriptionOverride"),false);
  assert.equal(JSON.stringify({source,edited}),before);
});
test("explicit description survives missing, inactive and archived offers, and can return",()=>{
  const manual="Согласованный текст";
  for(const gone of [[],[syncFixture(101,{isActive:false})],[syncFixture(101,{isArchived:true})]]){
    const old=buildCatalog([syncFixture(101,{description:"Source"}),syncFixture(102)],syncEmpty,syncT1);
    Object.assign(old.products[0],{description:manual,descriptionOverride:manual});
    const absent=validatePreviousDraft(buildCatalog([...gone,syncFixture(102)],old,syncT2));
    assert.deepEqual(absent.products.map(p=>p.productId),[102]);
    assert.equal(absent.retainedApprovals.find(p=>p.productId===101).descriptionOverride,manual);
    const returned=validatePreviousDraft(buildCatalog([syncFixture(101,{description:"New source"}),syncFixture(102)],absent,syncT3));
    assert.equal(returned.products[0].description,manual);
    assert.equal(returned.products[0].descriptionOverride,manual);
    assert.equal(returned.retainedApprovals.some(p=>p.productId===101),false);
  }
});
test("description override guard rejects invalid or inconsistent published settings",()=>{
  for(const invalid of [null,undefined,0,{},"", "  ","x".repeat(3001),"bad\u0000","bad\uD800","bad\uFFFE"]){
    const old=validDraftFixture();
    Object.assign(old.products[0],{description:invalid,descriptionOverride:invalid});
    assert.throws(()=>validatePreviousDraft(old),/Invalid manual description override/);
  }
  const old=validDraftFixture();
  Object.assign(old.products[0],{description:"Source",descriptionOverride:"Different manual"});
  assert.throws(()=>validatePreviousDraft(old),/Inconsistent manual description override/);
  old.products[0].description="Different manual";
  const absent=buildCatalog([syncFixture(102)],old,syncT2);
  absent.retainedApprovals[0].descriptionOverride="";
  assert.throws(()=>validatePreviousDraft(absent),/Invalid manual description override/);
});
test("no explicit override means source stays unchanged and cannot supply an override",()=>{
  const original="  Источник 🌷\n";
  const source=syncFixture(101,{description:original,descriptionOverride:"not an approved edit"});
  const next=buildCatalog([source],syncEmpty,syncT1);
  assert.equal(next.products[0].description,original);
  assert.equal(Object.hasOwn(next.products[0],"descriptionOverride"),false);
  const revised=buildCatalog([syncFixture(101,{description:""})],next,syncT2);
  assert.equal(revised.products[0].description,"");
});
test("isolated candidate keeps source snapshot and exports approved override in both YML feeds",async()=>{
  const previous=validDraftFixture(),manual="Проверка & <цветы> 🌷";
  Object.assign(previous.products[0],{description:manual,descriptionOverride:manual});
  const before=JSON.stringify(previous);
  const candidate=await prepareFlowwowCandidate({readDraft:async()=>before,loadPage:async()=>({total:2,items:[candidateRaw(101,{description:"Source only"}),candidateRaw(102,{description:"Other offer"})]}),shopId:123,syncedAt:syncT2,minRetainedFraction:1,pagination:{limit:2}});
  assert.equal(candidate.feed.products[0].description,"Source only");
  assert.equal(Object.hasOwn(candidate.feed.products[0],"descriptionOverride"),false);
  assert.equal(candidate.draft.products[0].description,manual);
  assert.equal(JSON.stringify(previous),before);
  const staged=await stageFlowwowArtifacts({candidate,previousDraft:previous,seasonalSettings:settings,minRetainedFraction:1});
  for(const name of ["vk","yandex"]){
    const xml=staged.artifacts[name+".yml"];
    assert.match(xml,/<description>Проверка &amp; &lt;цветы&gt; 🌷<\/description>/u);
    assert.doesNotMatch(xml,/Source only/);
    assert.match(xml,/<description>Other offer<\/description>/);
  }
});
test("Flowwow sync preserves manual price and category, updates only automatic price",()=>{
  const first=buildCatalog([syncFixture(101),syncFixture(102)],syncEmpty,syncT1);
  const edited=editProduct(first,{id:101,price:2300,category:"Композиции",hidden:true}).catalog;
  const next=buildCatalog([syncFixture(101,{flowwowPrice:4200,sourceSubCategoryId:2}),syncFixture(102,{flowwowPrice:4200})],edited,syncT2);
  assert.equal(next.products[0].floweraPrice,2300);
  assert.equal(next.products[0].floweraCategory,"Композиции");
  assert.equal(next.products[0].priceMode,"manual_approved");
  assert.equal(next.products[0].firstPublishedAt,syncT1);
  assert.equal(next.products[1].floweraPrice,3000);
  assert.deepEqual(next.hiddenProductIds,["101"]);
});
test("manual approvals and first publication survive disappearance or inactivity",()=>{
  for(const missing of [[],[syncFixture(101,{isActive:false})],[syncFixture(101,{isArchived:true})]]){
    const first=buildCatalog([syncFixture(101),syncFixture(102)],syncEmpty,syncT1);
    const edited=editProduct(first,{id:101,price:2300,category:"Композиции",hidden:true}).catalog;
    const absent=buildCatalog([...missing,syncFixture(102)],edited,syncT2);
    assert.deepEqual(absent.products.map(p=>p.productId),[102]);
    assert.deepEqual(absent.hiddenProductIds,["101"]);
    assert.equal(absent.retainedApprovals.find(p=>p.productId===101).floweraPrice,2300);
    const returned=buildCatalog([syncFixture(101,{flowwowPrice:4200}),syncFixture(102)],absent,syncT3);
    const p=returned.products.find(p=>p.productId===101);
    assert.equal(p.floweraPrice,2300);
    assert.equal(p.floweraCategory,"Композиции");
    assert.equal(p.firstPublishedAt,syncT1);
    assert.deepEqual(returned.hiddenProductIds,["101"]);
    assert.ok(!returned.retainedApprovals.some(p=>p.productId===101));
  }
});
test("returned hidden offer stays absent from both exported feeds",()=>sandbox(async dir=>{
  const first=buildCatalog([syncFixture(101),syncFixture(102)],syncEmpty,syncT1);
  const edited=editProduct(first,{id:101,price:2300,category:"Композиции",hidden:true}).catalog;
  const absent=buildCatalog([syncFixture(102)],edited,syncT2);
  const returned=buildCatalog([syncFixture(101,{flowwowPrice:4200}),syncFixture(102)],absent,syncT3);
  await writeFile(join(dir,"data","flowera-catalog-draft.json"),JSON.stringify(returned));
  for(const f of ["yandex","vk"]){
    cli(dir,"generate-"+f+"-yml.mjs");
    const xml=await readFile(join(dir,f+".yml"),"utf8");
    assert.doesNotMatch(xml,/<offer id="101"/);
    assert.match(xml,/<offer id="102"/);
  }
}));


import {validatePreviousDraft,loadPreviousDraft} from "./flowwow-previous-draft-guard.mjs";
const validDraftFixture=()=>buildCatalog([syncFixture(101),syncFixture(102)],syncEmpty,syncT1);
test("previous draft guard accepts manual, auto and retained settings without mutation",async()=>{
  const edited=editProduct(validDraftFixture(),{id:101,price:2300,category:"Композиции",hidden:true}).catalog;
  const absent=buildCatalog([syncFixture(102)],edited,syncT2);
  const bytes=JSON.stringify(absent);
  assert.deepEqual(await loadPreviousDraft(async()=>bytes),absent);
  assert.equal(validatePreviousDraft(absent),absent);
  assert.equal(JSON.stringify(absent),bytes);
});
test("previous draft guard refuses missing, corrupt and empty snapshots",async()=>{
  await assert.rejects(loadPreviousDraft(async()=>{throw Object.assign(new Error("missing fixture"),{code:"ENOENT"})}),{code:"ENOENT"});
  await assert.rejects(loadPreviousDraft(async()=>"{"),SyntaxError);
  for(const d of [{},{...validDraftFixture(),total:0,products:[]},{...validDraftFixture(),total:99},{...validDraftFixture(),hiddenProductIds:null}]){
    assert.throws(()=>validatePreviousDraft(d),/structure/);
  }
});
test("previous draft guard refuses unknown fields and duplicate IDs rather than dropping decisions",()=>{
  for(const change of [
    d=>{d.unrecognizedSetting=true},
    d=>{d.products[0].customPrice=500},
    d=>{d.products[1].productId=d.products[0].productId},
    d=>{d.retainedApprovals.push({...d.products[0]})},
    d=>{d.hiddenProductIds=["101",101]},
    d=>{d.products[0].floweraCategory="Unknown category"},
    d=>{d.products[0].floweraPrice=null},
    d=>{d.products[0].firstPublishedAt="bad timestamp"}
  ]){
    const d=validDraftFixture();change(d);
    assert.throws(()=>validatePreviousDraft(d),/previous catalog|hidden product/);
  }
});


import {createFlowwowPageLoader} from "./flowwow-page-loader.mjs";
const retryFixture=(steps,options={})=>{
 let time=0;const calls=[],waits=[];
 const load=createFlowwowPageLoader({token:"fixture-not-a-secret",shopId:123,now:()=>time,wallNow:()=>0,random:()=>0,
   sleep:async ms=>{waits.push(ms);time+=ms;},
   fetchImpl:async(url,request)=>{calls.push({url,request});const step=steps.shift();assert.ok(step);if(step instanceof Error)throw step;return step;},...options});
 return {load,calls,waits};
};
const fakeHttp=(status,after=null)=>({status,ok:status===200,headers:{get:()=>after},json:async()=>{if(status!==200)throw new Error("error body must never be read");return snapshotPage(1,[101]);}});
test("Flowwow loader recovers from 429 and 503 with bounded retries",async()=>{
 const x=retryFixture([fakeHttp(429,"2"),fakeHttp(503),fakeHttp(200)]);
 assert.deepEqual(await x.load({page:0,limit:2}),snapshotPage(1,[101]));
 assert.deepEqual(x.waits,[2000,500]);assert.equal(x.calls.length,3);
 assert.deepEqual(JSON.parse(x.calls[0].request.body),{page:0,limit:2});
 assert.equal(x.calls[0].request.redirect,"error");
 assert.ok(x.calls[0].request.signal instanceof AbortSignal);
});
test("Flowwow loader retries transport errors but not permanent HTTP errors",async()=>{
 const x=retryFixture([new TypeError("fixture"),fakeHttp(200)]);
 await x.load({page:0,limit:2});assert.equal(x.calls.length,2);
 for(const status of [400,401,403,404]){
   const y=retryFixture([fakeHttp(status)]);
   await assert.rejects(y.load({page:0,limit:2}),new RegExp("HTTP "+status));
   assert.equal(y.calls.length,1);
 }
});
test("Flowwow loader stops after three attempts and refuses retry outside shared budget",async()=>{
 const x=retryFixture([fakeHttp(500),fakeHttp(502),fakeHttp(503)]);
 await assert.rejects(x.load({page:0,limit:2}),/retries exhausted/);assert.equal(x.calls.length,3);
 const y=retryFixture([fakeHttp(429,"60")],{budgetMs:1000});
 await assert.rejects(y.load({page:0,limit:2}),/budget/);assert.deepEqual(y.waits,[]);
 const z=retryFixture([fakeHttp(503),fakeHttp(200),fakeHttp(429,"1")],{budgetMs:1000});
 await z.load({page:0,limit:2});
 await assert.rejects(z.load({page:1,limit:2}),/budget/);
});
test("Flowwow loader honors HTTP date retry-after and does not retry bad JSON",async()=>{
 const x=retryFixture([fakeHttp(429,new Date(3000).toUTCString()),fakeHttp(200)]);
 await x.load({page:0,limit:2});assert.deepEqual(x.waits,[3000]);
 const y=retryFixture([{...fakeHttp(200),json:async()=>{throw new SyntaxError("fixture");}}]);
 await assert.rejects(y.load({page:0,limit:2}),/Invalid or expired/);assert.equal(y.calls.length,1);
});
test("Flowwow loader passes abort signal and exhausts real request timeouts",async()=>{
 let calls=0;
 const load=createFlowwowPageLoader({token:"fixture",shopId:123,maxAttempts:2,attemptTimeoutMs:5,budgetMs:2000,sleep:async()=>{},
   fetchImpl:async(_url,{signal})=>new Promise((resolve,reject)=>{
     calls++;
     const keepAlive=setTimeout(()=>reject(new Error("fixture abort not received")),200);
     signal.addEventListener("abort",()=>{clearTimeout(keepAlive);reject(signal.reason);},{once:true});
   })});
 await assert.rejects(load({page:0,limit:2}),/transport retries exhausted/);
 assert.equal(calls,2);
});


import {prepareFlowwowCandidate} from "./flowwow-candidate.mjs";
const candidateRaw=(id,overrides={})=>({productId:id,name:"Fixture bouquet",isActive:true,isArchived:false,categoryId:1,subCategoryId:1,price:4200,currency_code:"RUB",images:["https://example.invalid/fixture.jpg"],...overrides});
const candidateOpts=(dir,loadPage,overrides={})=>({readDraft:()=>readCatalog(dir),loadPage,shopId:123,syncedAt:syncT2,minRetainedFraction:0.5,pagination:{limit:2},...overrides});
test("isolated full candidate recovers transient API failure and preserves manual decisions, feeds agree",()=>sandbox(async dir=>{
  const previous=editProduct(validDraftFixture(),{id:101,price:2300,category:"Композиции",hidden:true}).catalog;
  await writeFile(join(dir,"data","flowera-catalog-draft.json"),JSON.stringify(previous));
  const before=await readCatalog(dir);
  const ok=items=>({...fakeHttp(200),json:async()=>({total:3,items})});
  const transport=retryFixture([fakeHttp(503),ok([candidateRaw(101),candidateRaw(102)]),ok([candidateRaw(103)])]);
  const candidate=await prepareFlowwowCandidate(candidateOpts(dir,transport.load));
  assert.equal(transport.calls.length,3);
  assert.equal(await readCatalog(dir),before);
  assert.equal(candidate.feed.total,3);
  assert.equal(candidate.draft.total,3);
  assert.equal(candidate.draft.products[0].floweraPrice,2300);
  assert.equal(candidate.draft.products[0].floweraCategory,"Композиции");
  assert.deepEqual(candidate.draft.hiddenProductIds,["101"]);
  assert.equal(candidate.draft.products[1].floweraPrice,3000);
  await writeFile(join(dir,"data","flowera-catalog-draft.json"),JSON.stringify(candidate.draft));
  for(const f of ["yandex","vk"]){
    cli(dir,"generate-"+f+"-yml.mjs");
    const xml=await readFile(join(dir,f+".yml"),"utf8");
    assert.doesNotMatch(xml,/<offer id="101"/);
    assert.deepEqual(Array.from(xml.matchAll(/<offer id="(\d+)"/g),m=>m[1]).sort(),["102","103"]);
    assert.match(xml,/<price>3000<\/price>/);
  }
}));
test("isolated candidate rejects corrupt baseline before requesting any product",()=>sandbox(async dir=>{
  await writeFile(join(dir,"data","flowera-catalog-draft.json"),"{");
  let calls=0;
  await assert.rejects(prepareFlowwowCandidate(candidateOpts(dir,async()=>{calls++;return {};})),SyntaxError);
  assert.equal(calls,0);assert.equal(await readCatalog(dir),"{");
}));
test("isolated candidate leaves old snapshot and both feeds intact on inconsistent input",()=>sandbox(async dir=>{
  await writeFile(join(dir,"data","flowera-catalog-draft.json"),JSON.stringify(validDraftFixture()));
  for(const f of ["yandex","vk"])cli(dir,"generate-"+f+"-yml.mjs");
  const files=["data/flowera-catalog-draft.json","yandex.yml","vk.yml"];
  const before=await Promise.all(files.map(f=>readFile(join(dir,f),"utf8")));
  const cases=[
    [async()=>({total:0,items:[]}),/empty/],
    [async()=>({total:1,items:[candidateRaw(999)]}),/loss/],
    [async()=>({total:1,items:[candidateRaw(101,{isActive:undefined})]}),/flags/],
    [async({page})=>page===0?{total:3,items:[candidateRaw(101),candidateRaw(102)]}:{total:2,items:[candidateRaw(103)]},/total changed/],
    [async()=>{throw new Error("fixture unavailable");},/unavailable/]
  ];
  for(const [loadPage,expected] of cases){
    await assert.rejects(prepareFlowwowCandidate(candidateOpts(dir,loadPage)),expected);
    assert.deepEqual(await Promise.all(files.map(f=>readFile(join(dir,f),"utf8"))),before);
  }
  await assert.rejects(prepareFlowwowCandidate(candidateOpts(dir,async()=>({}),{syncedAt:syncT1})),/not newer/);
  await assert.rejects(prepareFlowwowCandidate(candidateOpts(dir,async()=>({}),{minRetainedFraction:undefined})),/configuration/);
}));


test("candidate blocks mass loss of approved visible products even when IDs stay",()=>sandbox(async dir=>{
  // A formerly auto-priced offer can remain in draft but lose approval when source prices become invalid.
  const previous=validDraftFixture();
  await writeFile(join(dir,"data","flowera-catalog-draft.json"),JSON.stringify(previous));
  const before=await readCatalog(dir);
  await assert.rejects(prepareFlowwowCandidate(candidateOpts(dir,async()=>({total:2,items:[candidateRaw(101,{price:null}),candidateRaw(102,{price:null})]}))),/previously visible/);
  assert.equal(await readCatalog(dir),before);
}));
test("offline replay of current checked-in catalog and Flowwow snapshot is compatible",async()=>{
  const read=name=>readFile(new URL("../data/"+name,import.meta.url),"utf8");
  const baseline=JSON.parse(await read("flowera-catalog-draft.json"));
  const source=JSON.parse(await read("flowwow-products.json"));
  const raw=source.products.map(p=>({productId:p.productId,name:p.name,description:p.description,
    isActive:p.isActive,isArchived:p.isArchived,available:p.available,stock:p.stock,
    categoryId:p.sourceCategoryId,subCategoryId:p.sourceSubCategoryId,price:p.flowwowPrice,
    pricef:p.flowwowPriceNumeric,discount:p.flowwowDiscount,discountf:p.flowwowDiscountFraction,
    currency_code:p.flowwowCurrency,images:p.images,url:p.flowwowUrl}));
  const syncedAt=new Date(Date.parse(baseline.syncedAt)+1000).toISOString();
  const result=await prepareFlowwowCandidate({readDraft:()=>Promise.resolve(JSON.stringify(baseline)),
    loadPage:async({page,limit})=>({total:raw.length,items:raw.slice(page*limit,(page+1)*limit)}),
    shopId:source.shopId,syncedAt,minRetainedFraction:1,pagination:{limit:50}});
  assert.deepEqual(result.feed.products,source.products);
  assert.deepEqual(result.draft.hiddenProductIds,baseline.hiddenProductIds);
  assert.deepEqual(result.draft.retainedApprovals,baseline.retainedApprovals);
  const settings=p=>[p.productId,p.floweraCategory,p.floweraPrice,p.priceMode,p.priceSource,p.reviewStatus,p.firstPublishedAt];
  assert.deepEqual(result.draft.products.map(settings),baseline.products.map(settings));
  // Replay the entire synchronization staging, not just its candidate builder.
  // The current published catalog deliberately has different categories in Yandex and VK.
  const seasonalSettings=JSON.parse(await readFile(new URL("../assets/seasonal/settings.json",import.meta.url),"utf8"));
  const staged=await stageFlowwowArtifacts({candidate:result,previousDraft:baseline,seasonalSettings,minRetainedFraction:1});
  const offerMap=xml=>new Map([...xml.matchAll(/<offer id="(\d+)"(?: available="true")?>([\s\S]*?)<\/offer>/g)].map(([,id,body])=>[id,{
    price:body.match(/<price>([^<]+)<\/price>/)?.[1],
    category:body.match(/<categoryId>(\d+)<\/categoryId>/)?.[1]
  }]));
  for(const name of ["yandex","vk"]){
    const published=offerMap(await readFile(new URL("../"+name+".yml",import.meta.url),"utf8"));
    const generated=offerMap(staged.artifacts[name+".yml"]);
    assert.equal(generated.size,staged.offers);
    assert.deepEqual(generated,published);
  }
});


import {stageFlowwowArtifacts} from "./flowwow-stage-artifacts.mjs";
test("staging returns four validated artifacts and SHA256 hashes without touching working files",()=>sandbox(async dir=>{
 const previous=editProduct(validDraftFixture(),{id:101,price:2300,category:"Композиции",hidden:true}).catalog;
 await writeFile(join(dir,"data","flowera-catalog-draft.json"),JSON.stringify(previous));
 for(const f of ["yandex","vk"])cli(dir,"generate-"+f+"-yml.mjs");
 const paths=["data/flowera-catalog-draft.json","yandex.yml","vk.yml"];
 const before=await Promise.all(paths.map(f=>readFile(join(dir,f),"utf8")));
 const candidate=await prepareFlowwowCandidate(candidateOpts(dir,async()=>({total:2,items:[candidateRaw(101),candidateRaw(102)]})));
 const staged=await stageFlowwowArtifacts({candidate,previousDraft:previous,seasonalSettings:settings,minRetainedFraction:1});
 assert.equal(staged.offers,1);assert.equal(Object.keys(staged.artifacts).length,4);
 assert.equal(JSON.parse(staged.artifacts["data/flowera-catalog-draft.json"]).products[0].floweraPrice,2300);
 for(const f of ["yandex.yml","vk.yml"]){
  assert.doesNotMatch(staged.artifacts[f],/<offer id="101"/);
  assert.match(staged.artifacts[f],/<offer id="102"/);
 }
 assert.ok(Object.values(staged.hashes).every(h=>/^[a-f0-9]{64}$/.test(h)));
 assert.deepEqual(await Promise.all(paths.map(f=>readFile(join(dir,f),"utf8"))),before);
}));
test("staging refuses invalid XML and export loss without touching prior catalog",()=>sandbox(async dir=>{
 const previous=editProduct(validDraftFixture(),{id:101,price:2300}).catalog;
 await writeFile(join(dir,"data","flowera-catalog-draft.json"),JSON.stringify(previous));
 const before=await readCatalog(dir);
 const run=async(items)=>{
  const candidate=await prepareFlowwowCandidate(candidateOpts(dir,async()=>({total:2,items})));
  return stageFlowwowArtifacts({candidate,previousDraft:previous,seasonalSettings:settings,minRetainedFraction:1});
 };
 await assert.rejects(run([candidateRaw(101,{images:[]}),candidateRaw(102)]),/exportable/);
 await assert.rejects(run([candidateRaw(101,{description:"Bad "+String.fromCharCode(1)}),candidateRaw(102)]),/Invalid generated feed/);
 assert.equal(await readCatalog(dir),before);
}));


import {runGuardedSync} from "./flowwow-guarded-sync.mjs";
test("guarded entrypoint writes all four artifacts only after successful validation",()=>sandbox(async dir=>{
  const previous=editProduct(validDraftFixture(),{id:101,price:2300,category:"Композиции",hidden:true}).catalog;
  await writeFile(join(dir,"data","flowera-catalog-draft.json"),JSON.stringify(previous));
  const result=await runGuardedSync({...candidateOpts(dir,async()=>({total:2,items:[candidateRaw(101),candidateRaw(102)]})),root:dir,minRetainedFraction:1});
  assert.equal(result.offers,1);assert.equal(result.total,2);
  const output=JSON.parse(await readCatalog(dir));
  assert.equal(output.products[0].floweraPrice,2300);
  assert.deepEqual(output.hiddenProductIds,["101"]);
  assert.equal(JSON.parse(await readFile(join(dir,"data","flowwow-products.json"),"utf8")).total,2);
  for(const f of ["yandex","vk"]){const xml=await readFile(join(dir,f+".yml"),"utf8");assert.doesNotMatch(xml,/<offer id="101"/);assert.match(xml,/<offer id="102"/);}
}));
test("guarded entrypoint refuses destructive input and retains all four existing files",()=>sandbox(async dir=>{
  await writeFile(join(dir,"data","flowera-catalog-draft.json"),JSON.stringify(validDraftFixture()));
  await writeFile(join(dir,"data","flowwow-products.json"),"old source");
  for(const f of ["yandex","vk"])cli(dir,"generate-"+f+"-yml.mjs");
  const paths=["data/flowera-catalog-draft.json","data/flowwow-products.json","yandex.yml","vk.yml"];
  const before=await Promise.all(paths.map(f=>readFile(join(dir,f),"utf8")));
  for(const loadPage of [async()=>({total:0,items:[]}),async()=>({total:1,items:[candidateRaw(999)]})]){
    await assert.rejects(runGuardedSync({...candidateOpts(dir,loadPage),root:dir,minRetainedFraction:1}));
    assert.deepEqual(await Promise.all(paths.map(f=>readFile(join(dir,f),"utf8"))),before);
  }
}));
test("guarded entrypoint refuses changed local baseline before writing any artifact",()=>sandbox(async dir=>{
  await writeFile(join(dir,"data","flowera-catalog-draft.json"),JSON.stringify(validDraftFixture()));
  const updated=editProduct(validDraftFixture(),{id:101,price:2300}).catalog;
  const loadPage=async()=>{await writeFile(join(dir,"data","flowera-catalog-draft.json"),JSON.stringify(updated));return {total:2,items:[candidateRaw(101),candidateRaw(102)]};};
  await assert.rejects(runGuardedSync({...candidateOpts(dir,loadPage),root:dir}),/baseline changed/);
  assert.deepEqual(JSON.parse(await readCatalog(dir)),updated);
  await assert.rejects(readFile(join(dir,"yandex.yml"),"utf8"),{code:"ENOENT"});
}));


import {decideCatalogFallback} from "./flowwow-fallback-policy.mjs";
const fallbackFixture=()=>({now:"2026-12-15T12:00:00Z",syncedAt:"2026-12-15T04:00:00Z",publishedSyncedAt:"2026-12-15T04:00:00Z",mainCatalogSha:"a".repeat(64),publishedCatalogSha:"a".repeat(64),runs:[],workflowEnabled:true,runHistoryComplete:true});
test("external fallback policy requests dispatch only for verified stale catalog",()=>{
 assert.deepEqual(decideCatalogFallback(fallbackFixture()),{action:"dispatch",reason:"catalog-stale"});
 const f=fallbackFixture();f.syncedAt=f.publishedSyncedAt="2026-12-15T06:00:00Z";
 assert.equal(decideCatalogFallback(f).reason,"catalog-fresh");
});
test("external fallback policy suppresses overlapping or recent runs",()=>{
 for(const status of ["queued","in_progress","waiting","pending","requested"]){
   const f={...fallbackFixture(),runs:[{status,createdAt:"2026-12-15T10:00:00Z"}]};
   assert.equal(decideCatalogFallback(f).reason,"run-active");
 }
 assert.equal(decideCatalogFallback({...fallbackFixture(),runs:[{status:"completed",createdAt:"2026-12-15T11:30:00Z"}]}).reason,"recent-attempt");
});
test("external fallback policy alerts on stale publication rather than rewriting the catalog",()=>{
 assert.equal(decideCatalogFallback({...fallbackFixture(),publishedSyncedAt:"2026-12-15T03:00:00Z"}).reason,"publication-not-confirmed");
 assert.equal(decideCatalogFallback({...fallbackFixture(),publishedCatalogSha:"b".repeat(64)}).reason,"publication-not-confirmed");
});
test("external fallback policy fails closed on unknown state or incomplete run history",()=>{
 for(const patch of [{workflowEnabled:false},{runHistoryComplete:false},{publishedSyncedAt:null},{syncedAt:"2026-12-16T00:00:00Z"},{runs:[{status:"unknown",createdAt:"2026-12-15T10:00:00Z"}]}]){
   assert.equal(decideCatalogFallback({...fallbackFixture(),...patch}).action,"alert");
 }
});


import {runCatalogFallback} from "./flowwow-fallback-runner.mjs";
const watchdogFixture=(overrides={})=>{
 const claims=new Set(),outcomes=new Map(),posts=[];
 const adapters={readState:async()=>fallbackFixture(),reserveAttempt:async key=>{
   if(claims.has(key))return false;
   claims.add(key);return true;
 },recordOutcome:async(key,value)=>{outcomes.set(key,value);return true;},dispatch:async target=>{posts.push(target);return {accepted:true};},...overrides};
 return {adapters,claims,outcomes,posts};
};
test("watchdog defaults to dry-run and never reserves or dispatches",async()=>{
 const x=watchdogFixture();
 assert.equal((await runCatalogFallback(x.adapters)).action,"dry-run");
 assert.equal(x.claims.size,0);assert.equal(x.posts.length,0);
});
test("watchdog durable unique claim suppresses concurrent and repeated dispatch",async()=>{
 const x=watchdogFixture();
 const opts={...x.adapters,enabled:true};
 const outcomes=await Promise.all([runCatalogFallback(opts),runCatalogFallback(opts)]);
 assert.equal(outcomes.filter(o=>o.action==="submitted").length,1);
 assert.equal(x.posts.length,1);
 assert.deepEqual(x.posts[0],{repository:"Rr1ckk/Flowera-max",workflow:"flowwow-sync.yml",ref:"main"});
 assert.equal((await runCatalogFallback(opts)).reason,"already-reserved");
 assert.equal(x.posts.length,1);
});
test("watchdog never retries after lost dispatch response even if SHA changes",async()=>{
 let posts=0,sha="a".repeat(64);
 const x=watchdogFixture({readState:async()=>({...fallbackFixture(),mainCatalogSha:sha,publishedCatalogSha:sha}),
  dispatch:async()=>{posts++;throw new Error("lost response");}});
 const opts={...x.adapters,enabled:true};
 assert.equal((await runCatalogFallback(opts)).reason,"dispatch-unconfirmed");
 sha="b".repeat(64);
 assert.equal((await runCatalogFallback(opts)).reason,"already-reserved");
 assert.equal(posts,1);assert.deepEqual([...x.outcomes.values()],["unknown"]);
});
test("watchdog rechecks state after claim and never dispatches when active run appeared",async()=>{
 let reads=0;
 const x=watchdogFixture({readState:async()=>({...fallbackFixture(),runs:++reads===1?[]:[{status:"in_progress",createdAt:"2026-12-15T11:59:00Z"}]})});
 assert.equal((await runCatalogFallback({...x.adapters,enabled:true})).reason,"state-changed-after-claim");
 assert.equal(x.posts.length,0);assert.deepEqual([...x.outcomes.values()],["not-sent"]);
});
test("watchdog fails closed on uncertain reservation or outcome recording",async()=>{
 const x=watchdogFixture({reserveAttempt:async()=>{throw new Error("storage");}});
 assert.equal((await runCatalogFallback({...x.adapters,enabled:true})).reason,"claim-unverified");
 assert.equal(x.posts.length,0);
 const y=watchdogFixture({recordOutcome:async()=>{throw new Error("storage");}});
 assert.equal((await runCatalogFallback({...y.adapters,enabled:true})).reason,"outcome-unverified");
 assert.equal((await runCatalogFallback({...y.adapters,enabled:true})).reason,"already-reserved");
 assert.equal(y.posts.length,1);
});


import {createCatalogStateReader} from "./flowwow-fallback-state.mjs";
const stateFixture=()=>{
 const d=validDraftFixture();d.syncedAt="2026-12-15T04:00:00Z";
 const files={"data/flowera-catalog-draft.json":Buffer.from(JSON.stringify(d)),"yandex.yml":Buffer.from("fixture yandex"),"vk.yml":Buffer.from("fixture vk")};
 const head="a".repeat(40);
 return {files,head,adapters:{readMainHead:async()=>head,readMainArtifact:async(ref,path)=>{assert.equal(ref,head);return files[path];},
   readPublicArtifact:async path=>files[path],readWorkflow:async()=>({state:"active",path:".github/workflows/flowwow-sync.yml"}),
   readRunHistory:async()=>({complete:true,runs:[]}),now:()=>"2026-12-15T12:00:00Z"}};
};
test("watchdog state reader compares all three published files against pinned main",async()=>{
 const x=stateFixture();
 const state=await createCatalogStateReader(x.adapters)();
 assert.match(state.mainCatalogSha,/^[a-f0-9]{64}$/);
 assert.equal(state.mainCatalogSha,state.publishedCatalogSha);
 assert.equal(decideCatalogFallback(state).action,"dispatch");
 for(const file of ["yandex.yml","vk.yml"]){
  const readPublicArtifact=async path=>path===file?Buffer.from("older feed"):x.files[path];
  const next=await createCatalogStateReader({...x.adapters,readPublicArtifact})();
  assert.equal(decideCatalogFallback(next).reason,"publication-not-confirmed");
 }
});
test("watchdog state reader rejects changed main or unavailable public artifacts",async()=>{
 const x=stateFixture();let calls=0;
 const readMainHead=async()=>++calls===1?x.head:"b".repeat(40);
 const readState=createCatalogStateReader({...x.adapters,readMainHead});
 assert.equal((await runCatalogFallback({readState})).reason,"state-read-failed");
 const bad=createCatalogStateReader({...x.adapters,readPublicArtifact:async()=>Buffer.alloc(0)});
 assert.equal((await runCatalogFallback({readState:bad})).reason,"state-read-failed");
});
test("watchdog state reader refuses disabled workflow and incomplete run history",async()=>{
 const x=stateFixture();
 for(const patch of [{readWorkflow:async()=>({state:"disabled_manually",path:".github/workflows/flowwow-sync.yml"})},
  {readRunHistory:async()=>({complete:false,runs:[]})}]){
   const state=await createCatalogStateReader({...x.adapters,...patch})();
   assert.equal(decideCatalogFallback(state).action,"alert");
 }
});


import {createReadOnlyCatalogAdapters} from "./flowwow-fallback-http.mjs";
const httpFixture=(opts={})=>{
 const x=stateFixture(),calls=[];
 const run=(i)=>({id:i,workflow_id:123,head_branch:"main",head_repository:{full_name:"Rr1ckk/Flowera-max"},status:"completed",created_at:"2026-12-15T03:00:00Z"});
 const fetchImpl=async(url,request)=>{
  calls.push({url,request});const u=new URL(url);
  assert.equal(request.method,"GET");assert.equal(request.redirect,"error");
  assert.ok(request.signal instanceof AbortSignal);
  assert.equal(request.headers.Authorization,undefined);
  if(opts.override){const r=opts.override(u,calls);if(r)return r;}
  if(u.host==="rr1ckk.github.io")return new Response(x.files[u.pathname.split("/Flowera-max/")[1]]);
  if(u.pathname.endsWith("/git/ref/heads/main"))return Response.json({ref:"refs/heads/main",object:{type:"commit",sha:x.head}});
  if(u.pathname.includes("/contents/")){assert.equal(u.searchParams.get("ref"),x.head);return new Response(x.files[u.pathname.split("/contents/")[1]]);}
  if(u.pathname.endsWith("/runs")){
   const total=opts.total??101,p=Number(u.searchParams.get("page"));
   assert.equal(u.searchParams.get("branch"),"main");
   return Response.json({total_count:total,workflow_runs:Array.from({length:Math.min(100,Math.max(0,total-(p-1)*100))},(_,j)=>run((p-1)*100+j+1))});
  }
  return Response.json({state:"active",path:".github/workflows/flowwow-sync.yml"});
 };
 const adapters=createReadOnlyCatalogAdapters({fetchImpl});
 return {adapters,readState:createCatalogStateReader({...adapters,now:x.adapters.now}),calls};
};
test("read-only HTTP watchdog verifies pinned artifacts and paginated main history",async()=>{
 const x=httpFixture();
 const state=await x.readState();
 assert.equal(state.runs.length,101);assert.equal(state.mainCatalogSha,state.publishedCatalogSha);
 assert.equal((await runCatalogFallback({readState:async()=>state})).action,"dry-run");
 assert.equal(x.calls.filter(c=>c.url.includes("/runs?")).length,3);
 await assert.rejects(x.adapters.readPublicArtifact("../secret"),/Unexpected catalog path/);
 await assert.rejects(x.adapters.readMainArtifact("main","yandex.yml"),/Invalid pinned ref/);
});
test("HTTP watchdog refuses rate limits, redirects and partial or changing history",async()=>{
 for(const status of [301,403,429,503]){
  const x=httpFixture({override:u=>u.host==="rr1ckk.github.io"?new Response("",{status}):null});
  assert.equal((await runCatalogFallback({readState:x.readState})).reason,"state-read-failed");
 }
 const incomplete=httpFixture({override:u=>u.pathname.endsWith("/runs")?Response.json({total_count:101,workflow_runs:[]}):null});
 assert.equal((await runCatalogFallback({readState:incomplete.readState})).reason,"state-read-failed");
 const limited=httpFixture({total:1001});
 assert.equal((await runCatalogFallback({readState:limited.readState})).reason,"state-read-failed");
 let n=0;
 const changed=httpFixture({override:u=>u.pathname.endsWith("/runs")&&++n===3?Response.json({total_count:0,workflow_runs:[]}):null});
 assert.equal((await runCatalogFallback({readState:changed.readState})).reason,"state-read-failed");
});


import {createFallbackDispatch} from "./flowwow-fallback-dispatch.mjs";
const dispatchTarget={repository:"Rr1ckk/Flowera-max",workflow:"flowwow-sync.yml",ref:"main"};
const fakeInstallationToken="ghs_"+"x".repeat(36);
const dispatchAccepted=(patch={})=>Response.json({workflow_run_id:123,run_url:"https://api.github.com/repos/Rr1ckk/Flowera-max/actions/runs/123",html_url:"https://github.com/Rr1ckk/Flowera-max/actions/runs/123",...patch});
test("dispatch adapter sends one fixed main request with documented run ID response",async()=>{
 const calls=[];
 const dispatch=createFallbackDispatch({getToken:async()=>fakeInstallationToken,fetchImpl:async(url,request)=>{
   calls.push({url,request});return dispatchAccepted();
 }});
 assert.deepEqual(await dispatch(dispatchTarget),{accepted:true,runId:123});
 assert.equal(calls.length,1);
 const {url,request}=calls[0];
 assert.equal(url,"https://api.github.com/repos/Rr1ckk/Flowera-max/actions/workflows/flowwow-sync.yml/dispatches");
 assert.equal(request.method,"POST");assert.equal(request.redirect,"error");
 assert.equal(request.headers.Authorization,"Bearer "+fakeInstallationToken);
 assert.equal(request.headers["X-GitHub-Api-Version"],"2026-03-10");
 assert.deepEqual(JSON.parse(request.body),{ref:"main",inputs:{fallback:true}});
 assert.ok(request.signal instanceof AbortSignal);
});
test("dispatch adapter rejects other targets and personal tokens without network",async()=>{
 let credentials=0,posts=0;
 const dispatch=createFallbackDispatch({getToken:async()=>{credentials++;return fakeInstallationToken;},fetchImpl:async()=>{posts++;return dispatchAccepted();}});
 for(const target of [{...dispatchTarget,ref:"test"},{...dispatchTarget,workflow:"other.yml"},{...dispatchTarget,repository:"other/repo"}]){
   await assert.rejects(dispatch(target),/Unapproved/);
 }
 assert.equal(credentials,0);assert.equal(posts,0);
 const personal=createFallbackDispatch({getToken:async()=>"github_pat_fixture",fetchImpl:async()=>{posts++;}});
 await assert.rejects(personal(dispatchTarget),/installation token/);assert.equal(posts,0);
});
test("dispatch adapter never retries HTTP rejection, redirect or lost response",async()=>{
 for(const status of [200,204,301,401,403,404,429,500,503]){
  let posts=0;
  const dispatch=createFallbackDispatch({getToken:async()=>fakeInstallationToken,fetchImpl:async()=>{posts++;return new Response(status===204?null:"synthetic",{status});}});
  assert.deepEqual(await dispatch(dispatchTarget),{accepted:false});assert.equal(posts,1);
 }
 let posts=0;
 const dispatch=createFallbackDispatch({getToken:async()=>fakeInstallationToken,fetchImpl:async()=>{posts++;throw new Error("synthetic lost response");}});
 await assert.rejects(dispatch(dispatchTarget),/not confirmed/);assert.equal(posts,1);
});
test("dispatch adapter and reservation runner do not repeat rejected request",async()=>{
 let posts=0;
 const dispatch=createFallbackDispatch({getToken:async()=>fakeInstallationToken,fetchImpl:async()=>{posts++;return new Response("fixture",{status:503});}});
 const x=watchdogFixture({dispatch});
 const options={...x.adapters,enabled:true};
 assert.equal((await runCatalogFallback(options)).reason,"dispatch-unconfirmed");
 assert.equal((await runCatalogFallback(options)).reason,"already-reserved");
 assert.equal(posts,1);
});


import {createFallbackTokenProvider} from "./flowwow-fallback-app-auth.mjs";
import {generateKeyPairSync,verify as verifyFallbackJwt} from "node:crypto";
test("GitHub fallback accepts new opaque stateless installation token without fixed length",async()=>{
 const token="ghs_123_eyJhbGciOiJSUzI1NiJ9."+("a".repeat(300))+".signature";
 const dispatch=createFallbackDispatch({getToken:async()=>token,fetchImpl:async(_url,opts)=>{
  assert.equal(opts.headers.Authorization,"Bearer "+token);return dispatchAccepted();
 }});
 assert.deepEqual(await dispatch(dispatchTarget),{accepted:true,runId:123});
});
test("dispatch adapter rejects malformed success or run URL without retry",async()=>{
 for(const patch of [{workflow_run_id:0},{run_url:"https://example.invalid/runs/123"},{html_url:"https://github.com/other/repo/actions/runs/123"}]){
  let posts=0;
  const dispatch=createFallbackDispatch({getToken:async()=>fakeInstallationToken,fetchImpl:async()=>{posts++;return dispatchAccepted(patch);}});
  assert.deepEqual(await dispatch(dispatchTarget),{accepted:false});assert.equal(posts,1);
 }
});
test("app token provider signs JWT and verifies repository, permissions and expiry",async()=>{
 const {privateKey,publicKey}=generateKeyPairSync("rsa",{modulusLength:2048});
 const pem=privateKey.export({type:"pkcs8",format:"pem"});
 const now=Date.parse("2026-12-15T10:00:00Z");
 const good={token:fakeInstallationToken,expires_at:"2026-12-15T11:00:00Z",permissions:{actions:"write",metadata:"read"},repositories:[{full_name:"Rr1ckk/Flowera-max"}]};
 const provider=(patch={})=>createFallbackTokenProvider({appId:"123",installationId:"456",readPrivateKey:async()=>pem,now:()=>now,fetchImpl:async(url,request)=>{
  assert.equal(url,"https://api.github.com/app/installations/456/access_tokens");
  assert.equal(request.method,"POST");assert.equal(request.redirect,"error");
  assert.deepEqual(JSON.parse(request.body),{repositories:["Flowera-max"],permissions:{actions:"write"}});
  const [header,payload,signature]=request.headers.Authorization.slice(7).split(".");
  assert.equal(JSON.parse(Buffer.from(header,"base64url")).alg,"RS256");
  assert.equal(JSON.parse(Buffer.from(payload,"base64url")).iss,"123");
  assert.ok(verifyFallbackJwt("RSA-SHA256",Buffer.from(header+"."+payload),publicKey,Buffer.from(signature,"base64url")));
  return Response.json({...good,...patch},{status:201});
 }});
 assert.equal(await provider()(),fakeInstallationToken);
 for(const patch of [{repositories:[]},{repositories:[{full_name:"Other/Flowera-max"}]},
  {permissions:{actions:"write",contents:"write"}},{expires_at:"2026-12-15T10:00:01Z"},{token:"github_pat_bad"}]){
  await assert.rejects(provider(patch)(),/authorization not confirmed/);
 }
});


test("read-only probe sends ephemeral read token only to GitHub API and reports bounded HTTP status",async()=>{
 const token="ghs_fixture_read_only",calls=[];
 const adapters=createReadOnlyCatalogAdapters({readToken:token,fetchImpl:async(url,request)=>{
  calls.push({url,request});
  return new Response("synthetic",{status:429});
 }});
 await assert.rejects(adapters.readMainHead(),error=>error.stage==="github-ref"&&error.code==="http-429");
 await assert.rejects(adapters.readPublicArtifact("vk.yml"),error=>error.stage==="pages-artifact"&&error.code==="http-429");
 assert.equal(calls[0].request.headers.Authorization,"Bearer "+token);
 assert.equal(calls[1].request.headers.Authorization,undefined);
 assert.ok(calls.every(c=>c.request.method==="GET"&&c.request.redirect==="error"));
});


import {createFallbackRuntime} from "./flowwow-fallback-runtime.mjs";
test("assembled observation runtime never opens journal or reads signing key even when stale",async()=>{
 let forbidden=0;
 const runtime=createFallbackRuntime({readState:async()=>fallbackFixture(),openJournal:async()=>{forbidden++;},readPrivateKey:async()=>{forbidden++;},fetchImpl:async()=>{forbidden++;}});
 assert.equal((await runtime()).action,"dry-run");assert.equal(forbidden,0);
 assert.throws(()=>createFallbackRuntime({mode:"enabled"}),/Unapproved/);
});
test("assembled active runtime remains lazy when fresh and fails closed on journal failure",async()=>{
 let opened=0,keys=0;
 const common={mode:"active",appId:"123",installationId:"456",readPrivateKey:async()=>{keys++;throw Error("fixture");},
 openJournal:async()=>{opened++;throw Error("fixture");}};
 const fresh=()=>({...fallbackFixture(),syncedAt:"2026-12-15T11:00:00Z",publishedSyncedAt:"2026-12-15T11:00:00Z"});
 assert.equal((await createFallbackRuntime({...common,readState:async()=>fresh()})()).reason,"catalog-fresh");
 assert.equal(opened,0);assert.equal(keys,0);
 assert.equal((await createFallbackRuntime({...common,readState:async()=>fallbackFixture()})()).reason,"claim-unverified");
 assert.equal(opened,1);assert.equal(keys,0);
});
test("assembled active runtime connects journal and verified token to single dispatch using fixtures",async()=>{
 const {privateKey}=generateKeyPairSync("rsa",{modulusLength:2048});
 const pem=privateKey.export({type:"pkcs8",format:"pem"});
 const now=Date.parse("2026-12-15T12:00:00Z");
 const claims=new Map();let opened=0,closed=0,tokens=0,posts=0;
 const run=async(sql,{key,outcome})=>{
  if(sql.includes("INSERT INTO")){
   if(claims.has(key))return [];
   claims.set(key,"reserved");return [{generation:key}];
  }
  if(claims.get(key)!=="reserved"&&claims.get(key)!==outcome)return [];
  claims.set(key,outcome);return [{generation:key}];
 };
 const runtime=createFallbackRuntime({mode:"active",readState:async()=>fallbackFixture(),now:()=>now,
 appId:"123",installationId:"456",readPrivateKey:async()=>pem,openJournal:async()=>{opened++;return {run,close:async()=>{closed++;}};},
 fetchImpl:async(url,request)=>{
  assert.equal(request.method,"POST");
  if(url.endsWith("/access_tokens")){tokens++;return Response.json({token:fakeInstallationToken,expires_at:"2026-12-15T13:00:00Z",permissions:{actions:"write",metadata:"read"},repositories:[{full_name:"Rr1ckk/Flowera-max"}]},{status:201});}
  posts++;assert.deepEqual(JSON.parse(request.body),{ref:"main",inputs:{fallback:true}});return dispatchAccepted();
 }});
 assert.equal((await runtime()).action,"submitted");
 assert.equal((await runtime()).reason,"already-reserved");
 assert.equal(opened,2);assert.equal(closed,2);assert.equal(tokens,1);assert.equal(posts,1);
 assert.deepEqual([...claims.values()],["accepted"]);
});

test("Yandex search category preserves approved names, prices, photos and hides excluded products",()=>sandbox(async dir=>{
 const products=fixture().products;
 products.push({...products[0],productId:78106704,name:"Живая ёлочка",floweraCategory:"Композиции",floweraPrice:2200},
               {...products[0],productId:78126530,floweraCategory:"Композиции"},
               {...products[0],productId:78130362,floweraCategory:"Монобукеты"},
               {...products[0],productId:999,floweraCategory:"Композиции"});
 const raw=JSON.stringify({products,hiddenProductIds:["78126530"]});
 await writeFile(join(dir,"data","flowera-catalog-draft.json"),raw);
 cli(dir,"generate-yandex-yml.mjs");
 const xml=await readFile(join(dir,"yandex.yml"),"utf8");
 const offer=id=>xml.match(new RegExp('<offer id="'+id+'">([\\s\\S]*?)</offer>'))?.[1];
 assert.match(xml,/<category id="7">Новогодние композиции<\/category>/);
 assert.match(offer(78106704),/<name>Живая ёлочка<\/name>/);
 assert.match(offer(78106704),/<price>2200<\/price>/);
 assert.match(offer(78106704),/<categoryId>7<\/categoryId>/);
 assert.match(offer(78106704),/<description>Тест &lt;описание&gt;<\/description>/);
 assert.match(offer(78106704),/<picture>https:\/\/example.invalid\/a.jpg<\/picture>/);
 assert.equal(offer(78126530),undefined);
 assert.match(offer(78130362),/<categoryId>2<\/categoryId>/);
 assert.match(offer(999),/<categoryId>4<\/categoryId>/);
 assert.equal(await readCatalog(dir),raw);
 cli(dir,"generate-vk-yml.mjs");
 assert.doesNotMatch(await readFile(join(dir,"vk.yml"),"utf8"),/Новогодние композиции/);
}));

// Shared draft core and YDB transaction contract (simulated runner, no live DB).
import {normalizeCatalogDraft,maxDraftBytes} from './catalog-draft-core.mjs';
import {createYdbCatalogDrafts,catalogDraftSchema} from './ydb-catalog-drafts.mjs';
const ownerHash='a'.repeat(64),founderHash='b'.repeat(64),otherHash='c'.repeat(64);
const sharedDraft=()=>({baseCatalogSha:'d'.repeat(64),changes:[{id:'101',before:{price:2000,hidden:false,descriptionOverride:null},after:{price:2300,hidden:true,descriptionOverride:'Состав: розы & тюльпаны'}}]});
test('shared draft is a fresh validated patch, not a mutation or publication',()=>{
 const input=sharedDraft(),snapshot=structuredClone(input),draft=normalizeCatalogDraft(input);assert.deepEqual(draft,input);assert.deepEqual(input,snapshot);draft.changes[0].after.price=999;assert.deepEqual(input,snapshot);
 const reset={...input,changes:[{id:'101',before:{descriptionOverride:'Розы'},after:{descriptionOverride:null}}]};assert.deepEqual(normalizeCatalogDraft(reset),reset);assert.deepEqual(normalizeCatalogDraft({...input,changes:[]}).changes,[]);
});
test('shared draft rejects unrecognized, stale-shaped or malformed patch data',()=>{
 const input=sharedDraft(),change=input.changes[0];
 const invalid=[null,[],{...input,actorId:'owner'},{...input,baseCatalogSha:'bad'},{...input,changes:[change,change]},{...input,changes:Array.from({length:101},(_,i)=>({...change,id:String(i+1)}))},...[
 {...change,id:'01'},{...change,id:101},{...change,id:'1 OR 1=1'},{...change,price:1},
 {...change,before:{price:0},after:{price:1}},{...change,before:{price:1},after:{price:1}},
 {...change,before:{price:1},after:{price:'2'}},{...change,before:{price:1},after:{hidden:true}},
 {...change,before:{category:'Монобукеты'},after:{category:'Other'}},{...change,before:{hidden:true},after:{hidden:1}},
 {...change,before:{descriptionOverride:null},after:{descriptionOverride:' '}},{...change,before:{descriptionOverride:null},after:{descriptionOverride:'\u0000'}},{...change,before:{descriptionOverride:null},after:{descriptionOverride:'а'.repeat(3001)}},
 {...change,before:{},after:{}},{...change,before:{images:[]},after:{images:['evil']}}].map(c=>({...input,changes:[c]}))];
 for(const v of invalid)assert.throws(()=>normalizeCatalogDraft(v),{code:'BAD_REQUEST'});
});
test('shared draft payload cap counts UTF-8 bytes',()=>{
 const input={...sharedDraft(),changes:Array.from({length:12},(_,i)=>({id:String(i+1),before:{descriptionOverride:null},after:{descriptionOverride:'я'.repeat(3000)}}))};
 assert.ok(Buffer.byteLength(JSON.stringify(input))>maxDraftBytes);assert.throws(()=>normalizeCatalogDraft(input),{code:'BAD_REQUEST'});
});
function simulatedDraftDb(){
 let row=null,tail=Promise.resolve();const accounts=new Map([[ownerHash,'owner'],[founderHash,'founder']]);const calls=[];
 const run=(sql,p)=>{
  const operation=tail.then(()=>{
   calls.push({sql,p});const actor=accounts.get(p.$session),auth=[{n:actor?1n:0n}];
   assert.equal(p.$key,'catalog');assert.match(sql,/a\.role='owner'u AND \(a\.employee_id='owner'u OR a\.employee_id='founder'u\)/);assert.match(sql,/s\.expires_at>CurrentUtcTimestamp\(\)/);assert.match(sql,/a\.password_version=s\.password_version/);assert.match(sql,/a\.active=true/);assert.match(sql,/s\.auth_method='password'u/);assert.match(sql,/s\.session_hash=\$session/);assert.match(sql,/s\.employee_id=a\.employee_id/);assert.doesNotMatch(sql,/manager|florist/);
   if(!sql.includes('UPSERT')){assert.match(sql,/INNER JOIN \$actor AS a ON d\.draft_key=a\.draft_key/);return [auth,actor&&row?[structuredClone(row)]:[]]}
   assert.match(sql,/LEFT JOIN flowera_catalog_drafts AS d ON a\.draft_key=d\.draft_key/);assert.match(sql,/COALESCE\(d\.version,0ul\)=Unwrap\(CAST\(\$expected AS Uint64\)\)/);assert.match(sql,/d\.draft_key IS NULL OR COALESCE\(d\.version,0ul\)>0ul/);assert.match(sql,/FROM \$decision WHERE allowed=true;/);assert.doesNotMatch(sql,/UNION ALL|CROSS JOIN/);assert.ok(!sql.includes(p.$payload));assert.ok(!sql.includes(p.$session));
   if(!actor)return [[]];if(Number(p.$expected)!==Number(row?.version??0)||row&&Number(row.version)<=0)return [[{actor_id:actor,allowed:false}]];
   row={draft_key:p.$key,payload_json:p.$payload,version:BigInt(p.$expected)+1n,updated_by:actor};return [[{actor_id:actor,allowed:true}]];
  });tail=operation.catch(()=>{});return operation;
 };return {store:createYdbCatalogDrafts({run}),accounts,calls};
}
test('two owners share one draft; concurrent stale saves cannot silently replace it',async()=>{
 const {store}=simulatedDraftDb();assert.deepEqual(await store.get(ownerHash),{draft:null,version:0,updatedBy:null});
 const input=sharedDraft(),other=structuredClone(input);other.changes[0].after.price=2400;
 const results=await Promise.allSettled([store.save(ownerHash,input,{expectedVersion:0}),store.save(founderHash,other,{expectedVersion:0})]);
 assert.equal(results[0].status,'fulfilled');assert.equal(results[1].status,'rejected');assert.equal(results[1].reason.code,'CONFLICT');
 assert.deepEqual(await store.get(founderHash),{draft:normalizeCatalogDraft(input),version:1,updatedBy:'owner'});
 assert.equal((await store.save(founderHash,other,{expectedVersion:1})).version,2);assert.equal((await store.get(ownerHash)).updatedBy,'founder');
 const cleared={...other,changes:[]};assert.equal((await store.save(ownerHash,cleared,{expectedVersion:2})).version,3);assert.deepEqual(await store.get(founderHash),{draft:cleared,version:3,updatedBy:'owner'});await assert.rejects(store.save(founderHash,other,{expectedVersion:0}),{code:'CONFLICT'});
});
test('shared draft refuses unauthorized, revoked and malformed sessions plus invalid versions',async()=>{
 const {store,accounts,calls}=simulatedDraftDb(),input=sharedDraft();await assert.rejects(store.get('bad'),{code:'FORBIDDEN'});assert.equal(calls.length,0);
 await assert.rejects(store.get(otherHash),{code:'FORBIDDEN'});await assert.rejects(store.save(otherHash,input,{expectedVersion:0}),{code:'FORBIDDEN'});
 await store.save(ownerHash,input,{expectedVersion:0});accounts.delete(founderHash);await assert.rejects(store.get(founderHash),{code:'FORBIDDEN'});await assert.rejects(store.save(founderHash,input,{expectedVersion:1}),{code:'FORBIDDEN'});
 const before=calls.length;for(const v of [-1,1.5,'1',undefined,Number.MAX_SAFE_INTEGER])await assert.rejects(store.save(ownerHash,input,{expectedVersion:v}),{code:'BAD_REQUEST'});assert.equal(calls.length,before);
});
test('shared draft does not mistake database failure or malformed rows for an empty draft',async()=>{
 const input=sharedDraft(),getStore=sets=>createYdbCatalogDrafts({run:async()=>sets});
 for(const sets of [null,[],[[{n:null}],[]],[[{n:1}],null],[[{n:1}],[{draft_key:'catalog',version:0,updated_by:'owner',payload_json:JSON.stringify(input)}]],[[{n:1}],[{draft_key:'catalog',version:1,updated_by:'florist',payload_json:JSON.stringify(input)}]],[[{n:1}],[{draft_key:'catalog',version:1,updated_by:'owner',payload_json:'{}'}]]])await assert.rejects(getStore(sets).get(ownerHash),{code:'UNAVAILABLE'});
 const unavailable=createYdbCatalogDrafts({run:async()=>{throw Error('private database error')}});await assert.rejects(unavailable.get(ownerHash),{code:'UNAVAILABLE'});await assert.rejects(unavailable.save(ownerHash,input,{expectedVersion:0}),{code:'UNAVAILABLE'});
 for(const result of [null,[],[[{actor_id:'florist',allowed:true}]],[[{actor_id:'owner',allowed:null}]],[[{actor_id:'owner',allowed:true},{actor_id:'founder',allowed:true}]]])await assert.rejects(getStore(result).save(ownerHash,input,{expectedVersion:0}),{code:'UNAVAILABLE'});
});
test('shared draft schema is additive and construction performs no database activity',()=>{
 assert.equal(catalogDraftSchema.length,1);assert.match(catalogDraftSchema[0],/^CREATE TABLE IF NOT EXISTS flowera_catalog_drafts /);assert.doesNotMatch(catalogDraftSchema[0],/DROP|DELETE|ALTER/);let called=false;createYdbCatalogDrafts({run:()=>{called=true}});assert.equal(called,false);
});

// Protected draft HTTP contract: no network or publication, synthetic data.
import {catalogDraftApi,catalogDraftPath,catalogSnapshot,fetchCatalogSnapshot} from "./catalog-draft-api.mjs";
const apiOrigin="https://cabinet.example.invalid";
const apiCatalog=()=>({products:[
 {productId:101,name:"Тестовый букет",description:"Текст источника",floweraPrice:2000,floweraCategory:"Монобукеты",isActive:true,isArchived:false,reviewStatus:"price_approved"},
 {productId:102,name:"Согласованный",description:"Исходник",descriptionOverride:"Ручной текст",floweraPrice:2200,floweraCategory:"Композиции",isActive:true,isArchived:false,reviewStatus:"price_approved"},
 {productId:103,name:"Новый",isActive:true,reviewStatus:"needs_review"},
 {productId:104,name:"Неактивный",isActive:false,reviewStatus:"price_approved"}
],hiddenProductIds:["102"]});
const apiSource=()=>Buffer.from(JSON.stringify(apiCatalog()));
const apiSnapshot=()=>catalogSnapshot(apiSource());
const apiPatch=()=>({baseCatalogSha:apiSnapshot().baseCatalogSha,changes:[{id:"101",before:{price:2000,descriptionOverride:null},after:{price:2300,descriptionOverride:"Состав: розы"}}]});
const apiEvent=(method="GET",extra={})=>({version:"2.0",rawPath:catalogDraftPath,requestContext:{http:{method}},headers:method==="POST"?{origin:apiOrigin,"content-type":"application/json"}:{},...extra});
const apiBody=(draft=apiPatch(),expectedVersion=0)=>JSON.stringify({draft,expectedVersion});
function apiFixture(){
 const calls=[],state={draft:null,version:0,updatedBy:null};
 const owner=ownerHash,founder=founderHash;
 const authorize=session=>{if(session!==owner&&session!==founder)throw Object.assign(Error("FORBIDDEN"),{code:"FORBIDDEN"})};
 const store={async get(session){calls.push("get");authorize(session);return structuredClone(state)},async save(session,draft,{expectedVersion}){calls.push("save");authorize(session);if(state.version!==expectedVersion)throw Object.assign(Error("CONFLICT"),{code:"CONFLICT"});Object.assign(state,{version:state.version+1,draft,updatedBy:session===owner?"owner":"founder"});return structuredClone(state)}};
 const loadSnapshot=async()=>{calls.push("snapshot");return apiSnapshot()};
 const request=(event,session=owner,extra={})=>catalogDraftApi({event,origin:apiOrigin,session,store,loadSnapshot,...extra});
 return {calls,state,request,store,owner,founder};
}
test("draft API projects only editable approved products and pins exact catalog bytes",async()=>{
 const bytes=apiSource(),snapshot=catalogSnapshot(bytes);
 assert.deepEqual(snapshot.products.map(p=>p.id),["101","102"]);
 assert.equal(snapshot.products[0].description,"Текст источника");
 assert.equal(snapshot.products[0].descriptionOverride,null);
 assert.equal(snapshot.products[1].descriptionOverride,"Ручной текст");
 assert.equal(snapshot.products[1].hidden,true);
 assert.notEqual(catalogSnapshot(Buffer.concat([bytes,Buffer.from("\n")])).baseCatalogSha,snapshot.baseCatalogSha);
 assert.equal((await fetchCatalogSnapshot({fetcher:async()=>new Response(bytes)})).baseCatalogSha,snapshot.baseCatalogSha);
 await assert.rejects(fetchCatalogSnapshot({fetcher:async()=>new Response("unavailable",{status:503})}),{code:"UNAVAILABLE"});
 await assert.rejects(fetchCatalogSnapshot({fetcher:async()=>new Response(" ".repeat(2*1024*1024+1))}),{code:"UNAVAILABLE"});
 const dup=apiCatalog();dup.products.push(dup.products[0]);assert.throws(()=>catalogSnapshot(Buffer.from(JSON.stringify(dup))),{code:"UNAVAILABLE"});
});
test("draft API denies invalid sessions, cross-origin writes, query parameters and other methods",async()=>{
 const {calls,request}=apiFixture();
 assert.equal(await request(apiEvent("GET",{rawPath:"/cabinet/api/other"})),null);
 for(const event of [apiEvent("PUT"),apiEvent("POST",{headers:{"content-type":"application/json"},body:apiBody()}),apiEvent("POST",{headers:{origin:"https://other.invalid","content-type":"application/json"},body:apiBody()}),apiEvent("POST",{headers:{origin:apiOrigin,"content-type":"text/plain"},body:apiBody()}),apiEvent("GET",{headers:{"sec-fetch-site":"cross-site"}}),apiEvent("GET",{rawQueryString:"session=abc"})]){
  const resp=await request(event);assert.ok([400,403,405].includes(resp.statusCode));assert.match(resp.headers["Cache-Control"],/no-store/);
 }
 assert.equal((await request(apiEvent(),"invalid")).statusCode,401);assert.equal(calls.length,0);
 assert.equal((await request(apiEvent(),otherHash)).statusCode,403);assert.deepEqual(calls,["get"]);
 assert.equal((await request(apiEvent("POST",{body:apiBody()}),otherHash)).statusCode,403);assert.deepEqual(calls,["get","get"]);
});
test("owner can save draft and founder can retrieve it but published bytes are unchanged",async()=>{
 const {request,founder,state}=apiFixture(),original=apiSource();
 const get=await request(apiEvent());assert.equal(get.statusCode,200);assert.equal(JSON.parse(get.body).version,0);
 const save=await request(apiEvent("POST",{body:apiBody()}));assert.equal(save.statusCode,200);assert.equal(JSON.parse(save.body).version,1);assert.equal(state.updatedBy,"owner");
 const other=await request(apiEvent(),founder);assert.equal(other.statusCode,200);assert.deepEqual(JSON.parse(other.body).draft,normalizeCatalogDraft(apiPatch()));assert.equal(JSON.parse(other.body).stale,false);
 const stale=await request(apiEvent("POST",{body:apiBody()}),founder);assert.equal(stale.statusCode,409);assert.equal(JSON.parse(stale.body).error,"CONFLICT");
 const next=apiBody({...apiPatch(),changes:[]},1);
 const result=await request(apiEvent("POST",{body:Buffer.from(next).toString("base64"),isBase64Encoded:true}),founder);
 assert.equal(result.statusCode,200);assert.equal(state.updatedBy,"founder");assert.equal(state.version,2);assert.deepEqual(state.draft.changes,[]);assert.deepEqual(apiSource(),original);
});
test("draft API rejects outdated base SHA, changed before values and unapproved items without writes",async()=>{
 const {request,calls,state}=apiFixture();
 for(const draft of [{...apiPatch(),baseCatalogSha:"a".repeat(64)},{...apiPatch(),changes:[{id:"101",before:{price:1999},after:{price:2400}}]},{...apiPatch(),changes:[{id:"103",before:{price:2000},after:{price:2400}}]}]){
  const reply=await request(apiEvent("POST",{body:apiBody(draft)}));assert.equal(reply.statusCode,409);assert.equal(JSON.parse(reply.body).error,"STALE_CATALOG");
 }
 assert.ok(!calls.includes("save"));assert.equal(state.version,0);
 const save=await request(apiEvent("POST",{body:apiBody()}));assert.equal(save.statusCode,200);
 const newSnapshot={...apiSnapshot(),baseCatalogSha:"b".repeat(64)};
 const read=await request(apiEvent(),ownerHash,{loadSnapshot:async()=>newSnapshot});
 assert.equal(JSON.parse(read.body).stale,true);
});
test("draft API limits request bytes and rejects forged actor, invalid JSON, and unavailable catalog",async()=>{
 const {request,calls,state}=apiFixture();
 for(const body of ["{",JSON.stringify({expectedVersion:0,draft:apiPatch(),actor:"founder"})," ".repeat(70000),apiBody(apiPatch(),-1)]){
  assert.equal((await request(apiEvent("POST",{body}))).statusCode,400);
 }
 assert.equal((await request(apiEvent("POST",{body:"!!!!",isBase64Encoded:true}))).statusCode,400);
 assert.equal(calls.length,0);
 const unavailable=async()=>{throw Error("private diagnostic detail")};
 const response=await request(apiEvent("POST",{body:apiBody()}),ownerHash,{loadSnapshot:unavailable});
 assert.equal(response.statusCode,503);assert.equal(JSON.parse(response.body).error,"UNAVAILABLE");assert.doesNotMatch(response.body,/private diagnostic/);
 assert.equal(state.version,0);
});
test("draft API respects an in-flight CAS or authorization failure from actual store",async()=>{
 const {request,store}=apiFixture();
 for(const code of ["CONFLICT","FORBIDDEN"]){
  const response=await request(apiEvent("POST",{body:apiBody()}),ownerHash,{store:{...store,save:async()=>{throw Object.assign(Error(code),{code})}}});
  assert.equal(response.statusCode,code==="CONFLICT"?409:403);
 }
});
test("draft endpoint gate defaults closed and candidate package includes its dependencies",async()=>{
 const entry=await readFile(join(root,"orders-catalog-draft-entry.mjs"),"utf8"),builder=await readFile(join(root,"build-orders-draft-candidate.py"),"utf8");
 const legacyEntry=await readFile(join(root,"orders-entry.mjs"),"utf8"),legacyBuilder=await readFile(join(root,"build-orders-cloud-candidate.py"),"utf8");
 assert.doesNotMatch(legacyEntry,/catalogDraftPath|FLOWERA_CATALOG_DRAFTS_ENABLED/);assert.doesNotMatch(legacyBuilder,/catalog-draft-api.mjs|orders-catalog-draft-entry/);
 assert.match(entry,/if\(!isDraft&&!isHome\)return legacyRouteOrders\(args\)/);
 assert.match(entry,/FLOWERA_CATALOG_DRAFTS_ENABLED !== "1"/);
 assert.match(entry,/const session = hashToken\(tokenOf\(event\)\)/);
 assert.match(entry,/createYdbCatalogDrafts\(\{run:createOrderQuery\(driver,sdk,\{allResults:true\}\)\}\)/);
 for(const name of ["catalog-draft-api.mjs","catalog-draft-core.mjs","catalog-edit-core.mjs","ydb-catalog-drafts.mjs"])assert.ok(builder.includes('"'+name+'"'));
});
test("experimental package preserves reviewed HUB and marketing, and rejects incorrect baselines",()=>sandbox(async dir=>{
 const result=spawnSync("python3",["-c",String.raw`
import hashlib,pathlib,shutil,subprocess,sys,zipfile
source=pathlib.Path(sys.argv[1])
root=pathlib.Path(sys.argv[2])
scripts=root/"scripts"
scripts.mkdir()
draft="build-orders-draft-candidate.py"
shutil.copyfile(source/draft,scripts/draft)
added={"orders-catalog-draft-entry.mjs","catalog-draft-api.mjs","catalog-draft-core.mjs","catalog-edit-core.mjs","ydb-catalog-drafts.mjs","catalog-draft-page.mjs"}
for name in added:
    shutil.copyfile(source/name,scripts/name)
baseline=root/"hub.zip"
old={"index.js":b"const {routeOrders}=await import('./orders-entry.mjs'); // hub-lockup",
     "orders-entry.mjs":b"catalogMarketingResponse",
     "cloud-cabinet-ui.mjs":b"hub-word view=marketing",
     "catalog-marketing-reader.mjs":b"reader",
     "catalog-marketing-page.mjs":b"page",
     "unrelated.txt":b"keep"}
def write(path,files):
    with zipfile.ZipFile(path,"w") as archive:
        for n,v in files.items(): archive.writestr(n,v)
def run(path,output,digest=None):
    if digest is None:digest=hashlib.sha256(path.read_bytes()).hexdigest()
    return subprocess.run([sys.executable,str(scripts/draft),str(path),str(output),"--baseline-sha256",digest],capture_output=True)
write(baseline,old)
new=root/"new.zip"
result=run(baseline,new)
assert result.returncode==0,result.stderr
with zipfile.ZipFile(new) as archive:
    assert len(archive.namelist())==len(set(archive.namelist()))
    newfiles={name:archive.read(name) for name in archive.namelist()}
assert set(newfiles)-set(old)==added
assert not set(old)-set(newfiles)
assert {name for name in old if old[name]!=newfiles[name]}=={"index.js"}
assert newfiles["index.js"]==old["index.js"].replace(b"./orders-entry.mjs",b"./orders-catalog-draft-entry.mjs")
assert all(newfiles[name]==(source/name).read_bytes() for name in added)
bad=root/"bad.zip"
assert run(baseline,bad,"0"*64).returncode!=0 and not bad.exists()
for broken in ({k:v for k,v in old.items() if k!="catalog-marketing-page.mjs"},
               {**old,"cloud-cabinet-ui.mjs":b"old view=marketing"},
               {**old,"catalog-draft-page.mjs":b"already installed"},
               {**old,"index.js":b"legacy"}):
    altered=root/"altered.zip";write(altered,broken)
    assert run(altered,bad).returncode!=0 and not bad.exists()
`,root,dir],{encoding:"utf8",timeout:10000});
 assert.equal(result.error,undefined);
 assert.equal(result.status,0,result.stderr);
}));
import {catalogEditorResponse,catalogPagePath,routeDraftCabinet,materializeProduct,editedDraft,safeRebase} from "./catalog-draft-page.mjs";
import {homeResponse} from "./cloud-cabinet-ui.mjs";
import {createHash as uiHash} from "node:crypto";
test("draft page is private, mobile, hashed CSP only and has no publishing action",()=>{
 const response=catalogEditorResponse();assert.equal(response.statusCode,200);assert.match(response.headers["Cache-Control"],/private, no-store/);
 const csp=response.headers["Content-Security-Policy"];assert.match(csp,/connect-src 'self'/);assert.match(csp,/form-action 'none'/);assert.doesNotMatch(csp,/unsafe-inline|unsafe-eval/);
 for(const match of response.body.matchAll(/<(style|script)>([\s\S]*?)<\/\1>/g))assert.ok(csp.includes("'sha256-"+uiHash("sha256").update(match[2]).digest("base64")+"'"));
 assert.match(response.body,/name="viewport"/);assert.match(response.body,/Сохранить в общий черновик/);assert.doesNotMatch(response.body,/action="[^"]*publish|<script src=/);
});
test("private page and home tile require a current owner session; unrelated and disabled DB paths unchanged",async()=>{
 const {store}=apiFixture();const owner=homeResponse({id:"owner",role:"owner",name:"Макс"});
 const event=(path,method="GET")=>({version:"2.0",rawPath:path,requestContext:{http:{method}}});
 const invoke=(path,session=ownerHash,extra={})=>routeDraftCabinet({event:event(path),origin:apiOrigin,session,createStore:()=>store,legacy:async()=>owner,loadSnapshot:async()=>apiSnapshot(),...extra});
 assert.equal((await invoke(catalogPagePath,null)).statusCode,401);assert.equal((await invoke(catalogPagePath,"e".repeat(64))).statusCode,403);
 assert.equal((await invoke(catalogPagePath,founderHash)).statusCode,200);
 assert.equal((await invoke(catalogPagePath,ownerHash,{event:event(catalogPagePath,"POST")})).statusCode,405);
 assert.equal((await invoke(catalogPagePath,ownerHash,{event:{...event(catalogPagePath),rawQueryString:"x=1"}})).statusCode,400);
 const privateHome=await invoke("/cabinet");
 assert.match(privateHome.body,/href="\/cabinet\/catalog"/);
 assert.equal((privateHome.body.match(/href="\/cabinet\/catalog"/g)||[]).length,1);
 assert.doesNotMatch(privateHome.body,/href="https:\/\/rr1ckk\.github\.io\/Flowera-max\/manager\.html"/);
 assert.equal(await invoke("/cabinet","e".repeat(64)),owner);
 assert.equal(await invoke("/cabinet",ownerHash,{createStore:()=>{throw Error("unavailable")}}),owner);
 assert.equal(await invoke("/cabinet/orders",ownerHash,{createStore:()=>{throw Error("must not access DB")}}),owner);
 assert.equal((await invoke(catalogDraftPath)).statusCode,200);
});
test("draft API rejects unauthenticated or malformed requests before constructing YDB access and sanitizes initialization errors",async()=>{
 let constructions=0,snapshots=0;
 const ask=(event,session)=>routeDraftCabinet({event,origin:apiOrigin,session,
  createStore:()=>{constructions++;throw Error("private SDK detail")},
  loadSnapshot:async()=>{snapshots++;return apiSnapshot()},legacy:async()=>{throw Error("unexpected legacy route")}});
 for(const [event,session,status] of [
  [apiEvent(),null,401],[apiEvent("PUT"),ownerHash,405],
  [apiEvent("POST",{headers:{origin:"https://other.invalid","content-type":"application/json"},body:apiBody()}),ownerHash,403],
  [apiEvent("POST",{body:"{"}),ownerHash,400]
 ]){
  assert.equal((await ask(event,session)).statusCode,status);
 }
 assert.equal(constructions,0);assert.equal(snapshots,0);
 for(const event of [apiEvent(),apiEvent("POST",{body:apiBody()})]){
  const result=await ask(event,ownerHash);
  assert.equal(result.statusCode,503);assert.equal(JSON.parse(result.body).error,"UNAVAILABLE");
  assert.doesNotMatch(result.body,/private SDK detail/);assert.match(result.headers["Cache-Control"],/no-store/);
 }
 assert.equal(constructions,2);assert.equal(snapshots,0);
});
test("one product save retains other shared patches, original descriptions and all unchanged fields",()=>{
 const snap={...apiSnapshot(),draft:{baseCatalogSha:apiSnapshot().baseCatalogSha,changes:[{id:"102",before:{price:2200},after:{price:2300}}]}};
 const p=snap.products[0],v=materializeProduct(p,snap.draft);
 assert.equal(v.descriptionOverride,null);assert.equal(v.description,"Текст источника");
 const patch=editedDraft(snap,p,{...v,price:2500});
 assert.deepEqual(patch.changes,[snap.draft.changes[0],{id:"101",before:{price:2000},after:{price:2500}}]);
 const next={...snap,draft:patch};assert.deepEqual(editedDraft(next,p,p).changes,snap.draft.changes);
});
test("rebase is possible only when every before value still matches current products",()=>{
 const current=apiSnapshot(),stale={...current,stale:true,draft:{...apiPatch(),baseCatalogSha:"f".repeat(64)}};
 assert.deepEqual(safeRebase(stale),apiPatch());
 assert.equal(safeRebase({...stale,products:current.products.map(p=>p.id==="101"?{...p,price:2200}:p)}),null);
 assert.equal(safeRebase({...stale,products:current.products.slice(1)}),null);
});
import {runInNewContext} from "node:vm";
test("rendered client runs its search, selection, shared save and conflict handling against the actual API",async()=>{
 // Minimal deterministic DOM contract for the shipped inline browser script.
 // Real mobile rendering is a separate smoke-test requirement before release.
 class Element{
  constructor(){this.value="";this.checked=false;this.hidden=false;this.disabled=false;this.dataset={};this.children=[];this.handlers={};this.textContent=""}
  append(...nodes){this.children.push(...nodes)}
  replaceChildren(...nodes){this.children=nodes}
  addEventListener(name,fn){this.handlers[name]=fn}
  fire(name){return this.handlers[name]?.({preventDefault(){}})}
  focus(){} scrollIntoView(){}
 }
 const elements=new Map(),get=id=>{if(!elements.has(id))elements.set(id,new Element());return elements.get(id)};
 const el=id=>get("fc-"+id),script=catalogEditorResponse().body.match(/<script>([\s\S]*?)<\/script>/)[1];
 const {request,state}=apiFixture(),requests=[];
 const fakeFetch=async(url,options)=>{
  assert.equal(url,catalogDraftPath);assert.equal(options.credentials,"same-origin");
  requests.push(options.method);
  const r=await request(apiEvent(options.method,options.body?{body:options.body}:{}),founderHash);
  return {ok:r.statusCode===200,status:r.statusCode,json:async()=>JSON.parse(r.body)};
 };
 const flush=()=>new Promise(resolve=>setImmediate(resolve));
 runInNewContext(script,{document:{getElementById:get,createElement:()=>new Element(),createDocumentFragment:()=>new Element()},
  fetch:fakeFetch,window:{addEventListener(){},confirm:()=>true},Intl,TextEncoder});
 await flush();assert.match(el("info").textContent,/2 товаров/);
 assert.equal(el("list").children[0].children.length,2);
 el("search").value="согласованный";el("search").fire("input");assert.equal(el("list").children[0].children.length,1);
 el("search").value="";el("search").fire("input");
 el("list").children[0].children[0].fire("click");assert.equal(el("name").textContent,"Тестовый букет");
 assert.equal(el("description").value,"Текст источника");assert.equal(el("override").checked,false);
 el("price").value="2400";el("form").fire("input");assert.equal(el("save").disabled,false);
 el("form").fire("submit");await flush();assert.equal(state.version,1);assert.deepEqual(state.draft.changes,[{id:"101",before:{price:2000},after:{price:2400}}]);
 // Simulate another owner saving while this editor has a local edit.
 state.version++;el("price").value="2500";el("form").fire("input");el("form").fire("submit");await flush();
 assert.equal(state.version,2);assert.equal(el("price").value,"2500");assert.equal(el("save").disabled,true);assert.match(el("status").textContent,/Данные изменились/);
 assert.deepEqual(requests,["GET","POST","POST"]);
});

const completePage=[candidateRaw(101),candidateRaw(102)];
for(const [stage,items] of [
  ["source",completePage],
  ["candidate reason=configuration",completePage],
  ["candidate reason=previous",completePage],
  ["candidate reason=freshness",completePage],
  ["candidate reason=snapshot",[]],
  ["candidate reason=availability",[candidateRaw(101,{isActive:"private"})]],
  ["candidate reason=draft",[candidateRaw(101,{isActive:false})]],
  ["candidate reason=catalog-retention",[candidateRaw(101)]],
  ["candidate reason=visible-retention",[candidateRaw(101),candidateRaw(102,{images:[]})]],
  ["feeds",completePage]
]){
  test("guarded CLI reports only the failed stage and preserves files: "+stage,()=>sandbox(async dir=>{
    const previous={...validDraftFixture(),syncedAt:"2020-01-01T00:00:00Z"};
    if(stage==="candidate reason=previous")previous.total=0;
    if(stage==="candidate reason=freshness")previous.syncedAt="2999-01-01T00:00:00Z";
    await writeFile(join(dir,"data","flowera-catalog-draft.json"),JSON.stringify(previous));
    if(stage==="feeds")await writeFile(join(dir,"assets","seasonal","settings.json"),JSON.stringify({mode:"invalid"}));
    const paths=["data/flowwow-products.json","yandex.yml","vk.yml"];
    for(const path of paths)await writeFile(join(dir,path),"previous");
    paths.push("data/flowera-catalog-draft.json");
    const snapshot=()=>Promise.all(paths.map(path=>readFile(join(dir,path))));
    const before=await snapshot();
    const mock=stage==="source"
      ? 'throw new Error("https://example.invalid/?token=private&shopId=777")'
      : 'return Response.json('+JSON.stringify({total:items.length,items,private:"payload"})+')';
    const preload="data:text/javascript,"+encodeURIComponent("globalThis.fetch=async()=>{"+mock+"}");
    const result=spawnSync(process.execPath,["--import",preload,join(root,"flowwow-guarded-sync.mjs")],{
      cwd:dir,encoding:"utf8",timeout:10000,
      env:{FLOWWOW_API_TOKEN:"private",FLOWWOW_SHOP_ID:"777",FLOWWOW_MIN_RETAINED_FRACTION:stage==="candidate reason=configuration"?"0":"1"}
    });
    assert.equal(result.status,1);
    assert.equal(result.stdout,"");
    assert.equal(result.stderr,"Guarded Flowwow sync stopped (stage="+stage+"); no publication should be attempted.\n");
    assert.deepEqual(await snapshot(),before);
  }));
}
