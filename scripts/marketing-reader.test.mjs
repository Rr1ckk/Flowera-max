import test from "node:test";
import assert from "node:assert/strict";
import {createMarketingReader,marketingPeriods} from "./marketing-reader.mjs";
const clock=()=>new Date("2026-12-10T21:30:00Z");
const token="synthetic-secret";
function fixture({fail=false,ambiguous=false,missing=false}={}){
 let calls=0;
 const fetcher=async(url,options)=>{
  calls++;assert.equal(url.origin,"https://api-metrika.yandex.net");assert.equal(options.headers.Authorization,"OAuth "+token);assert.equal(options.redirect,"error");
  if(fail)return new Response("secret response",{status:401});
  if(url.pathname.endsWith("/counters"))return Response.json({counters:[{source:"sprav",name:"Flowera",id:123},...(ambiguous?[{source:"sprav",name:"Flowera",id:999}]:[])]});
  if(url.pathname.endsWith("/goals"))return Response.json({goals:["make-call","make-route","site","vkontakte"].slice(0,missing?3:4).map((url,i)=>({id:i+1,conditions:[{url}]}))});
  assert.equal(url.pathname,"/stat/v1/data");
  const n=url.searchParams.get("metrics").split(",").length;
  return Response.json({totals:[8,4,2,0].slice(0,n),sampled:false,private:"never output"});
 };
 return {read:createMarketingReader({token,fetcher,clock}),calls:()=>calls};
}
test("local complete days and equal non-overlapping comparison",()=>{
 assert.deepEqual(marketingPeriods(7,clock()),{current:{from:"2026-12-04",to:"2026-12-10"},previous:{from:"2026-11-27",to:"2026-12-03"}});
 assert.throws(()=>marketingPeriods(8,clock()),{code:"BAD_REQUEST"});
});
test("fixed read-only requests, whitelisted totals, cache and concurrent deduplication",async()=>{
 const f=fixture();const [a,b]=await Promise.all([f.read(7),f.read(7)]);
 assert.deepEqual(a,b);assert.deepEqual(a.current.values,{phone:8,route:4,site:2,vk:0});
 assert.equal(f.calls(),4);assert.deepEqual(await f.read(7),a);assert.equal(f.calls(),4);
 assert.doesNotMatch(JSON.stringify(a),/synthetic-secret|never output/);
});
test("missing goal is unknown, not zero",async()=>{const a=await fixture({missing:true}).read(30);assert.equal(a.current.values.vk,null)});
test("auth error and ambiguous counter fail closed without leaking API response",async()=>{
 for(const opts of [{fail:true},{ambiguous:true}])await assert.rejects(fixture(opts).read(7),{code:"UNAVAILABLE",message:"UNAVAILABLE"});
});
