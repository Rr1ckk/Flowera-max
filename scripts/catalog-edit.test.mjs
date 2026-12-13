import test from "node:test";
import assert from "node:assert/strict";
import {editProduct} from "./catalog-edit-core.mjs";
import {editBatch} from "./catalog-batch-core.mjs";
const fixture=()=>({products:[{productId:101,name:"Тестовый букет",isActive:true,isArchived:false,reviewStatus:"price_approved",floweraCategory:"Монобукеты",floweraPrice:2000,flowwowPrice:"2800",images:["https://example.invalid/photo.jpg"]},{productId:102,name:"Другой букет",isActive:true,isArchived:false,reviewStatus:"price_approved",floweraCategory:"Авторские букеты",floweraPrice:4000}]});
const patch=(overrides={})=>({id:"101",oldPrice:2000,oldCategory:"Монобукеты",price:2300,category:"Монобукеты",...overrides});
test("changes one price without modifying source or photo",()=>{const src=fixture(),before=JSON.stringify(src);const r=editProduct(src,{id:101,price:2300});assert.equal(r.after.floweraPrice,2300);assert.equal(r.after.flowwowPrice,"2800");assert.deepEqual(r.after.images,src.products[0].images);assert.equal(JSON.stringify(src),before);assert.deepEqual(r.catalog.products[1],src.products[1]);});
test("moves category without changing price",()=>{const r=editProduct(fixture(),{id:101,category:"Композиции"});assert.equal(r.after.floweraCategory,"Композиции");assert.equal(r.after.floweraPrice,2000)});
test("rejects invalid prices",()=>{for(const price of [0,-5,2.5,"abc","1e3",Infinity])assert.throws(()=>editProduct(fixture(),{id:101,price}))});
test("rejects unsupported category and unknown ID",()=>{assert.throws(()=>editProduct(fixture(),{id:101,category:"Шары"}));assert.throws(()=>editProduct(fixture(),{id:999,price:3000}))});
test("does not approve unpublished or inactive products",()=>{for(const fields of [{isActive:false},{isArchived:true},{reviewStatus:"needs_review"}]){const src=fixture();Object.assign(src.products[0],fields);assert.throws(()=>editProduct(src,{id:101,price:2300}))}});
test("updates two products as one batch",()=>{const src=fixture();const r=editBatch(src,[patch(),{id:"102",oldPrice:4000,oldCategory:"Авторские букеты",price:4300,category:"Композиции"}]);assert.equal(r.results.length,2);assert.equal(r.catalog.products[1].floweraCategory,"Композиции");assert.equal(src.products[1].floweraPrice,4000)});
test("rejects entire batch on stale price",()=>{const src=fixture();const before=JSON.stringify(src);assert.throws(()=>editBatch(src,[patch(),{id:"102",oldPrice:1,oldCategory:"Авторские букеты",price:4300}]));assert.equal(JSON.stringify(src),before)});
test("rejects stale category",()=>assert.throws(()=>editBatch(fixture(),[patch({oldCategory:"Композиции"})])));
test("rejects duplicates",()=>assert.throws(()=>editBatch(fixture(),[patch(),patch()])));
test("rejects missing original values",()=>assert.throws(()=>editBatch(fixture(),[patch({oldPrice:undefined})])));
test("rejects empty or oversized batch",()=>{assert.throws(()=>editBatch(fixture(),[]));assert.throws(()=>editBatch(fixture(),Array(101).fill(patch())))});
test("does not write fixture to real catalog",()=>{const src=fixture();editBatch(src,[patch()]);assert.equal(src.products[0].floweraPrice,2000)});

