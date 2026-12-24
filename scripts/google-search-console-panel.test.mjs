import test from "node:test";
import assert from "node:assert/strict";
import {googleMarketingResponse,createCachedGoogleSummary} from "./google-search-console-panel.mjs";
import {catalogMarketingResponse} from "./catalog-marketing-page.mjs";
const max={id:"owner",role:"owner"},anna={id:"founder",role:"owner"};
const clock=()=>new Date("2026-12-19T20:00:00Z");
const unavailable=async()=>null;
const query="view=marketing&days=7";
test("only both owners may invoke Google; identity and role both required",async()=>{
  let calls=0;
  const readGoogle=async()=>{calls++;return {state:"no_data"}};
  for(const actor of [null,{id:"another",role:"owner"},{id:"owner",role:"manager"},{id:"manager",role:"manager"},{id:"florist",role:"florist"},{id:"founder",role:"florist"}]){
    const r=await googleMarketingResponse({actor,query,read:unavailable,readGoogle,clock});
    assert.equal(r.statusCode,actor?403:401);
    assert.doesNotMatch(r.body,/Google Поиск/);
  }
  assert.equal(calls,0);
  for(const actor of [max,anna]){
    const r=await googleMarketingResponse({actor,query,read:unavailable,readGoogle,clock});
    assert.equal(r.statusCode,200);assert.match(r.body,/Google Поиск/);
  }
  assert.equal(calls,2);
});
test("existing Yandex report and all response headers preserved",async()=>{
  const opts={actor:max,query,read:unavailable,clock};
  const base=await catalogMarketingResponse(opts);
  const metrics={state:"ok",period:{startDate:"2026-12-10",endDate:"2026-12-16"},metrics:{impressions:19,clicks:3,ctr:3/19,position:6.6}};
  const r=await googleMarketingResponse({...opts,readGoogle:async()=>metrics});
  assert.deepEqual(r.headers,base.headers);
  assert.match(r.body,/Посещения каталога/);
  assert.match(r.body,/Показы<\/dt><dd>19/);assert.match(r.body,/Клики<\/dt><dd>3/);
  assert.match(r.body,/Средняя позиция<\/dt><dd>6,6/);
  assert.match(r.body,/10\.12\.2026 — 16\.12\.2026/);
  assert.equal(r.body.replace(/<section><h2>Google Поиск[\s\S]*?<\/section>/,""),base.body);
});
test("invalid and duplicated periods never call Google; 1/90 map to labeled 7/30",async()=>{
  const calls=[];
  const readGoogle=async days=>{calls.push(days);return {state:"no_data"}};
  for(const days of ["8","7&days=30",""]){
    assert.equal((await googleMarketingResponse({actor:max,query:"days="+days,read:unavailable,readGoogle,clock})).statusCode,400);
  }
  assert.deepEqual(calls,[]);
  for(const d of [1,7,30,90])await googleMarketingResponse({actor:max,query:"days="+d,read:unavailable,readGoogle,clock});
  assert.deepEqual(calls,[7,7,30,30]);
});
test("no data, unavailable, not configured and confirmed zeros stay distinguishable; raw errors not exposed",async()=>{
  const opts={actor:anna,query,read:unavailable,clock};
  for(const [state,text] of [["not_configured","ещё не подключён"],["no_data","пока не вернул данные"],["unavailable","временно недоступны"]]){
    const r=await googleMarketingResponse({...opts,readGoogle:async()=>({state,metrics:null,raw:"private-token"})});
    assert.ok(r.body.includes(text));assert.doesNotMatch(r.body,/Показы<\/dt><dd>0|private-token/);
  }
  const denied=await googleMarketingResponse({...opts,readGoogle:async()=>({state:"unavailable",reason:"authorization_required",raw:"private-token"})});
  assert.match(denied.body,/обновить разрешение/);assert.doesNotMatch(denied.body,/private-token/);
  const zero=await googleMarketingResponse({...opts,readGoogle:async()=>({state:"ok",metrics:{impressions:0,clicks:0,ctr:0,position:null}})});
  assert.match(zero.body,/Показы<\/dt><dd>0/);assert.match(zero.body,/Средняя позиция<\/dt><dd>—/);
});
test("Google outage and invalid date/metric output cannot leak HTML or break Yandex",async()=>{
  const opts={actor:max,query,read:unavailable,clock};
  const failed=await googleMarketingResponse({...opts,readGoogle:async()=>{throw Error("private-token")}});
  assert.match(failed.body,/временно недоступны/);assert.doesNotMatch(failed.body,/private-token/);
  const bad=await googleMarketingResponse({...opts,readGoogle:async()=>({state:"ok",period:{startDate:"<script>bad</script>"},metrics:{impressions:"<script>bad</script>",ctr:NaN}})});
  assert.doesNotMatch(bad.body,/<script>bad/);
});
test("bounded per-period cache coalesces simultaneous calls and expires",async()=>{
  let now=clock().getTime(),calls=0,mode="ok";
  const cached=createCachedGoogleSummary({summary:async()=>{calls++;return {state:mode}}},()=>new Date(now));
  await Promise.all([cached(7),cached(7)]);assert.equal(calls,1);
  await cached(30);assert.equal(calls,2);
  now+=599999;await cached(7);assert.equal(calls,2);
  now+=2;mode="unavailable";await cached(7);assert.equal(calls,3);
  now+=59999;await cached(7);assert.equal(calls,3);
  now+=2;await cached(7);assert.equal(calls,4);
});
