import test from "node:test";
import assert from "node:assert/strict";
import {inspectFeed, probeLinks, summarize, checkStorefront, checkPendingPhotos} from "./yandex-feed-health.mjs";

const now=Date.parse("2026-12-18T12:00:00Z");
const photo="https://content2.flowwow-images.com/data/flowers/1000x1000/66/123_456.jpg";
const base="https://rr1ckk.github.io/Flowera-max/?bouquet=1";
const tags="&amp;utm_source=yandex_business&amp;utm_medium=product_feed&amp;utm_campaign=flowera_local";
const offer='<offer id="1"><price>2200</price><picture>'+photo+'</picture><url>'+base+tags+'</url></offer>';
const feed=(body=offer,date="2026-12-18 10:00")=>'<yml_catalog date="'+date+'"><shop><offers>'+body+'</offers></shop></yml_catalog>';
const inspect=body=>inspectFeed(feed(body),now);

test("candidate has exact escaped product attribution and a matching offer",()=>{
  const r=inspect(offer);
  assert.equal(r.count,1);
  assert.equal(r.ageHours,2);
  assert.deepEqual(r.issues,[]);
  assert.deepEqual(r.urls,[photo,base+tags.replaceAll("&amp;","&")]);
  assert.equal(summarize(r).state,"offline");
  for(const bad of [offer.replace("product_feed","organic"),offer.replace("flowera_local","wrong"),
    offer.replace(tags,tags+"&amp;bouquet=2"),offer.replace("bouquet=1","bouquet=2"),
    offer.replace("&amp;","&"),offer.replace("https://content","http://content"),
    offer.replace("</url>","</url><url>other</url>")]) assert.ok(inspect(bad).issues.length);
});

test("old feed links can be probed before release but strict mode and mixed feeds fail",()=>{
  const old=offer.replace(tags,"");
  assert.ok(inspect(old).issues.length);
  const legacy=inspectFeed(feed(old),now,12,true);
  assert.deepEqual(legacy.issues,[]);
  assert.equal(legacy.legacy,1);
  assert.deepEqual(legacy.urls,[photo,base]);
  const mixed=old+offer.replace('id="1"','id="2"').replace("bouquet=1","bouquet=2");
  assert.ok(inspectFeed(feed(mixed),now,12,true).issues.length);
});

test("invalid dates, truncation, duplicate IDs and empty offers are errors",()=>{
  for(const xml of [feed(offer,"2026-12-17 10:00"),feed(offer,"2026-12-18 13:00"),
    feed(offer,"2026-02-30 10:00"),feed(offer+offer),feed(""),feed().slice(0,-8),
    feed(offer+'<offer id="2">')]) assert.equal(summarize(inspectFeed(xml,now)).state,"error");
});

test("bounded GET probes, no redirects or untrusted URLs, no raw URLs in summary",async()=>{
  const seen=[];
  const urls=[photo,base,photo,"https://localhost/a",base+"&secret=private",
    "https://rr1ckk.github.io/other",photo+"?secret=private","https://user@content2.flowwow-images.com/a"];
  const results=await probeLinks(urls,async(url,options)=>{
    seen.push([url,options.method,options.redirect,options.credentials,options.headers.Range]);
    return new Response(null,{status:206,headers:{"Content-Type":url===photo?"image/jpeg":"text/html; charset=utf-8"}});
  });
  assert.deepEqual(seen,[photo,base].map(url=>[url,"GET","manual","omit","bytes=0-1023"]));
  assert.deepEqual(results.map(r=>r.state),["reachable","reachable",...Array(5).fill("unverified")]);
  const summary=summarize(inspect(offer),results);
  assert.equal(summary.state,"unverified");
  assert.doesNotMatch(JSON.stringify(summary),/private|https:/);
  assert.equal(summarize(inspect(offer),results.slice(0,2)).state,"ok");
});