const visibilityFixture=()=>{const src=fixture();src.products[1].images=["https://example.invalid/b.jpg"];return src};
test("hides and restores without changing Flowwow availability or price",()=>{const src=visibilityFixture();const r=editBatch(src,[patch({price:2000,oldHidden:false,hidden:true})]);assert.deepEqual(r.catalog.hiddenProductIds,["101"]);assert.deepEqual(r.catalog.products[0],{...src.products[0],priceMode:"manual_approved",priceSource:"manual_approved"});assert.equal(r.results[0].after.hidden,true);assert.equal(src.hiddenProductIds,undefined);const restored=editBatch(r.catalog,[patch({price:2000,oldHidden:true,hidden:false})]);assert.deepEqual(restored.catalog.hiddenProductIds,[])});
test("rejects stale visibility",()=>{const src=visibilityFixture();src.hiddenProductIds=["101"];assert.throws(()=>editBatch(src,[patch({oldHidden:false,hidden:true})]))});
test("cannot hide the final eligible product",()=>{const src=visibilityFixture();src.hiddenProductIds=["102"];assert.throws(()=>editBatch(src,[patch({oldHidden:false,hidden:true})]))});
test("legacy price edit preserves hidden status",()=>{const src=visibilityFixture();src.hiddenProductIds=["101"];assert.deepEqual(editBatch(src,[patch()]).catalog.hiddenProductIds,["101"])});
test("requires boolean visibility and snapshot",()=>{assert.throws(()=>editBatch(visibilityFixture(),[patch({hidden:true})]));assert.throws(()=>editBatch(visibilityFixture(),[patch({oldHidden:false,hidden:"true"})]))});


import {buildCatalog, autoPrice, autoCategory} from "./catalog-auto-sync.mjs";
const offer=(id,price="2800.00",cat=1,sub=2,extra={})=>({productId:id,name:"Тестовый букет",isActive:true,isArchived:false,sourceCategoryId:cat,sourceSubCategoryId:sub,flowwowPrice:price,images:["https://example.invalid/a.jpg"],...extra});
const build=(offers,old={products:[]})=>buildCatalog(offers,old,"2026-12-13T00:00:00Z");
test("seven December arrivals are published at agreed prices and mapped categories",()=>{
 const cases=[[78188096,"4550.00",1,2,3250,"Авторские букеты"],[78188127,"3050.00",1,3,2200,"Композиции"],[78188472,"2170.00",41,452,1550,"Композиции"],[78188484,"1250.00",1,3,900,"Композиции"],[78188505,"1870.00",1,3,1350,"Композиции"],[78188540,"2750.00",41,129,1950,"Композиции"],[78188570,"2350.00",1,1,1700,"Монобукеты"]];
 const offers=cases.map(([id,p,c,s])=>offer(id,p,c,s));
 const old={products:offers.map(p=>({...p,reviewStatus:"needs_review",floweraPrice:null,floweraCategory:""}))};
 const next=build(offers,old);
 assert.deepEqual(next.products.map(p=>[p.productId,p.floweraPrice,p.floweraCategory,p.reviewStatus]),cases.map(([id,p,c,s,price,category])=>[id,price,category,"price_approved"]));
});
test("future supported products publish; unsupported categories, invalid prices and missing photos do not",()=>{
 const products=build([offer(201),offer(202,"oops"),offer(203,"2800",9,9),offer(204,"2800",1,2,{images:[]}),offer(205,"2800",1,2,{flowwowCurrency:"USD"})]).products;
 assert.deepEqual(products.map(p=>p.reviewStatus),["price_approved","category_approved_price_needed","needs_review","category_approved_price_needed","category_approved_price_needed"]);
 assert.equal(autoPrice(offer(1,"0")),null);
 assert.equal(autoCategory(offer(1,"100",41,999)),"");
});
test("legacy held items remain pending, wax bulbs, archived and inactive products are excluded",()=>{
 const next=build([offer(77528849),offer(78013929),offer(210,"2800",41,452,{name:"Амариллис луковица"}),offer(211,"2800",1,2,{isActive:false}),offer(212,"2800",1,2,{isArchived:true})]);
 assert.deepEqual(next.products.map(p=>[p.productId,p.reviewStatus]),[[77528849,"needs_review"]]);
});
test("automatic prices follow source changes, but manual edits and hidden IDs survive",()=>{
 const first=build([offer(201),offer(202)]);
 const edited=editProduct(first,{id:201,price:2300,category:"Композиции",hidden:true}).catalog;
 const next=build([offer(201,"4200"),offer(202,"4200")],edited);
 assert.equal(next.products[0].floweraPrice,2300);
 assert.equal(next.products[0].floweraCategory,"Композиции");
 assert.equal(next.products[1].floweraPrice,3000);
 assert.deepEqual(next.hiddenProductIds,["201"]);
});
test("temporary deactivation and reactivation preserve manual approval and hiding",()=>{
 const first=build([offer(201)]);
 const edited=editProduct(first,{id:201,price:2300,category:"Композиции",hidden:true}).catalog;
 const off=build([offer(201,"4200",1,2,{isActive:false})],edited);
 assert.equal(off.products.length,0);
 const again=build([offer(201,"4200")],off);
 assert.equal(again.products[0].floweraPrice,2300);
 assert.equal(again.products[0].floweraCategory,"Композиции");
 assert.deepEqual(again.hiddenProductIds,["201"]);
});
test("existing legacy approvals do not get repriced by automation",()=>{
 const old={products:[{...offer(77528849),floweraPrice:1777,floweraCategory:"Авторские букеты",priceMode:"manual",priceSource:"approved_flowwow_ratio",reviewStatus:"price_approved"}]};
 const next=build([offer(77528849,"4200")],old);
 assert.equal(next.products[0].floweraPrice,1777);
});


