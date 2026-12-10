import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {createRequire} from "node:module";
import {readFileSync} from "node:fs";
import {createOrderQuery, createYdbOrders} from "./ydb-orders.mjs";
import {createYdbStaff} from "./ydb-staff.mjs";
import {createCloudOrders} from "./cloud-orders.mjs";

// This script creates tables and a synthetic employee. It only targets local YDB.
const require = createRequire(import.meta.url);
const sdk = require("ydb-sdk");
const {Driver, AnonymousAuthService} = sdk;
const driver = new Driver({endpoint:"grpc://localhost:2136", database:"/local", authService:new AnonymousAuthService()});
assert.ok(await driver.ready(20000));
const run = createOrderQuery(driver, sdk);
const query = (sql, params) => run(sql, params).catch(error => {console.error(error.issues ?? error); throw error;});
try {
  const schema = readFileSync(new URL("../deploy/flowera-orders.yql", import.meta.url), "utf8") + `
CREATE TABLE staff_accounts (employee_id Utf8, name Utf8, active Bool, role Utf8, password_version Uint64, PRIMARY KEY(employee_id));
CREATE TABLE staff_sessions (session_hash Utf8, employee_id Utf8, expires_at Timestamp, auth_method Utf8, password_version Uint64, PRIMARY KEY(session_hash));`;
  for (const ddl of schema.split(";").map(sql => sql.trim()).filter(Boolean)) {
    await driver.queryClient.do({fn: async session => {
      const result = await session.execute({text: ddl + ";"});
      await result.opFinished;
    }});
  }
  const {digestOrder} = await import("./order-service.mjs");
  const staffToken = "a".repeat(43), managerToken = "b".repeat(43);
  const session = digestOrder(staffToken), managerSession = digestOrder(managerToken);
  await query("UPSERT INTO flowera_order_stock (product_id,available) VALUES ('42'u,2ul);");
  await query("UPSERT INTO staff_accounts (employee_id,name,active,role,password_version) VALUES ('test-florist'u,'Тестовый флорист'u,true,'florist'u,1ul),('test-manager'u,'Тестовый менеджер'u,true,'manager'u,1ul);");
  await query(`DECLARE $session AS Utf8; DECLARE $managerSession AS Utf8;
    UPSERT INTO staff_sessions (session_hash,employee_id,expires_at,auth_method,password_version)
    VALUES ($session,'test-florist'u,CurrentUtcTimestamp()+Interval('PT1H'),'password'u,1ul),
    ($managerSession,'test-manager'u,CurrentUtcTimestamp()+Interval('PT1H'),'password'u,1ul);`, {session,managerSession});
  const store = createYdbOrders(query);
  const cabinet = "https://cabinet.example.invalid", shop = "https://shop.example.invalid";
  let fail = true;
  const notifications = [];
  const api = createCloudOrders({
    store,
    staff:createYdbStaff({run:query, attempt:async () => true}),
    storefrontOrigin:shop, cabinetOrigin:cabinet,
    tokenOf:event => event.cookies?.[0],
    notify:async text => {if (fail) throw Error("synthetic delivery error"); notifications.push(text)},
    catalog:{products:[{productId:"42",name:"Тестовый букет",floweraPrice:1234,isActive:true,
      reviewStatus:"price_approved",floweraCategory:"Букеты",images:["https://image.example.invalid/test"]}]}
  });
  function event(rawPath, method, headers, body, token) {
    return {version:"2.0", rawPath, requestContext:{http:{method}}, headers, body, cookies:token ? [token] : []};
  }
  const post = input => api.route(event("/api/orders","POST",{origin:shop,"content-type":"application/json"},JSON.stringify(input)));
  const order = {key:randomUUID(), items:[{id:"42",quantity:1,price:123400}], phone:"+7 000 000-00-00", method:"Самовывоз", comment:"<script>test</script>"};
  assert.equal((await api.route(event("/api/orders","OPTIONS",{origin:shop}))).statusCode, 204);
  assert.equal((await post({...order,method:"Доставка"})).statusCode, 400);
  const price = await post({...order,items:[{...order.items[0],price:100}]});
  assert.equal(JSON.parse(price.body).error,"PRICE_CHANGED");
  const duplicates = await Promise.all([post(order), post(order)]);
  const receipt = JSON.parse(duplicates[0].body);
  assert.equal(duplicates[0].statusCode, 200, duplicates[0].body);
  assert.equal(duplicates[1].statusCode, 200, duplicates[1].body);
  assert.equal(JSON.parse(duplicates[1].body).number, receipt.number);
  assert.equal(receipt.status,"received");
  assert.equal(receipt.total,123400);
  assert.equal(JSON.parse((await post({...order,comment:"changed"})).body).error,"KEY_CONFLICT");
  const lastItem = await Promise.all([post({...order,key:randomUUID()}),post({...order,key:randomUUID()})]);
  assert.deepEqual(lastItem.map(result => result.statusCode).sort(),[200,409]);
  assert.equal(notifications.length,0);
  await query("UPDATE flowera_orders SET notify_after=CurrentUtcTimestamp();");
  fail = false;
  assert.equal(await api.deliver(),true);
  assert.equal(await api.deliver(),true);
  assert.equal(await api.deliver(),false);
  assert.ok(notifications.some(text => text.includes(receipt.number)));
  assert.ok(notifications.every(text => !text.includes(order.phone)));
  const openCabinet = token => api.route(event("/cabinet/orders","GET",{},undefined,token));
  assert.equal((await openCabinet()).statusCode,303);
  const list = await openCabinet(managerToken);
  assert.match(list.body,/Тестовый букет/);
  assert.match(list.body,/&lt;script&gt;test&lt;\/script&gt;/);
  assert.match(list.body,/Оплата после подтверждения/);
  assert.doesNotMatch((await openCabinet(staffToken)).body,/Тестовый букет/);
  const assign = await api.route(event("/cabinet/orders","POST",
    {origin:cabinet,"content-type":"application/x-www-form-urlencoded"},
    new URLSearchParams({id:order.key,florist:"test-florist"}).toString(),managerToken));
  assert.equal(assign.statusCode,303);
  const assigned = await openCabinet(staffToken);
  assert.match(assigned.body,/Тестовый букет/);
  assert.doesNotMatch(assigned.body,/0000000000|&lt;script&gt;test/);
  const update = (from,to,token=staffToken) => api.route(event("/cabinet/orders","POST",
    {origin:cabinet,"content-type":"application/x-www-form-urlencoded"},
    new URLSearchParams({id:order.key,from,to}).toString(),token));
  assert.equal((await update("received","completed")).statusCode,400);
  assert.equal((await update("received","confirmed")).statusCode,303);
  assert.equal((await update("received","confirmed")).statusCode,409);
  assert.match((await openCabinet(managerToken)).body,/согласуйте оплату/);
  assert.equal((await update("confirmed","cancelled",managerToken)).statusCode,303);
  assert.equal((await post({...order,key:randomUUID()})).statusCode,200);
  assert.equal((await query("SELECT * FROM flowera_orders;")).length,3);
  console.log("YDB integration passed with synthetic orders.");
} finally {
  await driver.destroy();
}
