import {workerOrders,workerCatalog} from "./notice-queues.mjs";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {createOrderQuery,createYdbOrders} from "./ydb-orders.mjs";
import {createCatalogNoticeQueue} from "./ydb-catalog-notices.mjs";
import {clockStore,executeTick} from "./notice-clock.mjs";
import {migrateClock} from "./migrate-notice-clock.mjs";
import {createMaxSender} from "./max-order-inbox.mjs";
import {processTick} from "./notice-worker.mjs";
import {randomUUID} from "node:crypto";

// Run after the two local YDB suites on a disposable container only.
assert.ok(!process.env.YDB_ENDPOINT,"Refuse SDK discovery override in local tests");
const sdk = createRequire(import.meta.url)("ydb-sdk");
const driver = new sdk.Driver({endpoint:"grpc://localhost:2136",database:"/local",
  authService:new sdk.AnonymousAuthService()});
try {
  assert.ok(await driver.ready(20000));
  const run = createOrderQuery(driver,sdk);
  await migrateClock(driver,run);
  const db = clockStore(run);
  const slot = Date.now()-3600000, first = {job:"max",slot}, next = {job:"max",slot:slot+1};
  const status = async()=> (await run("SELECT * FROM flowera_notice_clock WHERE job='max'u;"))[0];
  const starts = await Promise.all([db.start(first),db.start(first)]);
  assert.equal(starts.filter(Boolean).length,1);
  const before = await status();
  await migrateClock(driver,run);
  assert.deepEqual(await status(),before);
  assert.equal(await db.start(next),false);
  // Crash after acquiring the lease. Move only the synthetic deadline into the past.
  await run("UPDATE flowera_notice_clock SET busy_until=CurrentUtcTimestamp() WHERE job='max'u;");
  assert.equal(await db.start(first),false);
  assert.equal(await db.start(next),true);
  await db.finish(first,true);
  assert.equal((await status()).state,"running");
  await db.finish(next,true);
  const success = (await status()).last_success;
  assert.ok(success);
  assert.equal(await executeTick({job:"max",slot:slot+2},db,async()=>false),"failed");
  assert.deepEqual((await status()).last_success,success);

  const id = randomUUID(), params = {id};
  const queue = workerCatalog(run);
  const orders = workerOrders(run);
  await queue.enqueue({id,recipient:"777",text:"fiction"});
  await run(`DECLARE $id AS Utf8;
    INSERT INTO flowera_orders (order_id,fingerprint,details,florist_details,total,status,created_at,updated_at,notified,notify_after)
    VALUES ($id,'test'u,'{}'u,'{}'u,1ul,'received'u,CurrentUtcTimestamp(),CurrentUtcTimestamp(),false,CurrentUtcTimestamp());`,params);
  let calls = 0;
  const send = createMaxSender({token:"fake",fetchImpl:async()=>{
    calls++;
    if (calls%2) throw Error("lost response");
    return Response.json({message:{}});
  }});
  for (let i=1;i<=5;i++) {
    assert.ok(await orders.claim(id));
    const item = await queue.claim("777");
    assert.ok(item);
    await assert.rejects(send(777,item.text),e=>["NETWORK_ERROR","MISSING_RECEIPT"].includes(e.code));
    assert.equal(await queue.claim("777"),null);
    if (i<5) {
      await run("DECLARE $id AS Utf8; UPDATE flowera_orders SET notify_after=CurrentUtcTimestamp() WHERE order_id=$id;",params);
      await run("DECLARE $id AS Utf8; UPDATE flowera_catalog_notices SET notify_after=CurrentUtcTimestamp() WHERE notice_id=$id;",params);
    }
  }
  assert.equal(calls,5);
  assert.ok(!await orders.claim(id));
  assert.ok(!await queue.claim("777"));
  // Roll back to the original unbounded clients, retaining the migrated schema.
  assert.ok(!await createYdbOrders(run).claim(id));
  const old = createCatalogNoticeQueue(run);
  assert.ok(!await old.claim("777",id));
  const other = randomUUID();
  await old.enqueue({id:other,recipient:"777",text:"legacy"});
  await old.complete(await old.claim("777",other));
  assert.equal(await queue.claim("777"),null);
  // One owner confirms, the other loses the response after possible acceptance.
  const key = randomUUID();
  await run(`DECLARE $id AS Utf8;
    INSERT INTO flowera_orders (order_id,fingerprint,details,florist_details,total,status,created_at,updated_at,notified,notify_after)
    VALUES ($id,'test'u,'{}'u,'{}'u,1ul,'received'u,CurrentUtcTimestamp(),CurrentUtcTimestamp(),false,CurrentUtcTimestamp());`,{id:key});
  const env = {FLOWERA_BOT_TOKEN:"synthetic",FLOWERA_ORDER_OWNER_IDS:"11,22",CABINET_ORIGIN:"https://example.invalid"};
  const attempts = {"11":0,"22":0};
  const transport = async url=>{
    const recipient = new URL(url).searchParams.get("user_id");
    attempts[recipient]++;
    if (recipient==="22") throw Error("ack lost");
    return Response.json({message:{body:{mid:"synthetic"}}});
  };
  for (let i=1;i<=5;i++) {
    assert.equal(await processTick({job:"max",slot:slot+10+i},driver,sdk,env,transport),"failed");
    assert.deepEqual((await orders.noticeReceipts(key)).map(r=>r.recipient),["11"]);
    if (i<5) await run("DECLARE $id AS Utf8; UPDATE flowera_orders SET notify_after=CurrentUtcTimestamp() WHERE order_id=$id;",{id:key});
  }
  assert.equal(await processTick({job:"max",slot:slot+16},driver,sdk,env,transport),"ok");
  assert.deepEqual(attempts,{"11":1,"22":5});
  assert.equal((await run("DECLARE $id AS Utf8; SELECT notified FROM flowera_orders WHERE order_id=$id;",{id:key}))[0].notified,false);
  console.log("Clock, migration replay, expiry, retry limits and legacy clients OK");
} finally { await driver.destroy(); }
