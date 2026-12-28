import {createCloudOrders} from "./cloud-orders.mjs";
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

test("mixed control replay retries only the missing MAX receipt and never reserves twice", async () => {
  const workshop = "98000000000000000001";
  const receipts = [], attempts = [], writes = [];
  let row, notified = false;
  const store = createYdbOrders(async (sql, values) => {
    if (sql.includes("INSERT INTO flowera_orders")) {
      writes.push(values);
      row = {order_id:values.id, fingerprint:values.fingerprint, status:"received", total:values.total};
    }
    return row ? [row] : [];
  }, {madeToOrder:true});
  Object.assign(store, {
    limit: async () => true,
    claim: async () => row && !notified ? {id:row.order_id} : null,
    noticeReceipts: async () => receipts,
    recordNotice: async receipt => receipts.push(receipt),
    markNotified: async () => { notified = true; }
  });
  const origin = "https://store.example.invalid";
  const {route, deliver} = createCloudOrders({
    store, storefrontOrigin:origin, cabinetOrigin:"https://cabinet.example.invalid", rateSecret:"test",
    catalog:{products:[product(control), product(workshop)]},
    notifications:{owners:[1,2], florists:{}, async send(id, message) {
      attempts.push({id, message});
      if (id === 2 && attempts.length === 2) throw Error("temporary outage");
    }}
  });
  const submit = (quantity = 1) => route({
    rawPath:"/api/orders", headers:{origin, "content-type":"application/json"},
    requestContext:{http:{method:"POST", sourceIp:"192.0.2.42"}},
    body:JSON.stringify({key, method:"Самовывоз", phone:"+70000000000", items:[
      {id:control, quantity:1, price:10000}, {id:workshop, quantity, price:10000}
    ]})
  });
  const first = await submit();
  assert.equal(first.statusCode, 200);
  assert.equal(JSON.parse(first.body).total, 20000);
  assert.equal(notified, false);
  assert.deepEqual(receipts, [{id:key, recipient:"1"}]);
  assert.deepEqual(await submit(), first);
  assert.equal(notified, true);
  assert.equal(await deliver(), false);
  assert.deepEqual(await submit(), first);
  const conflict = await submit(2);
  assert.equal(conflict.statusCode, 409);
  assert.equal(JSON.parse(conflict.body).error, "KEY_CONFLICT");
  assert.equal(writes.length, 1);
  assert.equal(writes[0].count, 1);
  assert.deepEqual([0,1].filter(i => writes[0]["reserve"+i]).map(i => writes[0]["product"+i]), [control]);
  assert.deepEqual(attempts.map(a => a.id), [1,2,2]);
  for (const {message} of attempts) {
    assert.equal(message, "Новый заказ Flowera FL-" + key.toUpperCase() + "\nhttps://cabinet.example.invalid/cabinet/orders");
  }
});

test("missing florist routing leaves delivery pending without repeating owner notices", async () => {
  const receipts = [], sends = [];
  let florist, marked = false;
  const {deliver} = createCloudOrders({
    catalog:{products:[]}, cabinetOrigin:"https://cabinet.example.invalid",
    store:{
      claim:async () => ({id:key,employee:"test"}),
      noticeReceipts:async () => receipts,
      recordNotice:async receipt => receipts.push(receipt),
      markNotified:async () => {marked=true;}
    },
    notifications:{owners:[1,2],forFlorist:async () => florist,send:async id => sends.push(id)}
  });
  await assert.rejects(deliver(),/Pending delivery/);
  assert.equal(marked,false);
  florist = 3;
  assert.equal(await deliver(),true);
  assert.deepEqual(sends,[1,2,3]);
  assert.equal(marked,true);
});


