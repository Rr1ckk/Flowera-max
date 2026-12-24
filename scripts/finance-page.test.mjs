import test from "node:test";
import assert from "node:assert/strict";
import {createFinancePage} from "./finance-page.mjs";
import {normalizeDaily,periodMetrics} from "./finance-core.mjs";
const origin="https://cabinet.example.invalid",path="/cabinet/finance",session="a".repeat(64),today="2026-12-10";
const raw={date:today,cashSales:123450,note:"<script>alert(1)</script>"};
const record=normalizeDaily(raw,today);
function mock({entries=[],deny=false,conflict=false}={}){
 const calls=[];
 const store={list:async(s,period)=>{calls.push({kind:"list",s,period});if(deny)throw Object.assign(Error(),{code:"FORBIDDEN"});return {entries,summary:periodMetrics(entries.map(e=>e.record),{...period,today})}},
 save:async(s,r,o)=>{calls.push({kind:"save",s,r,o});if(deny||conflict)throw Object.assign(Error(),{code:deny?"FORBIDDEN":"CONFLICT"});return {record:r,version:o.expectedVersion+1}}};
 return {calls,handle:createFinancePage({store,origin,clock:()=>new Date("2026-12-10T08:00:00Z")})};
}
const get=(query="")=>new Request(origin+path+query);
const post=(fields,site=origin)=>new Request(origin+path,{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded","Origin":site},body:new URLSearchParams(fields)});
test("no anonymous or unauthorized finance form or records",async()=>{
 const {handle,calls}=mock({deny:true});
 const a=await handle(get(),null);assert.equal(a.status,401);assert.equal(calls.length,0);assert.doesNotMatch(await a.text(),/name="cashSales"/);
 const b=await handle(get(),session);assert.equal(b.status,403);assert.doesNotMatch(await b.text(),/name="cashSales"/);
 assert.equal((await handle(post({date:today,version:"0"}),session)).status,403);
});
test("renders date selection, editable partial data and escaped notes",async()=>{
 const {handle,calls}=mock({entries:[{record,version:2}]});
 const r=await handle(get(),session),body=await r.text();
 assert.equal(r.status,200);assert.equal(r.headers.get("cache-control"),"no-store");assert.match(r.headers.get("content-security-policy"),/default-src 'none'/);
 assert.match(body,/name="version" value="2"/);assert.match(body,/name="cashSales" value="1234,50"/);assert.match(body,/name="cardSales" value=""/);assert.match(body,/&lt;script&gt;alert\(1\)&lt;\/script&gt;/);assert.doesNotMatch(body,/<script>|aaaaaaaaaaaaaaaa/);
 assert.match(body,/Нет данных/);assert.match(body,/0 из 10 дней/);assert.deepEqual(calls[0].period,{from:"2026-12-01",to:today});
});
test("historical month reads entire month, future date is rejected",async()=>{
 const {handle,calls}=mock();
 assert.equal((await handle(get("?date=2026-06-10"),session)).status,200);
 assert.deepEqual(calls[0].period,{from:"2026-06-01",to:"2026-06-30"});
 assert.equal((await handle(get("?date=2026-12-11"),session)).status,400);assert.equal(calls.length,1);
});
test("partial save preserves blanks and explicit zeros, uses POST redirect",async()=>{
 const {handle,calls}=mock();
 const r=await handle(post({date:today,version:"2",cashSales:"1234,50",cardSales:"0",note:"Тест"}),session);
 assert.equal(r.status,303);assert.equal(r.headers.get("location"),path+"?date="+today+"&saved=1");
 assert.equal(calls[0].r.cashSales,123450);assert.equal(calls[0].r.cardSales,0);assert.equal(calls[0].r.transferSales,null);assert.equal(calls[0].r.salesComplete,false);assert.equal(calls[0].o.expectedVersion,2);
});
test("reject cross-site, duplicate fields and incomplete confirmation before write",async()=>{
 const {handle,calls}=mock();
 assert.equal((await handle(post({date:today,version:"0"},"https://other.invalid"),session)).status,403);
 assert.equal((await handle(post([["date",today],["version","0"],["cashSales","1"],["cashSales","2"]]),session)).status,400);
 assert.equal((await handle(post({date:today,version:"0",salesComplete:"1"}),session)).status,400);
 assert.equal((await handle(post({date:today,version:"0",actorId:"owner"}),session)).status,400);
 assert.equal(calls.length,0);
});
test("stale write shows conflict, not success",async()=>{
 const {handle}=mock({conflict:true});const r=await handle(post({date:today,version:"1"}),session);assert.equal(r.status,409);assert.match(await r.text(),/Запись уже изменена/);
});
test("storage failure does not expose exception or pretend success",async()=>{
 const handle=createFinancePage({origin,clock:()=>new Date("2026-12-10T08:00:00Z"),store:{list:async()=>{throw Error("private diagnostic")},save:async()=>{throw Error("private diagnostic")}}});
 for(const request of [get(),post({date:today,version:"0"})]){const r=await handle(request,session);assert.equal(r.status,503);assert.doesNotMatch(await r.text(),/private diagnostic|Данные сохранены/)}
});

test("plan explains elapsed calendar days and does not claim progress on incomplete sales",async()=>{
 const {handle}=mock({entries:[{record,version:2}]});
 const body=await (await handle(get(),session)).text();
 assert.match(body,/01\.12\.2026 — 10\.12\.2026/);
 assert.match(body,/План: 7\s000\s₽ × 10 календ\. дн\./);
 assert.match(body,/Выполнение плана за период:<\/strong> Не рассчитано/);
 assert.match(body,/Выполнение плана за день:<\/strong> Не рассчитано/);
 assert.ok(body.indexOf("План за период")<body.indexOf("Заполнить день"));
});
test("complete sales show both day and period progress",async()=>{
 const entries=Array.from({length:10},(_,i)=>({version:1,record:normalizeDaily({date:"2026-12-"+String(i+1).padStart(2,"0"),cashSales:840000,cardSales:0,transferSales:0,marketplaceSales:0,salesRefunds:0,salesComplete:true},today)}));
 const {handle}=mock({entries});
 const body=await (await handle(get(),session)).text();
 assert.match(body,/Выполнение плана за день:<\/strong> 120%/);
 assert.match(body,/Выполнение плана за период:<\/strong> 120%/);
});
