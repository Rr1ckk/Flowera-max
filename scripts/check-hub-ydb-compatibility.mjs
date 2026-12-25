// Isolated integration only. The endpoint and authentication are deliberately
// hardcoded; the test cannot select a production database from environment.
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {readFileSync} from "node:fs";
import {randomUUID} from "node:crypto";
import * as oldDB from "./baseline-test/ydb-orders.mjs";
import * as newDB from "./package-test/ydb-orders.mjs";
import * as oldService from "./baseline-test/order-service.mjs";
import * as newService from "./package-test/order-service.mjs";
import * as oldCloud from "./baseline-test/cloud-orders.mjs";
import * as newCloud from "./package-test/cloud-orders.mjs";
import * as oldStaff from "./baseline-test/ydb-staff.mjs";
import * as newStaff from "./package-test/ydb-staff.mjs";
const sdk=createRequire(import.meta.url)("ydb-sdk");
const driver=new sdk.Driver({endpoint:"grpc://localhost:2136",database:"/local",authService:new sdk.AnonymousAuthService()});
const ready="9000000000000000001", ordinary="76848082";
const session="a".repeat(64), florist="b".repeat(64);
const products=[ready,ordinary].map(id=>({productId:id,name:"Synthetic bouquet",floweraPrice:100,
  isActive:true,reviewStatus:"price_approved",floweraCategory:"Букеты",images:["https://example.invalid/a"]}));
const catalog={products};
const input=(method)=>({key:randomUUID(),method,phone:"+70000000000",address:"Synthetic address",
  customer:"Synthetic buyer",recipient:"Synthetic recipient",recipientphone:"+70000000001",
  items:[{id:ready,quantity:1,price:10000},{id:ordinary,quantity:2,price:10000}]});