test("pickup strips unrelated recipient and delivery address on the server, including replay", async () => {
  let row, saved, writes = 0;
  const store = {
    find: async () => row,
    create: async input => {
      saved = input; writes++;
      return row = {order_id:key, fingerprint:input.fingerprint, status:"received", total:input.total};
    }
  };
  const submit = createOrderService({store,catalog:{products:[product(ordinary)]}});
  const input = {key,method:"Самовывоз",phone:"+70000000000",customer:"Покупатель",items:[{id:ordinary,quantity:1,price:10000}],address:"Не нужен",recipient:"Другой человек",recipientphone:"+70000000001"};
  const first = await submit(input);
  assert.equal(saved.contact.address,"");
  assert.equal(saved.contact.recipient,"");
  assert.equal(saved.contact.recipientphone,"");
  assert.equal(saved.contact.customer,"Покупатель");
  assert.equal(saved.contact.phone,"+70000000000");
  assert.deepEqual(await submit({...input,address:"",recipient:"",recipientphone:""}),first);
  assert.equal(writes,1);
  await assert.rejects(submit({...input,customer:"Другое имя"}),{code:"KEY_CONFLICT"});
});

test("delivery still requires recipient phone and address and retains necessary delivery fields", async () => {
  let saved;
  const store={find:async()=>null,create:async input=>{saved=input;return {order_id:key,fingerprint:input.fingerprint,status:"received",total:input.total};}};
  const submit=createOrderService({store,catalog:{products:[product(ordinary)]}});
  const input={key,method:"Доставка",phone:"+70000000000",items:[{id:ordinary,quantity:1,price:10000}],address:"Тестовый адрес",recipient:"Получатель",recipientphone:"+70000000001"};
  await assert.rejects(submit({...input,recipientphone:""}),{code:"BAD_REQUEST"});
  await assert.rejects(submit({...input,address:""}),{code:"BAD_REQUEST"});
  await submit(input);
  assert.equal(saved.contact.address,input.address);
  assert.equal(saved.contact.recipient,input.recipient);
  assert.equal(saved.contact.recipientphone,input.recipientphone);
});

test("browser-only florist completes after both owner receipts, retrying just the missing one", async () => {
  const receipts = [], sends = [];
  let marked = false;
  const {deliver} = createCloudOrders({
    catalog:{products:[]}, cabinetOrigin:"https://cabinet.example.invalid",
    store:{
      claim:async () => marked ? null : {id:key,employee:"browser"},
      noticeReceipts:async () => receipts,
      recordNotice:async receipt => receipts.push(receipt),
      markNotified:async () => {marked=true;}
    },
    notifications:{owners:[1,2],forFlorist:async () => false,send:async id => {
      sends.push(id);
      if (id === 2 && sends.length === 2) throw Error("offline");
    }}
  });
  await assert.rejects(deliver(),/Pending delivery/);
  assert.equal(marked,false);
  assert.equal(await deliver(),true);
  assert.equal(await deliver(),false);
  assert.deepEqual(sends,[1,2,2]);
});


test("empty identity preserves legacy MAX delivery and retries only its missing receipt", async () => {
  const receipts = [], sends = [];
  let marked = false;
  const {deliver} = createCloudOrders({
    catalog:{products:[]}, cabinetOrigin:"https://cabinet.example.invalid",
    store:{
      claim:async () => marked ? null : {id:key,employee:"legacy"},
      noticeReceipts:async () => receipts,
      recordNotice:async receipt => receipts.push(receipt),
      markNotified:async () => {marked=true;}
    },
    notifications:{owners:[1,2],florists:{legacy:3},forFlorist:async () => false,send:async id => {
      sends.push(id);
      if (id === 3 && sends.length === 3) throw Error("offline");
    }}
  });
  await assert.rejects(deliver(),/Pending delivery/);
  assert.equal(marked,false);
  assert.equal(await deliver(),true);
  assert.equal(await deliver(),false);
  assert.deepEqual(sends,[1,2,3,3]);
});

test("ambiguous identity stays pending despite legacy fallback; verified identity takes priority", async () => {
  const receipts = [], sends = [];
  let route = null, marked = false;
  const {deliver} = createCloudOrders({
    catalog:{products:[]}, cabinetOrigin:"https://cabinet.example.invalid",
    store:{
      claim:async () => marked ? null : {id:key,employee:"legacy"},
      noticeReceipts:async () => receipts,
      recordNotice:async receipt => receipts.push(receipt),
      markNotified:async () => {marked=true;}
    },
    notifications:{owners:[1,2],florists:{legacy:3},forFlorist:async () => route,send:async id => sends.push(id)}
  });
  await assert.rejects(deliver(),/Pending delivery/);
  assert.equal(marked,false);
  assert.deepEqual(sends,[1,2]);
  route = 4;
  assert.equal(await deliver(),true);
  assert.deepEqual(sends,[1,2,4]);
});