test("only confirmed missing links fail the check, transient errors or HTML instead of photos are unknown",async()=>{
  for(const status of [404,410,200,301,403,429,503,0]){
    const results=await probeLinks([photo],async()=>{
      if(!status) throw Error("offline");
      return new Response(null,{status,headers:{"Content-Type":"text/html"}});
    });
    const missing=[404,410].includes(status);
    const summary=summarize(inspect(offer),results);
    assert.equal(summary.photos.missing,Number(missing));
    assert.equal(summary.photos.unverified,Number(!missing));
    assert.equal(summary.state,missing?"error":"unverified");
  }
});

test("working links do not conceal an older feed or a same-count assortment change",()=>{
  const current=inspect(offer);
  const other=offer.replace('id="1"','id="2"').replace("bouquet=1","bouquet=2");
  const results=current.urls.map(url=>({url,state:"reachable"}));
  assert.equal(summarize(current,results,current).state,"ok");
  const lag=summarize(current,results,inspect(offer+other));
  assert.equal(lag.state,"different");
  assert.deepEqual(lag.comparison.missingIds,["2"]);
  assert.equal(lag.comparison.extraCount,0);
  const changed=summarize(current,results,inspect(other));
  assert.equal(changed.state,"different");
  assert.deepEqual(changed.comparison.extraIds,["1"]);
  assert.deepEqual(changed.comparison.missingIds,["2"]);
  assert.equal(summarize(current,results,inspect(offer.replace("123_456","123_457"))).state,"different");
});

const item={productId:1,isActive:true,isArchived:false,reviewStatus:"price_approved",
  name:"Тест",floweraCategory:"Композиции",floweraPrice:2200,images:[photo]};
const snapshot=(p=item,hidden=[])=>({products:[p,{...item,productId:2}],hiddenProductIds:hidden});
test("verify the actual product and price even when HTTP returns the shared shell",()=>{
  const report=inspect(offer);
  const match=checkStorefront(report,snapshot());
  assert.equal(match.state,"ok");
  assert.equal(match.matched,1);
  const changed=checkStorefront(report,snapshot({...item,floweraPrice:2600}));
  assert.equal(changed.state,"different");
  assert.deepEqual(changed.priceMismatchIds,["1"]);
  assert.equal(changed.matched,0);
  assert.doesNotMatch(JSON.stringify(changed),/Тест|2600|https:/);
  for(const xml of [offer.replace("2200","0"),offer.replace("2200","NaN"),offer.replace("<price>2200</price>","")])
    assert.equal(summarize(inspect(xml)).state,"error");
});
test("hidden and unapproved products cannot pass by returning HTTP 200",()=>{
  const report=inspect(offer);
  for(const catalog of [snapshot(item,[1]),snapshot({...item,isActive:false}),snapshot({...item,isArchived:true}),
     snapshot({...item,reviewStatus:"needs_review"}),snapshot({...item,images:[]}),snapshot({...item,name:""})]){
    const result=checkStorefront(report,catalog);
    assert.equal(result.state,"different");
    assert.deepEqual(result.unavailableIds,["1"]);
  }
});
test("empty, malformed and inaccessible snapshots never imply all products were removed",()=>{
  for(const catalog of [null,{}, {products:[]}, {products:[],hiddenProductIds:[]}, {products:[null],hiddenProductIds:[]}]){
    assert.deepEqual(checkStorefront(inspect(offer),catalog),{state:"unverified"});
  }
});

test("preflight probes only new approved photo URLs, never future product pages",async()=>{
  const current=inspect(offer);
  const newPhoto=photo.replace("123_456","999_123");
  const next=inspect(offer+offer.replace('id="1"','id="2"').replace("bouquet=1","bouquet=2").replace(photo,newPhoto));
  const requests=[];
  const data=await checkPendingPhotos(current,next,async url=>{
    requests.push(url);
    return new Response(null,{status:206,headers:{"Content-Type":"image/jpeg"}});
  });
  assert.deepEqual(requests,[newPhoto]);
  assert.deepEqual(data,{reachable:1,missing:0,unverified:0});
  assert.equal((await checkPendingPhotos(current,next,async()=>new Response(null,{status:403}))).unverified,1);
});
