// Offline, differential contract test. Both directories must be extracted from
// the pinned HUB archives by check-order-transition-hub-package.py.
// No database driver, network, real customer details or MAX API.
import test from "node:test";
import assert from "node:assert/strict";
import * as oldService from "./baseline-test/order-service.mjs";
import * as newService from "./package-test/order-service.mjs";
import * as oldDB from "./baseline-test/ydb-orders.mjs";
import * as newDB from "./package-test/ydb-orders.mjs";
import * as oldCloud from "./baseline-test/cloud-orders.mjs";
import * as newCloud from "./package-test/cloud-orders.mjs";

const versions = [
  {name:"baseline", service:oldService, db:oldDB, cloud:oldCloud},
  {name:"candidate", service:newService, db:newDB, cloud:newCloud}
];
const key="8adf7c90-0f31-4e48-8e94-0a7a9d20a100";
const newKey="8adf7c90-0f31-4e48-8e94-0a7a9d20a101";
const ready="9000000000000000001", ordinary="76848082";
const catalog=(price=100)=>({products:[ready,ordinary].map(id=>({
  productId:id,name:"Synthetic item",floweraPrice:price,isActive:true,
  reviewStatus:"price_approved",floweraCategory:"Букеты",images:["https://example.invalid/a"]
}))});
const order=(method)=>({key,method,phone:"+70000000000",customer:"Synthetic buyer",
  address:"Synthetic address",recipient:"Synthetic recipient",recipientphone:"+70000000001",
  items:[{id:ready,quantity:1,price:10000},{id:ordinary,quantity:2,price:10000}]});

function fixture() {
  const calls=[],writes=[],rows=new Map();
  const run=async(sql,values)=>{
    calls.push({sql,values});
    if(sql.includes("INSERT INTO flowera_orders")){
      assert.ok(!rows.has(values.id),"replay must not write an existing order");
      writes.push({sql,values});
      rows.set(values.id,{order_id:values.id,fingerprint:values.fingerprint,status:"received",total:values.total});
    } else assert.match(sql,/SELECT order_id,fingerprint,status,total FROM flowera_orders WHERE order_id=\$id/);
    return rows.has(values.id)?[rows.get(values.id)]:[];
  };
  return {run,calls,writes,rows};
}
function submit(v,f,price=100) {
  return v.service.createOrderService({catalog:catalog(price),store:v.db.createYdbOrders(f.run,{madeToOrder:true})});
}
for(const [first,second] of [versions,[...versions].reverse()]){
  for(const method of ["Самовывоз","Доставка"]){
    test(first.name+" → "+second.name+": "+method+" existing receipt, privacy, price and idempotency",async()=>{
      const f=fixture(), input=order(method);
      const original=await submit(first,f)(input);
      assert.equal(original.total,30000);
      assert.equal(f.writes.length,1);
      const values=f.writes[0].values;
      assert.equal(values.count,1);
      for(let i=0;i<2;i++)assert.equal(values["reserve"+i],values["product"+i]===ready?1:0);
      const details=JSON.parse(values.details);
      assert.equal(details.contact.address,method==="Доставка"?input.address:"");
      assert.equal(details.contact.recipientphone,method==="Доставка"?input.recipientphone:"");
      assert.equal(details.contact.recipient,method==="Доставка"?input.recipient:"");
      assert.deepEqual(Object.keys(JSON.parse(values.floristDetails).contact).sort(),["date","time"]);
      assert.deepEqual(await submit(second,f,200)({...input,items:[...input.items].reverse()}),original);
      f.rows.get(key).status="confirmed";
      assert.deepEqual(await submit(second,f,200)(input),{...original,status:"confirmed"});
      await assert.rejects(submit(second,f)({...input,customer:"Changed"}),{code:"KEY_CONFLICT"});
      await assert.rejects(submit(second,f,200)({...input,key:newKey}),{code:"PRICE_CHANGED"});
      assert.equal(f.writes.length,1);
      assert.deepEqual(await submit(first,f)(input),{...original,status:"confirmed"});
      // Independent fresh writes must have byte-identical persisted payload and SQL.
      const independent=fixture();
      assert.deepEqual(await submit(second,independent)(input),original);
      assert.deepEqual(independent.writes,f.writes);
    });
  }
  test(first.name+" → "+second.name+": pending notice receipts resume without repeating successful sends",async()=>{
    const receipts=[],sends=[];
    let marked=false;
    const store={claim:async()=>marked?null:{id:key,lease:"synthetic"},
      noticeReceipts:async()=>receipts, recordNotice:async receipt=>receipts.push(receipt),
      markNotified:async()=>{marked=true;}};
    const worker=v=>v.cloud.createCloudOrders({
      catalog:catalog(),cabinetOrigin:"https://cabinet.example.invalid",store,
      notifications:{owners:[1,2],florists:{},send:async id=>{
        sends.push(id);if(id===2&&sends.length===2)throw Error("synthetic outage");
      }}
    }).deliver;
    await assert.rejects(worker(first)(),/Pending delivery/);
    assert.deepEqual(receipts,[{id:key,recipient:"1"}]);
    assert.equal(marked,false);
    assert.equal(await worker(second)(),true);
    assert.equal(await worker(first)(),false);
    assert.deepEqual(sends,[1,2,2]);
    assert.equal(marked,true);
  });
}

test("active/history read contracts remain identical, including legacy completed status and role projection",async()=>{
  for(const history of [false,true]){
    const results=[];
    const row={order_id:key,status:history?"completed":"ready",details:"{}",total:30000};
    for(const v of versions){
      const calls=[];
      const db=v.db.createYdbOrders(async(sql,values)=>{calls.push({sql,values});return [row];});
      assert.deepEqual(await db.list("synthetic",{history,offset:25,limit:26}),[row]);
      results.push(calls);
    }
    assert.deepEqual(results[0],results[1]);
    assert.match(results[0][0].sql,/IF\(a.role='florist'u,o.florist_details,o.details\)/);
    assert.match(results[0][0].sql,/o.status IN \('delivered'u,'completed'u,'cancelled'u\)/);
  }
});

test("all nine valid status transitions retain the exact SQL and parameters; stale conflicts remain false",async()=>{
  const graph={received:["confirmed","cancelled"],confirmed:["ready","cancelled"],
    ready:["courier","delivered","cancelled"],courier:["delivered","cancelled"]};
  for(const [from,targets] of Object.entries(graph))for(const to of targets){
    const traces=[];
    for(const v of versions){
      const calls=[];
      let n=1;
      const db=v.db.createYdbOrders(async(sql,values)=>{calls.push({sql,values});return [{n}];});
      const args={session:"synthetic",id:key,from,to};
      assert.equal(await db.transition(args),true);
      n=0;assert.equal(await db.transition(args),false);
      assert.deepEqual(calls[0],calls[1]);
      traces.push(calls);
    }
    assert.deepEqual(traces[0],traces[1]);
    assert.match(traces[0][0].sql,/o.order_id=\$id AND o.status=\$from/);
    assert.match(traces[0][0].sql,/INNER JOIN \$eligible AS o ON l.order_id=o.order_id WHERE \$to='cancelled'u/);
  }
});

test("known rollback regression: baseline storage lacks terminal-state precheck; candidate blocks before SQL",async()=>{
  const calls=[0,0];
  const adapters=versions.map((v,i)=>v.db.createYdbOrders(async()=>{calls[i]++;return [{n:0}];}));
  const args={session:"synthetic",id:key,from:"cancelled",to:"cancelled"};
  for(const db of adapters)assert.equal(await db.transition(args),false);
  assert.deepEqual(calls,[1,0]);
});