let stage="ready";
try {
  assert.ok(await driver.ready(60000));
  const run=oldDB.createOrderQuery(driver,sdk);
  const versions=[{db:oldDB,service:oldService,cloud:oldCloud,staff:oldStaff},
                  {db:newDB,service:newService,cloud:newCloud,staff:newStaff}];
  const version=i=>{
    const v=versions[i],query=v.db.createOrderQuery(driver,sdk);
    const store=v.db.createYdbOrders(query,{madeToOrder:true});
    const staff=v.staff.createYdbStaff({run:query,attempt:async()=>true});
    return {...v,store,staff,submit:v.service.createOrderService({catalog,store})};
  };
  stage="local schema";
  // Seven order tables, exact historical migration sources. Staff fixtures
  // intentionally use the minimal schema from the historical integration test.
  const schema=["flowera-orders.yql","flowera-orders-launch.yql"].map(name=>
    readFileSync(new URL("./hub-release/deploy/"+name,import.meta.url),"utf8")).join("\n")+`
CREATE TABLE staff_accounts (employee_id Utf8 NOT NULL, name Utf8, active Bool, role Utf8, password_version Uint64, login Utf8, password_hash Utf8, version Uint64, max_id Utf8, PRIMARY KEY(employee_id));
CREATE TABLE staff_sessions (session_hash Utf8 NOT NULL, employee_id Utf8, expires_at Timestamp, auth_method Utf8, password_version Uint64, PRIMARY KEY(session_hash));
CREATE TABLE staff_identities (identity_key Utf8 NOT NULL, employee_id Utf8, PRIMARY KEY(identity_key));
CREATE TABLE staff_audit (event_id Utf8 NOT NULL, actor_id Utf8, employee_id Utf8, action Utf8, created_at Timestamp, detail Json, PRIMARY KEY(event_id));`;
  for(const ddl of schema.split(";").map(s=>s.trim()).filter(Boolean)){
    await driver.queryClient.do({fn:async s=>{const r=await s.execute({text:ddl+";"});await r.opFinished;}});
  }
  const expected={flowera_orders:["order_id"],flowera_order_stock:["product_id"],
    flowera_order_lines:["order_id","product_id"],flowera_order_duty:["slot"],
    flowera_order_notice_receipts:["order_id","recipient"],flowera_order_rate:["bucket"],
    flowera_order_flowwow_sales:["sale_id","product_id"]};
  async function schemaContract(){
    return driver.tableClient.withSession(async s=>{
      const result={};
      for(const [name,keys] of Object.entries(expected)){
        const d=await s.describeTable(name);
        assert.deepEqual(d.primaryKey,keys);
        result[name]={keys:d.primaryKey,columns:d.columns.map(c=>c.name).sort(),indexes:(d.indexes??[]).map(i=>i.name).sort()};
      }
      assert.ok(result.flowera_order_stock.columns.includes("flowwow_debt"));
      assert.deepEqual(result.flowera_orders.indexes,["notification_queue","order_queue"]);
      return result;
    });
  }
  const initialSchema=await schemaContract();
  console.log("Historical seven-table schema created and described in disposable local YDB.");
  stage="synthetic owners and stock";
  await run("DECLARE $ready AS Utf8; UPSERT INTO flowera_order_stock (product_id,available) VALUES ($ready,2ul);",{ready});
  await run("UPSERT INTO staff_accounts (employee_id,name,active,role,password_version) VALUES ('owner'u,'Synthetic owner'u,true,'owner'u,1ul),('test-florist'u,'Synthetic florist'u,true,'florist'u,1ul);");
  await run(`DECLARE $session AS Utf8; DECLARE $florist AS Utf8;
    UPSERT INTO staff_sessions (session_hash,employee_id,expires_at,auth_method,password_version)
    VALUES ($session,'owner'u,CurrentUtcTimestamp()+Interval('PT1H'),'password'u,1ul),
    ($florist,'test-florist'u,CurrentUtcTimestamp()+Interval('PT1H'),'password'u,1ul);`,{session,florist});
  await run("UPSERT INTO staff_identities (identity_key,employee_id) VALUES ('notice:max:3'u,'test-florist'u);");
  for(let i=0;i<2;i++){
    const v=version(i);
    assert.equal((await v.staff.session(session)).role,"owner");
    assert.equal((await v.staff.session(florist)).role,"florist");
    assert.equal(await v.staff.floristRecipient("test-florist"),3);
  }
  assert.equal(await version(0).store.changeDuty({session,employee:"test-florist",action:"open"}),true);
  const stock=async()=>Number((await run("DECLARE $ready AS Utf8; SELECT available FROM flowera_order_stock WHERE product_id=$ready;",{ready}))[0].available);
  const lines=async(id)=>run("DECLARE $id AS Utf8; SELECT product_id,quantity FROM flowera_order_lines WHERE order_id=$id;",{id});
  const rows=async(v,id,history=false,actor=session)=>(await v.store.list(actor,{history})).find(r=>r.order_id===id);
  stage="baseline to candidate: concurrent duplicate and cancellation";
  const first=input("Самовывоз");
  const pair=await Promise.all([version(0).submit(first),version(1).submit(first)]);
  assert.deepEqual(pair[0],pair[1]);
  assert.equal(pair[0].total,30000);
  assert.equal(await stock(),1);
  assert.deepEqual((await lines(first.key)).map(r=>[r.product_id,Number(r.quantity)]),[[ready,1]]);
  const b=version(0), c=version(1);
  assert.equal(JSON.parse((await rows(c,first.key)).details).contact.address,"");
  assert.equal(JSON.parse((await rows(c,first.key)).details).contact.recipientphone,"");
  assert.deepEqual(Object.keys(JSON.parse((await rows(b,first.key,false,florist)).details).contact).sort(),["date","time"]);
  assert.equal(await c.store.transition({session:florist,id:first.key,from:"received",to:"cancelled"}),false);
  assert.equal(await b.store.transition({session:florist,id:first.key,from:"received",to:"confirmed"}),true);
  const cancellation={session,id:first.key,from:"confirmed",to:"cancelled"};
  const outcomes=await Promise.all([version(1).store.transition(cancellation),version(1).store.transition(cancellation)]);
  assert.deepEqual(outcomes.sort(),[false,true]);
  assert.equal(await version(1).store.transition({...cancellation,from:"cancelled"}),false);
  assert.equal(await stock(),2);
  assert.equal((await version(0).submit(first)).status,"cancelled");
  assert.equal((await rows(version(0),first.key,true)).status,"cancelled");
  console.log("Concurrent duplicate used one reservation; cancelled once and old version reads preserved history.");
  stage="candidate to baseline: delivery, queue and return";
  const second=input("Доставка"), receipt=await version(1).submit(second);
  assert.deepEqual(await version(0).submit(second),receipt);
  assert.equal(await stock(),1);
  assert.equal(JSON.parse((await rows(version(0),second.key)).details).contact.address,second.address);
  assert.equal(JSON.parse((await rows(version(1),second.key,false,florist)).details).contact.address,undefined);
  const attempts=[];let fail=true;
  const worker=i=>{
    const v=version(i);
    return v.cloud.createCloudOrders({store:v.store,staff:v.staff,catalog,
      cabinetOrigin:"https://cabinet.example.invalid",
      notifications:{owners:[1,2],florists:{},forFlorist:id=>v.staff.floristRecipient(id),
        send:async(id,message)=>{assert.ok(message.includes(receipt.number));assert.ok(!message.includes(second.phone));
          attempts.push(id);if(id===2&&fail)throw Error("synthetic delivery outage");}}
    }).deliver;
  };
  await assert.rejects(worker(1)(second.key),/Pending delivery/);
  assert.deepEqual((await version(0).store.noticeReceipts(second.key)).map(r=>r.recipient).sort(),["1","3"]);
  // Release the two-minute lease only on this disposable fixture.
  await run("DECLARE $id AS Utf8; UPDATE flowera_orders SET notify_after=CurrentUtcTimestamp() WHERE order_id=$id;",{id:second.key});
  fail=false;
  assert.equal(await worker(0)(second.key),true);
  assert.equal(await worker(1)(second.key),false);
  assert.deepEqual(attempts.sort(),[1,2,2,3]);
  assert.equal((await rows(version(1),second.key)).notified,true);
  for(const [i,from,to,actor] of [[0,"received","confirmed",florist],[1,"confirmed","ready",florist],
    [0,"ready","courier",session],[1,"courier","delivered",session]]){
    assert.equal(await version(i).store.transition({session:actor,id:second.key,from,to}),true);
  }
  assert.equal(await stock(),1);
  for(let i=0;i<2;i++){
    const history=await version(i).store.list(session,{history:true});
    assert.deepEqual(history.map(r=>r.status).sort(),["cancelled","delivered"]);
    assert.equal((await version(i).store.list(session)).length,0);
    assert.equal((await version(i).submit(second)).status,"delivered");
  }
  assert.deepEqual(await schemaContract(),initialSchema);
  console.log("Both versions completed delivery and resumed durable notification receipts; history, reserve and schema preserved.");
  console.log("Isolated YDB integration passed; no production endpoint, accounts, API sends, deployment or cloud access.");
} catch(error) {
  // Synthetic only, but never dump connection strings or arbitrary driver errors.
  console.error("Isolated integration failed at "+stage+" ("+(sdk.StatusCode[error.constructor?.status]??error.code??"ASSERTION_OR_UNKNOWN")+")");
  if(error.code==="ERR_ASSERTION") console.error(error.stack?.split("\n").filter(l=>l.includes("check-hub-ydb-compatibility")).slice(0,2).join("\n"));
  process.exitCode=1;
} finally {
  await driver.destroy();
}