import {readFileSync as monitorRead} from "node:fs";
import vm from "node:vm";
test("first publication timestamp survives manual edits, later syncs and temporary deactivation",()=>{
 const first=build([offer(201)]);
 assert.equal(first.products[0].firstPublishedAt,"2026-12-13T00:00:00Z");
 const edited=editProduct(first,{id:201,price:2300}).catalog;
 const off=buildCatalog([offer(201,"4200",1,2,{isActive:false})],edited,"2026-12-14T00:00:00Z");
 const again=buildCatalog([offer(201)],off,"2026-12-15T00:00:00Z");
 assert.equal(again.products[0].firstPublishedAt,first.products[0].firstPublishedAt);
 assert.equal(again.products[0].floweraPrice,2300);
});
test("manager monitor counts only published offers and distinguishes stale data from errors",()=>{
 const html=monitorRead(new URL("../manager.html",import.meta.url),"utf8");
 const s=html.match(/<script>([\s\S]*?)<\/script>/)[1];
 new vm.Script(s);
 const a=s.indexOf("function catalogMonitor("),b=s.indexOf("function renderMonitor(",a);
 const fn=vm.runInNewContext(s.slice(a,b)+"\ncatalogMonitor",{categories:["Авторские букеты","Монобукеты","Композиции"],validPrice:x=>Number.isSafeInteger(Number(x))&&Number(x)>0});
 const snapshot=build([offer(201),offer(202),offer(203,"bad"),offer(204,"2800",1,2,{images:[]})]);
 snapshot.hiddenProductIds=["202"];
 const m=fn(snapshot,Date.parse("2026-12-13T07:00:00Z"));
 assert.equal(m.visible,1);assert.equal(m.held,2);assert.equal(m.hidden,1);assert.equal(m.arrivals.length,1);assert.equal(m.status,"recent");
 assert.equal(fn(snapshot,Date.parse("2026-12-13T09:00:00Z")).status,"stale");
 assert.equal(fn({...snapshot,syncedAt:null},Date.parse("2026-12-13T09:00:00Z")).status,"unknown");
 assert.equal(fn(snapshot,Date.parse("2026-12-21T00:00:00Z")).arrivals.length,0);
});


