import test from "node:test";
import assert from "node:assert/strict";
import {createCatalogMarketingReader,catalogMarketingPeriod,trafficLabel} from "./catalog-marketing-reader.mjs";
import {catalogMarketingResponse} from "./catalog-marketing-page.mjs";

const now=()=>new Date("2026-12-15T21:30:00Z");
const token="synthetic-secret";
const owner={id:"owner",role:"owner"}, founder={id:"founder",role:"owner"};
const row=(dimensions,count)=>({dimensions:dimensions.map(d=>typeof d==="string"?{name:d}:d),metrics:[count]});
function fixture({trafficRows,zeroVisits=false,unavailable=false,missingGoals=false,partial=false,searchReport,searchUnavailable=false}={}) {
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
    if(metrics==="ym:s:users,ym:s:visits,ym:s:pageviews")return Response.json({totals:zeroVisits?[0,0,0]:[10,12,15]});
    if(metrics==="ym:s:visits"&&url.searchParams.get("dimensions")==="ym:s:lastSearchEngineRoot,ym:s:lastSearchPhrase"){
      assert.equal(url.searchParams.get("filters"),"ym:s:lastTrafficSource=='organic'");
      assert.equal(url.searchParams.get("include_undefined"),"true");
      assert.equal(url.searchParams.get("limit"),"100");
      if(searchUnavailable)return new Response("not available",{status:403});
      return Response.json(searchReport??{data:[],total_rows:0,totals:[0]});
    }
    if(metrics==="ym:s:visits")return Response.json({data:trafficRows??[row([{id:"social",name:"Соцсети"},"ВКонтакте","vk"],5),row([{id:"direct",name:"Прямые заходы"},"",""],3),row([{id:"other",name:"unknown"},"private raw name",""],4)],total_rows:(trafficRows?.length??3)+(partial?2:0)});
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
  assert.deepEqual(a,b);assert.equal(f.calls.length,6);
  assert.deepEqual(a.totals,{users:10,visits:12,views:15,sampled:false});
  assert.deepEqual(a.traffic.rows,[{label:"ВКонтакте",count:5},{label:"Другие / не определено",count:4},{label:"Прямые заходы",count:3}]);
  assert.deepEqual(a.bouquets.rows,[{label:"Живая ёлочка",count:6}]);
  assert.deepEqual(a.goals.values,{call:1,max:0});
  assert.doesNotMatch(JSON.stringify(a),/synthetic-secret|private/);
  assert.deepEqual(await f.read(1),a);assert.equal(f.calls.length,6);
});
test("denied API access is unknown, not zero; missing goals do not hide visits",async()=>{
  const a=await fixture({unavailable:true}).read(1);
  assert.equal(a.totals,null);assert.equal(a.traffic,null);assert.equal(a.bouquets,null);assert.equal(a.goals,null);assert.equal(a.search,null);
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

test("Maps attribution distinguishes organic, paid and unknown traffic",()=>{
 for(const [category,source,medium,expected] of [["referral","yandex_maps","organic","Яндекс Карты — органика по метке"],["ad","yandex_maps","organic","Яндекс Карты — реклама"],["referral","yandex_maps","cpc","Яндекс Карты — реклама"],["referral","yandex_maps","","Яндекс Карты — не определено"],["referral","yandex_business","product_feed","Яндекс Бизнес — товары"],["organic","yandex","","Яндекс Поиск"],["ad","vk","cpc","ВКонтакте — реклама"]]) assert.equal(trafficLabel(row([{id:category,name:category},"",source,medium],1)),expected);
});

test("only explicit sources identify platforms and only product_feed identifies the product channel",()=>{
  for(const [category,engine,source,medium,expected] of [
    ["organic","yandex.ru","","","Яндекс Поиск"],
    ["organic",{id:"organic.yandex"},"","","Яндекс Поиск"],
    ["referral","Яндекс Карты","","organic","Яндекс Карты — не определено"],
    ["referral","","yandex_business","","Яндекс Бизнес — не определено"],
    ["referral","","yandex_business","organic","Яндекс Бизнес — не определено"],
    ["ad","","yandex_business","product_feed","Яндекс Бизнес — реклама"],
    ["referral","Яндекс Директ","yandex_maps","organic","Яндекс Карты — реклама"],
    ["referral","","vk_ads","","ВКонтакте — реклама"],
    ["referral","","yandex_direct","","Яндекс — реклама"],
    ["referral","","","yandex_direct","Другие сайты"],
    ["referral","","","vk","Другие сайты"],
    ["referral","vk"," YANDEX_MAPS "," Organic ","Яндекс Карты — органика по метке"]
  ]) assert.equal(trafficLabel(row([{id:category},engine,source,medium],1)),expected);
});

test("cabinet aggregates tagged visits without leaking raw dimensions or guessing free clicks",async()=>{
  const f=fixture({trafficRows:[
    row([{id:"referral"},"private referrer","yandex_maps","organic"],4),
    row([{id:"direct"},"","yandex_maps","organic"],1),
    row([{id:"ad"},"","yandex_maps","organic"],3),
    row([{id:"referral"},"","yandex_business","product_feed"],2),
    row([null,null,"yandex_maps",null],1),
    row([null,null,null,null],1)
  ]});
  const result=await catalogMarketingResponse({actor:owner,query:"days=1",read:f.read});
  const query=f.calls.map(url=>new URL(url).searchParams).find(q=>q.get("dimensions")?.startsWith("ym:s:lastTrafficSource,"));
  assert.equal(query.get("dimensions"),"ym:s:lastTrafficSource,ym:s:lastSourceEngine,ym:s:lastUTMSource,ym:s:lastUTMMedium");
  assert.equal(query.get("include_undefined"),"true");
  for(const [label,n] of [["Яндекс Карты — органика по метке",5],["Яндекс Карты — реклама",3],
    ["Яндекс Бизнес — товары",2],["Яндекс Карты — не определено",1],["Другие / не определено",1]])
    assert.ok(result.body.includes("<dt>"+label+"</dt><dd>"+n+"</dd>"),label);
  assert.doesNotMatch(result.body,/private referrer|yandex_maps|product_feed|synthetic-secret/);
});

test("show zero traffic only when a complete empty report agrees with the visit total",async()=>{
  for(const [options,empty] of [
    [{zeroVisits:true},true], [{zeroVisits:false},false],
    [{zeroVisits:true,partial:true},false], [{unavailable:true},false]
  ]){
    const f=fixture({trafficRows:[],...options});
    const data=await f.read(1);
    assert.equal(data.traffic===null,!empty);
    const result=await catalogMarketingResponse({actor:owner,query:"days=1",read:f.read});
    assert.equal(result.body.includes("Переходов пока нет."),empty);
    if(!empty) assert.match(result.body,/Источники переходов<\/h2><p>Данные пока недоступны/);
    assert.match(result.body,/Товары из фида учитываются отдельно/);
    assert.match(result.body,/Складывать показатели двух счётчиков нельзя/);
    assert.ok(f.calls.every(url=>new URL(url).searchParams.get("ids")==="115131815" ||
      new URL(url).pathname==="/management/v1/counter/115131815/goals"));
  }
});

test("paid variants and ID-only Metrika dimensions keep their attribution",()=>{
  for(const medium of ["cpa","paid-search","paid-social","paid_display"]){
    assert.equal(trafficLabel(row([null,null,{id:"yandex_maps"},{id:medium}],1)),"Яндекс Карты — реклама");
  }
  assert.equal(trafficLabel(row([null,{id:"yandex_direct"},"yandex_maps","organic"],1)),"Яндекс Карты — реклама");
  assert.equal(trafficLabel(row([null,null,{id:"yandex_business"},{id:"product_feed"}],1)),"Яндекс Бизнес — товары");
});


test("search detail keeps classified engines, exact aggregate phrases and missing phrase counts",async()=>{
  const f=fixture({searchReport:{data:[
    row(["Яндекс","цветы Ульяновск"],2),
    row(["Google","букеты рядом"],1),
    row(["Яндекс",null],3),
    row(["Яндекс","цветы Ульяновск"],1),
    row(["other raw engine","customer@example.invalid"],1),
    row(["Яндекс","букет 89001234567"],1),
  ],total_rows:6,totals:[9]}});
  const a=await f.read(1);
  assert.equal(a.search.visits,9);
  assert.deepEqual(a.search.engines.rows,[{label:"Яндекс",count:7},
    {label:"Другая / не распознана",count:1},{label:"Google",count:1}]);
  assert.deepEqual(a.search.phrases.rows,[{label:"цветы Ульяновск",count:3},{label:"букеты рядом",count:1}]);
  assert.equal(a.search.noPhraseVisits,3);
  assert.equal(a.search.withheldVisits,2);
  assert.equal(a.search.partial,false);
  const r=await catalogMarketingResponse({actor:founder,query:"days=1",read:f.read});
  assert.match(r.body,/Поисковый трафик/);
  assert.match(r.body,/Яндекс<\/dt><dd>7/);
  assert.match(r.body,/цветы Ульяновск<\/dt><dd>3/);
  assert.match(r.body,/Визиты без переданной фразы: 3/);
  assert.doesNotMatch(r.body,/customer@example|89001234567|other raw engine|synthetic-secret/);
  assert.match(r.body,/не подтверждают индексацию/);
});
test("an empty phrase, an empty report and a denied report are different states",async()=>{
  const blank=fixture({searchReport:{data:[row(["Яндекс",null],2)],total_rows:1,totals:[2]}});
  const missing=await catalogMarketingResponse({actor:owner,query:"days=1",read:blank.read});
  assert.match(missing.body,/Визиты из поиска по Метрике<\/dt><dd>2/);
  assert.match(missing.body,/Доступных поисковых фраз нет/);
  assert.match(missing.body,/Визиты без переданной фразы: 2/);
  const zero=await catalogMarketingResponse({actor:owner,query:"days=1",read:fixture().read});
  assert.match(zero.body,/не зарегистрировала поисковых визитов/);
  const denied=await catalogMarketingResponse({actor:owner,query:"days=1",read:fixture({searchUnavailable:true}).read});
  assert.match(denied.body,/Детализация поиска пока недоступна/);
  assert.match(denied.body,/Посетители<\/dt><dd>10/);
  assert.doesNotMatch(denied.body,/не зарегистрировала поисковых визитов/);
});
test("partial search results are explicitly marked, invalid totals remain unavailable",async()=>{
  const f=fixture({searchReport:{data:[row(["Яндекс","цветы"],1)],total_rows:3,totals:[4],sampled:true}});
  const r=await catalogMarketingResponse({actor:owner,query:"days=1",read:f.read});
  assert.match(r.body,/Показана часть данных о поиске/);
  assert.match(r.body,/Часть отчётов построена с выборкой/);
  for(const bad of [{data:[],total_rows:1,totals:[0]},{data:[],total_rows:0,totals:[2]},
    {data:[row(["Яндекс","цветы"],1)],total_rows:1,totals:[0]},
    {data:[],total_rows:0,totals:[]}]){
    assert.equal((await fixture({searchReport:bad}).read(1)).search,null);
  }
});
