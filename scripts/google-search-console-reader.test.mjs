import test from "node:test";
import assert from "node:assert/strict";
import {createGoogleSearchConsoleReader,searchConsolePeriod} from "./google-search-console-reader.mjs";
const creds={clientId:"test-client",clientSecret:"test-secret",refreshToken:"test-refresh"};
const clock=()=>new Date("2026-12-19T01:00:00Z");
const ok=value=>({ok:true,status:200,json:async()=>value});
const token={access_token:"test-access",token_type:"Bearer",expires_in:3600,
 scope:"https://www.googleapis.com/auth/webmasters.readonly"};
function fixture(responses, overrides={}) {
  const calls=[];
  const adapter=createGoogleSearchConsoleReader({...creds,clock,...overrides,fetcher:async(url,options)=>{
    calls.push({url,options});
    const response=responses.shift();
    if(response instanceof Error)throw response;
    return response;
  }});
  return {adapter,calls};
}
test("Pacific finalized dates, 7 and 30 days",()=>{
  assert.deepEqual(searchConsolePeriod(7,clock()),{startDate:"2026-12-09",endDate:"2026-12-15"});
  assert.deepEqual(searchConsolePeriod(30,clock()),{startDate:"2026-11-16",endDate:"2026-12-15"});
  assert.throws(()=>searchConsolePeriod(365,clock()),RangeError);
});
test("no credentials means no traffic and unknown metrics",async()=>{
  const {adapter,calls}=fixture([],{clientSecret:null});
  assert.equal((await adapter.summary()).state,"not_configured");
  assert.equal((await adapter.inspect()).state,"not_configured");
  assert.equal(calls.length,0);
});
test("refresh and aggregate metrics for exactly Flowera, no sensitive data returned; cached token",async()=>{
  const {adapter,calls}=fixture([ok(token),ok({rows:[{clicks:2,impressions:20,ctr:.1,position:8.4,extra:"private"}]}),
    ok({inspectionResult:{indexStatusResult:{verdict:"PASS",lastCrawlTime:"2026-12-17T01:00:00Z",raw:"private"}}})]);
  const summary=await adapter.summary();
  assert.deepEqual(summary.metrics,{clicks:2,impressions:20,ctr:.1,position:8.4});
  assert.equal((await adapter.inspect("123")).verdict,"PASS");
  assert.equal(calls.length,3);
  assert.equal(calls[0].url,"https://oauth2.googleapis.com/token");
  assert.equal(new URLSearchParams(calls[0].options.body).get("refresh_token"),"test-refresh");
  assert.ok(calls[1].url.includes(encodeURIComponent("https://rr1ckk.github.io/Flowera-max/")));
  const data=JSON.parse(calls[1].options.body);
  assert.equal(data.dataState,"final");assert.equal(data.dimensions,undefined);
  assert.equal(calls[1].options.headers.Authorization,"Bearer test-access");
  assert.equal(calls[2].url,"https://searchconsole.googleapis.com/v1/urlInspection/index:inspect");
  assert.equal(JSON.parse(calls[2].options.body).inspectionUrl,"https://rr1ckk.github.io/Flowera-max/bouquets/123/");
  for(const call of calls){assert.equal(call.options.redirect,"error");assert.equal(call.options.cache,"no-store")}
  assert.doesNotMatch(JSON.stringify(summary),/test-secret|test-refresh|test-access|private/);
});
test("no data is not a zero result; upstream errors are not no data",async()=>{
  const x=fixture([ok(token),ok({responseAggregationType:"byProperty"}),{ok:false,status:429},ok({rows:{}})]);
  let a=await x.adapter.summary();
  assert.equal(a.state,"no_data");assert.equal(a.metrics,null);
  a=await x.adapter.summary();assert.equal(a.state,"unavailable");assert.equal(a.reason,"rate_limited");
  a=await x.adapter.summary();assert.equal(a.state,"unavailable");assert.equal(a.reason,"invalid_response");
});
test("expired/revoked token or broad scope fail closed, no secrets returned",async()=>{
  const x=fixture([{ok:false,status:400}]);
  assert.equal((await x.adapter.summary()).reason,"authorization_required");
  const wide=fixture([ok({...token,scope:"https://www.googleapis.com/auth/webmasters"})]);
  assert.equal((await wide.adapter.summary()).reason,"scope_mismatch");assert.equal(wide.calls.length,1);
  const e=fixture([new Error("test-secret test-refresh")]);
  const r=await e.adapter.summary();
  assert.equal(r.state,"unavailable");assert.doesNotMatch(JSON.stringify(r),/test-secret|test-refresh/);
});
test("forbidden URL input never reaches API; unknown inspection status not claimed as indexed",async()=>{
  const x=fixture([ok(token),ok({inspectionResult:{indexStatusResult:{verdict:"VERDICT_UNSPECIFIED"}}})]);
  await assert.rejects(()=>x.adapter.inspect("../manager"),TypeError);
  await assert.rejects(()=>x.adapter.inspect("https://other.example/"),TypeError);
  assert.equal(x.calls.length,0);
  const r=await x.adapter.inspect();
  assert.equal(r.verdict,"VERDICT_UNSPECIFIED");assert.equal(r.lastCrawlTime,null);
});
test("concurrent requests share one token refresh",async()=>{
  const x=fixture([ok(token),ok({rows:[]}),ok({rows:[]})]);
  await Promise.all([x.adapter.summary(7),x.adapter.summary(30)]);
  assert.equal(x.calls.filter(c=>c.url.endsWith("/token")).length,1);
});
