// Pass the extracted scripts directory from the exact rollback commit.
import {createRequire} from "node:module";
import {resolve} from "node:path";
import {randomUUID} from "node:crypto";
import assert from "node:assert/strict";
assert.ok(!process.env.YDB_ENDPOINT,"Refuse SDK discovery override in local tests");
const sdk = createRequire(import.meta.url)("ydb-sdk");
const {createOrderQuery,createYdbOrders} = await import(resolve(process.argv[2],"ydb-orders.mjs"));
const {createCatalogNoticeQueue} = await import(resolve(process.argv[2],"ydb-catalog-notices.mjs"));
const driver = new sdk.Driver({endpoint:"grpc://localhost:2136",database:"/local",
  authService:new sdk.AnonymousAuthService()});
try {
  assert.ok(await driver.ready(20000));
  const run = createOrderQuery(driver,sdk);
  const orders = createYdbOrders(run);
  const queue = createCatalogNoticeQueue(run);
  const held = await run("SELECT order_id FROM flowera_orders WHERE retry_count=5ul AND notified=false;");
  assert.ok(held.length>=2);
  for (const row of held) assert.ok(!await orders.claim(row.order_id));
  assert.ok(!await queue.claim("777"));
  const id = randomUUID();
  await run(`DECLARE $id AS Utf8;
    INSERT INTO flowera_orders (order_id,fingerprint,details,florist_details,total,status,created_at,updated_at,notified,notify_after)
    VALUES ($id,'test'u,'{}'u,'{}'u,1ul,'received'u,CurrentUtcTimestamp(),CurrentUtcTimestamp(),false,CurrentUtcTimestamp());`,{id});
  const claim = await orders.claim(id);
  assert.equal(claim.id,id);
  await orders.recordNotice({id,recipient:"777"});
  await orders.markNotified(claim);
  assert.ok(!await orders.claim(id));
  assert.equal((await orders.noticeReceipts(id)).length,1);
  await queue.enqueue({id,recipient:"777",text:"rollback"});
  await queue.complete(await queue.claim("777",id));
  assert.equal(await queue.claim("777",id),null);
  console.log("Rollback modules on migrated schema OK");
} finally { await driver.destroy(); }