test("closed order transition matrix: no replay, terminal reopen, or skipped state reaches YDB", async () => {
  const valid = {
    received:["confirmed","cancelled"],
    confirmed:["ready","cancelled"],
    ready:["courier","delivered","cancelled"],
    courier:["delivered","cancelled"]
  };
  const states = ["received","confirmed","ready","courier","delivered","completed","cancelled","unknown","__proto__","constructor",null];
  let calls = 0;
  const store = createYdbOrders(async () => { calls++; return [{n:1}]; });
  for (const from of states) for (const to of states) {
    const expected = Object.hasOwn(valid,from) && valid[from].includes(to);
    const before = calls;
    assert.equal(await store.transition({session:"synthetic",id:key,from,to}),expected,JSON.stringify({from,to}));
    assert.equal(calls-before,expected?1:0,"only legal transitions may reach the database");
  }
  assert.equal(await store.transition({session:"synthetic",id:key,from:["received"],to:"cancelled"}),false);
  assert.equal(calls,9);
});

test("stock return and authorization are tied to the same eligible status update", async () => {
  const calls = [];
  let eligible = 1;
  const store = createYdbOrders(async (sql, values) => { calls.push({sql,values}); return [{n:eligible}]; });
  const input = {session:"synthetic",id:key,from:"confirmed",to:"cancelled"};
  assert.equal(await store.transition(input),true);
  eligible = 0;
  assert.equal(await store.transition(input),false,"a stale state must report a conflict");
  assert.deepEqual(calls[0],calls[1]);
  const {sql,values} = calls[0];
  assert.deepEqual(values,input);
  assert.match(sql,/s\.expires_at>CurrentUtcTimestamp\(\)/);
  assert.match(sql,/a\.active=true AND a\.password_version=s\.password_version/);
  assert.match(sql,/o\.order_id=\$id AND o\.status=\$from/);
  assert.match(sql,/a\.id=o\.assigned_florist_id AND \$to IN \('confirmed'u,'ready'u\)/);
  assert.match(sql,/\$to!='courier'u OR JSON_VALUE\(CAST\(o\.details AS Json\), '\$\.contact\.method'\) = 'Доставка'u/);
  assert.match(sql,/\$to!='delivered'u OR \$from='courier'u OR JSON_VALUE\(CAST\(o\.details AS Json\), '\$\.contact\.method'\) = 'Самовывоз'u/);
  assert.match(sql,/UPDATE flowera_orders ON SELECT order_id,\$to AS status[\s\S]*?FROM \$eligible;/);
  assert.match(sql,/UPDATE flowera_order_stock ON[\s\S]*?COALESCE\(s\.flowwow_debt,0ul\)[\s\S]*?INNER JOIN \$eligible AS o ON l\.order_id=o\.order_id WHERE \$to='cancelled'u;/);
  assert.equal(await store.transition({...input,from:"cancelled"}),false);
  assert.equal(calls.length,2,"terminal replay must never execute a stock return");
});

test("cabinet rejects terminal replay and reports stale-state conflict", async () => {
  const origin="https://cabinet.example.invalid";
  const calls=[];
  const {route}=createCloudOrders({
    catalog:{products:[]},cabinetOrigin:origin,tokenOf:()=>"synthetic-token",
    staff:{session:async()=>({role:"owner",id:"synthetic-owner"})},
    store:{transition:async input=>{calls.push(input);return false;}}
  });
  const request=(from,to)=>route({
    rawPath:"/cabinet/orders",requestContext:{http:{method:"POST"}},
    headers:{origin,"content-type":"application/x-www-form-urlencoded"},
    body:new URLSearchParams({id:key,from,to}).toString()
  });
  for(const [from,to] of [["cancelled","cancelled"],["delivered","cancelled"],["received","ready"],["__proto__","cancelled"]]){
    assert.equal((await request(from,to)).statusCode,400);
  }
  assert.equal(calls.length,0);
  assert.equal((await request("confirmed","cancelled")).statusCode,409);
  assert.equal(calls.length,1);
});