test("arrivals published before monitor rollout keep their observed publication dates",()=>{
 const items=[offer(78188096),offer(77385727),offer(78191952),offer(999)];
 const prior={products:items.map(p=>({...p,floweraPrice:2000,floweraCategory:"Авторские букеты",priceMode:"auto_flowwow_ratio",reviewStatus:"price_approved"}))};
 const next=buildCatalog(items,prior,"2026-12-14T00:00:00Z");
 assert.deepEqual(next.products.map(p=>p.firstPublishedAt),["2026-12-13T07:24:48.026Z","2026-12-13T13:21:09.908Z","2026-12-13T13:21:09.908Z",undefined]);
 const html=monitorRead(new URL("../manager.html",import.meta.url),"utf8");
 const s=html.match(/<script>([\s\S]*?)<\/script>/)[1];
 const a=s.indexOf("function catalogMonitor("),b=s.indexOf("function renderMonitor(",a);
 const fn=vm.runInNewContext(s.slice(a,b)+"\ncatalogMonitor",{categories:["Авторские букеты"],validPrice:x=>Number.isSafeInteger(Number(x))&&Number(x)>0});
 assert.equal(fn({...prior,syncedAt:"2026-12-13T13:21:09.908Z"},Date.parse("2026-12-13T15:00:00Z")).arrivals.length,3);
});


import {catalogNotices,processCatalogNotices} from "./catalog-notices-core.mjs";
const noticeSnapshot=()=>({syncedAt:"2026-12-13T18:00:00Z",products:[{...offer(201),floweraPrice:2000,floweraCategory:"Авторские букеты",reviewStatus:"price_approved",firstPublishedAt:"2026-12-13T18:00:00Z"},{...offer(202),floweraPrice:2400,floweraCategory:"Композиции",reviewStatus:"price_approved",firstPublishedAt:"2026-12-13T18:00:00Z"}]});
const noticeOptions={enabledSince:"2026-12-13T15:00:00Z",now:new Date("2026-12-13T18:05:00Z")};
test("one catalog notice per arrival batch, ignores hidden and old products",()=>{
 const snapshot=noticeSnapshot();
 const events=catalogNotices(snapshot,noticeOptions);
 assert.equal(events.length,1);assert.match(events[0].text,/Новые поступления: 2/);
 snapshot.hiddenProductIds=["202"];snapshot.products[0].name="Изменённый букет";
 const after=catalogNotices(snapshot,noticeOptions);
 assert.equal(after[0].id,events[0].id);assert.match(after[0].text,/Новые поступления: 1/);
 assert.equal(catalogNotices(snapshot,{...noticeOptions,enabledSince:snapshot.syncedAt}).length,0);
});
test("stale warning is stable and does not claim Flowwow failed",()=>{
 const snapshot=noticeSnapshot();
 const a=catalogNotices(snapshot,{...noticeOptions,now:new Date("2026-12-14T03:00:00Z")});
 const b=catalogNotices(snapshot,{...noticeOptions,now:new Date("2026-12-14T09:00:00Z")});
 assert.equal(a.length,2);assert.equal(a[1].id,b[1].id);assert.match(a[1].text,/Причина пока не подтверждена/);
 assert.throws(()=>catalogNotices({...snapshot,syncedAt:null},noticeOptions));
});
test("successful owner is not notified again when the second owner needs retry",async()=>{
 const rows=new Map(),sent=[];let fail=true;
 const queue={
  async enqueue(x){const key=x.id+":"+x.recipient;if(!rows.has(key))rows.set(key,{...x,key,done:false})},
  async claim(r){return [...rows.values()].find(x=>x.recipient===r&&!x.done)},
  async complete(x){rows.get(x.key).done=true}
 };
 const send=async(r,text)=>{if(r===22&&fail)throw Error("test");sent.push(r);assert.match(text,/Flowera/)};
 const input={catalog:noticeSnapshot(),owners:[11,22],queue,send,...noticeOptions};
 assert.deepEqual(await processCatalogNotices(input),{delivered:1,failed:1});
 fail=false;
 assert.deepEqual(await processCatalogNotices(input),{delivered:1,failed:0});
 assert.deepEqual(await processCatalogNotices(input),{delivered:0,failed:0});
 assert.deepEqual(sent,[11,22]);
 await assert.rejects(processCatalogNotices({...input,owners:[11,22,33]}));
});


