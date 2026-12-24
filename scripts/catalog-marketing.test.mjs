import test from "node:test";
import assert from "node:assert/strict";
import {createCatalogMarketingReader,catalogMarketingPeriod} from "./catalog-marketing-reader.mjs";
import {catalogMarketingResponse} from "./catalog-marketing-page.mjs";

const now=()=>new Date("2026-12-15T21:30:00Z");
const token="synthetic-secret";
const owner={id:"owner",role:"owner"}, founder={id:"founder",role:"owner"};
const row=(dimensions,count)=>({dimensions:dimensions.map(d=>typeof d==="string"?{name:d}:d),metrics:[count]});
function fixture({unavailable=false,missingGoals=false,partial=false,trafficRows}={}) {
  const calls=[];
  const fetcher=async(url,options)=>{
    calls.push(url.href);
    assert.equal(url.origin,"https://api-metrika.yandex.net");
    assert.equal(options.headers.Authorization,"OAuth "+token);
    assert.equal(options.redirect,"error");
    if(unavailable)return new Response("private response",{status:403});
    if(url.pathname==="/management/v1/counter/115131815/goals")return Response.json({goals:missingGoals?[]:[
      {type:"action",id:12,conditions:[{url:"flowera_call"}]},
      {type:"action",id:13,conditions:[{url:"flowera_max"}]}
    ]});
    assert.equal(url.pathname,"/stat/v1/data");assert.equal(url.searchParams.get("ids"),"115131815");
    const metrics=url.searchParams.get("metrics");
    if(metrics==="ym:s:users,ym:s:visits,ym:s:pageviews")return Response.json({totals:[10,12,15]});
    if(metrics==="ym:s:visits"){
      assert.equal(url.searchParams.get("dimensions"),"ym:s:lastTrafficSource,ym:s:lastSourceEngine,ym:s:lastUTMSource,ym:s:lastUTMMedium");
      const data=trafficRows??[row([{id:"social",name:"Соцсети"},"ВКонтакте","vk","social"],5),row([{id:"direct",name:"Прямые заходы"},"","",""],3),row([{id:"other",name:"unknown"},"private raw name","",""],4)];
      return Response.json({data,total_rows:data.length+(partial?2:0)});
    }
    if(metrics==="ym:s:paramsNumber")return Response.json({data:[row(["bouquet_view","Живая ёлочка"],6),row(["bouquet_view","private arbitrary text"],100),row(["unknown","Живая ёлочка"],20)]});
    assert.equal(metrics,"ym:s:goal12reaches,ym:s:goal13reaches");return Response.json({totals:[1,0]});
  };
  return {calls,read:createCatalogMarketingReader({token,fetcher,clock:now,loadCatalog:async()=>({products:[{productId:"123",name:"Живая ёлочка",reviewStatus:"price_approved"}]})})};
}
test("Samara today and completed periods",()=>{
  assert.deepEqual(catalogMarketingPeriod(1,now()),{from:"2026-12-16",to:"2026-12-16"});
  assert.deepEqual(catalogMarketingPeriod(7,now()),{from:"2026-12-09",to:"2026-12-15"});
  assert.throws(()=>catalogMarketingPeriod(8,now()));
});
test("fixed counter and safe aggregate results, five-minute cache",async()=>{
  const f=fixture(),[a,b]=await Promise.all([f.read(1),f.read(1)]);
  assert.deepEqual(a,b);assert.equal(f.calls.length,5);
  assert.deepEqual(a.totals,{users:10,visits:12,views:15,sampled:false});
  assert.deepEqual(a.traffic.rows,[{label:"ВКонтакте",count:5},{label:"Другие / не определено",count:4},{label:"Прямые заходы",count:3}]);
  assert.deepEqual(a.bouquets.rows,[{label:"Живая ёлочка",count:6}]);
  assert.deepEqual(a.goals.values,{call:1,max:0});
  assert.doesNotMatch(JSON.stringify(a),/synthetic-secret|private/);
  assert.deepEqual(await f.read(1),a);assert.equal(f.calls.length,5);
});
test("denied API access is unknown, not zero; missing goals do not hide visits",async()=>{
  const a=await fixture({unavailable:true}).read(1);
  assert.equal(a.totals,null);assert.equal(a.traffic,null);assert.equal(a.bouquets,null);assert.equal(a.goals,null);
  const b=await fixture({missingGoals:true,partial:true}).read(1);
  assert.equal(b.totals.users,10);assert.deepEqual(b.goals.values,{call:null,max:null});assert.equal(b.traffic.partial,true);
});
test("owner and founder may read, other actors cannot trigger a request",async()=>{
  let reads=0;
  const f=fixture();
  const read=async n=>{reads++;return f.read(n)};
  for(const actor of [null,{id:"florist",role:"florist"},{id:"other",role:"owner"},{id:"manager",role:"manager"}]){
    const response=await catalogMarketingResponse({actor,query:"view=marketing",read});
    assert.equal(response.statusCode,actor?403:401);
  }
  assert.equal(reads,0);
  for(const actor of [owner,founder]){
    const r=await catalogMarketingResponse({actor,query:"view=marketing&days=1",read});
    assert.equal(r.statusCode,200);assert.equal(r.headers["Cache-Control"],"no-store");
    assert.match(r.body,/Посетители<\/dt><dd>10/);assert.match(r.body,/Живая ёлочка/);
    assert.doesNotMatch(r.body,/synthetic-secret|private arbitrary text/);
    assert.equal(r.body.includes("Статистика Яндекс Бизнеса"),actor.id==="owner");
    assert.equal(r.body.includes("dashboard?id=107184603"),actor.id==="owner");
    assert.ok(r.body.includes("dashboard?id=115131815"));
  }
  assert.equal(reads,2);
});
test("invalid periods rejected before read and unavailable values clearly marked",async()=>{
  const invalid=await catalogMarketingResponse({actor:owner,query:"days=8",read:()=>assert.fail()});
  assert.equal(invalid.statusCode,400);
  const denied=await catalogMarketingResponse({actor:owner,query:"days=1",read:fixture({unavailable:true}).read});
  assert.match(denied.body,/Метрика пока недоступна/);
  assert.match(denied.body,/Посетители<\/dt><dd>—/);
});

