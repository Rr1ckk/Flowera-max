// Final test on the disposable CI database. No live sender in the PR 82 sandbox ZIP.
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {resolve} from "node:path";
import {createOrderQuery} from "./ydb-orders.mjs";

assert.ok(!process.env.YDB_ENDPOINT);
const require = createRequire(resolve(process.argv[2],"index.js"));
const sdk = require("ydb-sdk");
const local = () => ({endpoint:"grpc://localhost:2136",database:"/local",
  authService:new sdk.AnonymousAuthService()});
const folder="test0000000000000001", database="test0000000000000002";
class LocalDriver extends sdk.Driver {
  constructor(config) {
    assert.equal(config.database,"/ru-central1/"+folder+"/"+database);
    super(local());
  }
}
require.cache[require.resolve("ydb-sdk")].exports = {...sdk,Driver:LocalDriver};
assert.equal(require("ydb-sdk").Driver,LocalDriver);
globalThis.fetch = async()=>{ throw Error("No external HTTP allowed"); };
const {handler} = require("./index.js");
const triggers = {max:"test0000000000000004",catalog:"test0000000000000005"};
Object.assign(process.env,{MAX_TRIGGER_ID:triggers.max,CATALOG_TRIGGER_ID:triggers.catalog,
  TIMER_FOLDER_ID:folder,SANDBOX_MARKER:"synthetic-only",SIMULATION:"lost"});
const created_at = new Date().toISOString();
const invoke = async job => (await handler({messages:[{
  event_metadata:{event_type:"yandex.cloud.events.serverless.triggers.TimerMessage",
    folder_id:folder,created_at,event_id:"synthetic-"+job},
  details:{payload:job,trigger_id:triggers[job]}
}]},{token:{access_token:"synthetic"}})).body;

const driver = new sdk.Driver(local());
try {
  assert.ok(await driver.ready(8000));
  const run = createOrderQuery(driver,sdk);
  // Only test rows in /local. Start a fresh simulated window after the ZIP replay suite.
  await run("UPDATE flowera_notice_clock SET last_slot=0ul WHERE job IN ('max'u,'catalog'u);");
  await run(`INSERT INTO flowera_orders
    (order_id,fingerprint,details,florist_details,total,status,created_at,updated_at,notified,notify_after)
    VALUES ('synthetic-sandbox'u,'test'u,'{}'u,'{}'u,1ul,'received'u,
      CurrentUtcTimestamp(),CurrentUtcTimestamp(),false,CurrentUtcTimestamp());`);
  for (const job of ["max","catalog"]) {
    assert.equal(await invoke(job),"failed");
    assert.equal(await invoke(job),"skipped");
  }
  const receipts = async()=> (await run(`SELECT recipient FROM flowera_order_notice_receipts
    WHERE order_id='synthetic-sandbox'u;`)).map(row=>row.recipient).sort();
  assert.deepEqual(await receipts(),["11"]);
  const pending = async()=> (await run(`SELECT recipient FROM flowera_catalog_notices
    WHERE delivered=false AND recipient IN ('11'u,'22'u);`)).map(row=>row.recipient);
  assert.deepEqual(await pending(),["22"]);
  // Accelerate the next eligible slot and lease expiry for both synthetic queues.
  await run("UPDATE flowera_notice_clock SET last_slot=0ul WHERE job IN ('max'u,'catalog'u);");
  await run("UPDATE flowera_orders SET notify_after=CurrentUtcTimestamp() WHERE order_id='synthetic-sandbox'u;");
  await run("UPDATE flowera_catalog_notices SET notify_after=CurrentUtcTimestamp() WHERE recipient='22'u AND delivered=false;");
  process.env.SIMULATION="ack";
  for (const job of ["max","catalog"]) assert.equal(await invoke(job),"ok");
  assert.deepEqual(await receipts(),["11","22"]);
  assert.deepEqual(await pending(),[]);
  assert.equal((await run("SELECT notified FROM flowera_orders WHERE order_id='synthetic-sandbox'u;"))[0].notified,true);
  console.log("Sandbox ZIP and local YDB: partial acknowledgement, replay and recovery verified on both queues.");
} finally {
  await driver.destroy();
}
