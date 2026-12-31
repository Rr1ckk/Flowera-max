import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {digestOrder} from "../../scripts/order-service.mjs";
import {dispatch} from "./dispatch.mjs";
import {mobile} from "./mobile.mjs";
import {storage} from "./store.mjs";
const id=randomUUID(),number="FL-"+id.toUpperCase(),origin="https://d5d00000000000000000.abcdefgh.apigw.yandexcloud.net";
const meta={isolatedFolder:true,noProductionRoles:true,privateFunctions:true,noTriggers:true,
 logsDisabled:true,cleanupArmed:true,noPayloadRead:true,onlyPinnedBindings:true,
 senderNotRoutable:true,closedStorefront:true,currentOwnerBindings:true};
const env={APPROVED_PICKUP:number,FLOWERA_ORDER_OWNER_IDS:"2,1",FLOWERA_BOT_TOKEN:"fixture"};
const pins=["1","2"].map(s=>digestOrder(id+":"+s));
const calls=[];
let spent=false;
const db={spend:async()=>{if(spent)return false;spent=true;return true}};
const opts={meta,env,pins,id,db,deadline:Date.now()+60000,transport:async(url,o)=>{
 assert.ok(spent);
 assert.equal(JSON.parse(o.body).text,"ТЕСТ · Самовывоз · "+number);
 calls.push(url.searchParams.get("user_id"));
 return {ok:true,json:async()=>({message:{body:{mid:"fixture"}}})};
}};
for(const change of [{meta:{...meta,noPayloadRead:false}},{pins:[]},{env:{...env,FLOWERA_ORDER_OWNER_IDS:"1,2,3"}},
 {env:{...env,APPROVED_PICKUP:"wrong"}}])assert.equal(await dispatch({...opts,...change}),"closed");
assert.equal(await dispatch(opts),"acknowledged");
assert.equal(await dispatch(opts),"closed");
assert.deepEqual(calls,["1","2"]);
spent=false;
let tries=0;
assert.equal(await dispatch({...opts,transport:async()=>{tries++;throw Error()}}),"unknown");
assert.equal(tries,1);
assert.equal(await dispatch(opts),"closed");
const sql=[];
const sdk={TypedValues:{utf8:String},TypedData:{createNativeObjects:x=>x}};
const driver={tableClient:{withSessionRetry:fn=>fn({executeQuery:async(q,p,t)=>{
 assert.ok(t.beginTx.serializableReadWrite);
 assert.equal(p.$id,id);
 sql.push(q);return {resultSets:[[{id}]]}
}})}};
const store=storage(driver,sdk,id);
const api=mobile({enabled:true,origin,id,db:store});
for(const rawPath of ["/pickup","/review"]){
 const event={version:"2.0",rawPath,requestContext:{http:{method:"GET"}}};
 assert.match((await api(event)).body,/type="password"/);
 event.requestContext.http.method="POST";
 event.headers={origin,"content-type":"text/plain"};
 event.body="f".repeat(64);
 assert.equal((await api({...event,rawPath:"/api/orders"})).statusCode,403);
 assert.equal(JSON.parse((await api(event)).body).number,number);
}
await store.spend();
assert.equal(sql.length,3);
for(const q of sql){assert.match(q,/UPDATE pickup77/);assert.doesNotMatch(q,/flowera_|staff_/)}