test("Yandex UTM medium separates profile and product links from paid and uncertain visits",async()=>{
  const f=fixture({trafficRows:[
    row([{id:"referral"},"Yandex","yandex_maps","organic"],5),
    row([{id:"utm"},""," YANDEX_MAPS "," Organic "],4),
    row([{id:"utm"},"","yandex_maps","cpc"],3),
    row([{id:"ad"},"Яндекс Директ","yandex_direct","paid_search"],2),
    row([{id:"referral"},"Яндекс","",""],2),
    row([{id:"utm"},"","yandex_maps","private unknown medium"],1),
    row([{id:"utm"},"","yandex","organic"],1),
    row([{id:"ad"},"Яндекс Директ","",""],1),
    row([{id:"social"},"","vk","cpc"],2)
  ]});
  const data=await f.read(1);
  assert.deepEqual(data.traffic.rows,[
    {label:"Профиль и товары Яндекса · органика (UTM)",count:9},
    {label:"Яндекс · реклама (UTM)",count:5},
    {label:"Яндекс · без точной атрибуции",count:5},
    {label:"ВКонтакте",count:2}
  ]);
  assert.doesNotMatch(JSON.stringify(data),/private unknown medium/);
  const result=await catalogMarketingResponse({actor:owner,query:"days=1",read:f.read});
  assert.match(result.body,/Профиль и товары Яндекса · органика \(UTM\)<\/dt><dd>9/);
  assert.match(result.body,/Картах, но и в Поиске и Навигаторе/);
  assert.match(result.body,/107184603.*115131815.*не равны продажам/);
  assert.ok(f.calls.every(url=>!url.includes("107184603")));
});
test("empty catalog source report is distinct from an unavailable report",async()=>{
  const empty=fixture({trafficRows:[]}), unavailable=fixture({unavailable:true});
  assert.deepEqual((await empty.read(1)).traffic.rows,[]);
  assert.equal((await unavailable.read(1)).traffic,null);
  assert.match((await catalogMarketingResponse({actor:owner,query:"days=1",read:empty.read})).body,/Переходов пока нет\./);
  assert.match((await catalogMarketingResponse({actor:owner,query:"days=1",read:unavailable.read})).body,/Данные пока недоступны\./);
});
