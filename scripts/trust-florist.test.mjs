import test from "node:test";
import assert from "node:assert/strict";
import {createOrderService} from "./order-service.mjs";
import {createYdbOrders} from "./ydb-orders.mjs";
const key="8adf7c90-0f31-4e48-8e94-0a7a9d20a100";
const input={key,items:[],trust:{budget:300000,mood:"soft"},method:"Самовывоз",phone:"+79000000000"};
test("florist choice requires enabled flag, valid budget and mood and no catalog items",async()=>{
 const store={find:async()=>null,createTrust:async()=>{throw Error("not called")}};
 await assert.rejects(createOrderService({catalog:{products:[]},store})(input),{code:"BAD_REQUEST"});
 const submit=createOrderService({catalog:{products:[]},store,trustFlorist:true});
 for(const bad of [{...input,trust:{budget:1,mood:"soft"}},{...input,trust:{budget:300000,mood:"unknown"}},{...input,trust:{budget:300000,mood:["soft"]}},{...input,items:[{id:"1",quantity:1,price:100000}]},{...input,method:"Доставка"}])await assert.rejects(submit(bad),{code:"BAD_REQUEST"});
});
test("custom request is separate and retry is idempotent; changed budget cannot reuse key",async()=>{
 let prior,writes=0;
 const store={find:async()=>prior,createTrust:async(data)=>{writes++;assert.deepEqual(data.trust,{budget:300000,mood:"Нежный"});assert.equal(data.total,300000);prior={order_id:data.key,fingerprint:data.fingerprint,status:"received",total:data.total};return prior;}};
 const submit=createOrderService({store,trustFlorist:true,loadCatalog:async()=>{throw Error("custom request must not load catalog")}});
 const first=await submit(input);assert.deepEqual(await submit(input),first);assert.equal(writes,1);
 await assert.rejects(submit({...input,trust:{budget:400000,mood:"soft"}}),{code:"KEY_CONFLICT"});
});
test("custom request does not change stock or expose contact information to florist",async()=>{
 let query;const store=createYdbOrders(async(sql,values)=>{query={sql,values};return []});
 await store.createTrust({key,fingerprint:"test",contact:{date:"",time:"",phone:input.phone},trust:{budget:300000,mood:"Нежный"},total:300000});
 assert.doesNotMatch(query.sql,/flowera_order_stock|flowera_order_lines/);
 assert.match(query.sql,/flowera_orders/);assert.match(query.sql,/p.n=0ul/);
 assert.equal(JSON.parse(query.values.floristDetails).contact.phone,undefined);
 assert.equal(JSON.parse(query.values.floristDetails).trust.budget,300000);
});
