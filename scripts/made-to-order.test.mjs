import test from "node:test";
import assert from "node:assert/strict";
import {createYdbOrders,requiresReadyStock} from "./ydb-orders.mjs";
import {createOrderService} from "./order-service.mjs";
const ready="9000000000000000001",control="99000000000000000001",ordinary="76848082";
const key="8adf7c90-0f31-4e48-8e94-0a7a9d20a100";
const product=id=>({productId:id,name:"Букет",floweraPrice:100,isActive:true,reviewStatus:"price_approved",floweraCategory:"Букеты",images:["https://example.invalid/a"]});
test("reserved ID namespaces remain stock limited",()=>{
 assert.equal(requiresReadyStock(ready),true);assert.equal(requiresReadyStock(control),true);assert.equal(requiresReadyStock(ordinary),false);
});
test("ordinary and ready items share receipt but reserve only ready stock",async()=>{
 let captured;
 const store=createYdbOrders(async(sql,values)=>{if(!sql.includes("INSERT INTO flowera_orders"))return [];captured={sql,values};return [{order_id:key,fingerprint:values.fingerprint,status:"received",total:values.total}];},{madeToOrder:true});
 const submit=createOrderService({store,catalog:{products:[product(ready),product(ordinary)]}});
 const receipt=await submit({key,method:"Самовывоз",phone:"+70000000000",items:[{id:ready,quantity:1,price:10000,reserve:false},{id:ordinary,quantity:2,price:10000,reserve:true}]});
 assert.equal(receipt.total,30000);
 const {values,sql}=captured;assert.equal(values.count,1);
 for(let i=0;i<2;i++)assert.equal(values["reserve"+i],values["product"+i]===ready?1:0);
 assert.equal(JSON.parse(values.details).items.length,2);
 assert.equal(JSON.parse(values.floristDetails).items.length,2);
 assert.match(sql,/WHERE r.reserve=1ul AND s.available>=r.quantity/);
 assert.match(sql,/WHERE stock.n=\$count AND prior.n=0ul/);
 assert.match(sql,/INSERT INTO flowera_order_lines[\s\S]*?CROSS JOIN \$stock AS s/);
});
test("ordinary-only request needs zero reservations; legacy mode still reserves all",async()=>{
 for(const madeToOrder of [true,false]){
 let values;
 const store=createYdbOrders(async(sql,v)=>{values=v;return [];},{madeToOrder});
 await store.create({key,fingerprint:"test",contact:{},items:[{id:ordinary,quantity:1,name:"Букет"}],total:100});
 assert.equal(values.count,madeToOrder?0:1);assert.equal(values.reserve0,madeToOrder?0:1);
 }
});