import {isCatalogNoticeAction,catalogNoticeAction,catalogOwners} from "./catalog-notices-runtime.mjs";
test("catalog runtime is private, disabled by default, and ignores order timer and HTTP requests",async()=>{
 const run=async()=>{throw Error("unexpected query")},fetcher=async()=>{throw Error("unexpected fetch")};
 const makeSender=()=>{throw Error("unexpected sender")};
 for(const event of [{version:"2.0",action:"flowera-catalog-notices-run"},{rawPath:"/cabinet",action:"flowera-catalog-notices-run"},{requestContext:{},action:"flowera-catalog-notices-check"},{messages:[{event_metadata:{event_type:"yandex.cloud.events.serverless.triggers.TimerMessage"}}]}]){
  assert.equal(isCatalogNoticeAction(event),false);
  assert.equal(await catalogNoticeAction({event,env:{},run,fetcher,makeSender}),null);
 }
 const result=await catalogNoticeAction({event:{action:"flowera-catalog-notices-run"},env:{},run,fetcher,makeSender});
 assert.equal(result.status,409);
});
test("private read-only check uses the fixed catalog URL and performs no send or write",async()=>{
 const queries=[],urls=[];
 const env={FLOWERA_ORDER_OWNER_IDS:"11,22",FLOWERA_BOT_TOKEN:"synthetic"};
 const args={event:{action:"flowera-catalog-notices-check",url:"https://example.invalid",owners:[33]},env,
 run:async sql=>{queries.push(sql);return []},fetcher:async url=>{urls.push(url);return {ok:true,json:async()=>noticeSnapshot()}},
 makeSender:()=>{throw Error("must not send")},clock:()=>new Date("2026-12-13T18:05:00Z")};
 assert.deepEqual(await catalogNoticeAction(args),{status:200,body:"Catalog notice read-only check passed."});
 assert.deepEqual(queries,["SELECT notice_id FROM flowera_catalog_notices LIMIT 1;"]);
 assert.deepEqual(urls,["https://rr1ckk.github.io/Flowera-max/data/flowera-catalog-draft.json"]);
 assert.deepEqual(catalogOwners(env),[11,22]);
 for(const extra of [{FLOWERA_ORDER_OWNER_IDS:"11,22,33"},{FLOWERA_ORDER_CATALOG_URL:"data:invalid"},{FLOWERA_ORDER_CONTROL_OWNER_PIN:"test"}]){
  assert.equal((await catalogNoticeAction({...args,env:{...env,...extra}})).status,503);
 }
 assert.equal(queries.length,1);
});
test("catalog runtime reports failures without leaking sensitive errors",async()=>{
 const result=await catalogNoticeAction({event:{action:"flowera-catalog-notices-check"},env:{FLOWERA_ORDER_OWNER_IDS:"11,22",FLOWERA_BOT_TOKEN:"synthetic"},run:async()=>{throw Error("private diagnostic")},
 fetcher:async()=>({ok:true,json:async()=>noticeSnapshot()}),clock:()=>new Date("2026-12-13T18:05:00Z")});
 assert.equal(result.status,503);assert.doesNotMatch(result.body,/private diagnostic/);
});


test("catalog activation requires both persisted control acknowledgements before loading catalog",async()=>{
 const env={FLOWERA_ORDER_OWNER_IDS:"11,22",FLOWERA_BOT_TOKEN:"synthetic",FLOWERA_CATALOG_NOTICES_ENABLED_SINCE:"2026-12-13T17:00:00Z"};
 const result=await catalogNoticeAction({event:{action:"flowera-catalog-notices-run"},env,run:async()=>[{delivered:false}],
 fetcher:async()=>{throw Error("catalog must not be loaded")},makeSender:()=>{throw Error("must not send")},clock:()=>new Date("2026-12-13T18:05:00Z")});
 assert.deepEqual(result,{status:409,body:"Catalog control not confirmed."});
 const disabled=await catalogNoticeAction({event:{action:"flowera-catalog-notices-control"},env:{...env,FLOWERA_CATALOG_NOTICES_ENABLED_SINCE:""},run:async()=>{throw Error("must not write")},makeSender:()=>{throw Error("must not send")}});
 assert.equal(disabled.status,409);
});
