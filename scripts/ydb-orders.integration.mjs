import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {createRequire} from "node:module";
import {readFileSync} from "node:fs";
import {createOrderQuery, createYdbOrders} from "./ydb-orders.mjs";
import {createYdbStaff} from "./ydb-staff.mjs";
import {createYdbFinance, financeSchema} from "./ydb-finance.mjs";
import {cityDay} from "./finance-core.mjs";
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
  const schema = ["flowera-orders.yql","flowera-orders-launch.yql"].map(name => readFileSync(new URL("../deploy/" + name, import.meta.url), "utf8")).join("\n") + `
CREATE TABLE staff_accounts (employee_id Utf8 NOT NULL, name Utf8, active Bool, role Utf8, password_version Uint64, login Utf8, password_hash Utf8, version Uint64, max_id Utf8, PRIMARY KEY(employee_id));
CREATE TABLE staff_sessions (session_hash Utf8 NOT NULL, employee_id Utf8, expires_at Timestamp, auth_method Utf8, password_version Uint64, PRIMARY KEY(session_hash));
CREATE TABLE staff_identities (identity_key Utf8 NOT NULL, employee_id Utf8, PRIMARY KEY(identity_key));
CREATE TABLE staff_audit (event_id Utf8 NOT NULL, actor_id Utf8, employee_id Utf8, action Utf8, created_at Timestamp, detail Json, PRIMARY KEY(event_id));
${financeSchema.join("\n")}`;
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
  const ownerSession = "c".repeat(64);
  await query("UPSERT INTO staff_accounts (employee_id,name,active,role,password_version) VALUES ('owner'u,'Fixture owner'u,true,'owner'u,1ul);");
  await query("DECLARE $session AS Utf8; UPSERT INTO staff_sessions (session_hash,employee_id,expires_at,auth_method,password_version) VALUES ($session,'owner'u,CurrentUtcTimestamp()+Interval('PT1H'),'password'u,1ul);", {session:ownerSession});
  const staff = createYdbStaff({run:query, attempt:async () => true});
  const founderPassword = "Synthetic password 123";
  let setupToken;
  await staff.provisionFounder(async token => {setupToken = token;});
  await assert.rejects(staff.login("anna",founderPassword),{code:"UNAUTHORIZED"});
  await assert.rejects(staff.activateFounder(setupToken.slice(0,-1)+"!",founderPassword),{code:"BAD_REQUEST"});
  await staff.activateFounder(setupToken,founderPassword);
  await assert.rejects(staff.activateFounder(setupToken,founderPassword),{code:"FORBIDDEN"});
  const founderSession = digestOrder((await staff.login("anna",founderPassword)).token);
  assert.deepEqual(await staff.session(founderSession),{id:"founder",name:"Анна",role:"owner",active:true});
  assert.equal((await staff.session(ownerSession)).id,"owner");
  const finance = createYdbFinance({run:createOrderQuery(driver,sdk,{allResults:true})});
  const day = cityDay(new Date());
  assert.equal((await finance.save(founderSession,{date:day},{expectedVersion:0})).version,1);
  assert.equal((await finance.list(ownerSession,{from:day,to:day})).entries.length,1);
  await assert.rejects(finance.list(session,{from:day,to:day}),{code:"FORBIDDEN"});
  const month=day.slice(0,7);
  assert.equal((await finance.list(ownerSession,{from:day,to:day})).plan.target,700000);
  await assert.rejects(finance.savePlan(managerSession,{month,target:850000,expectedVersion:0}),{code:"FORBIDDEN"});
  assert.equal((await finance.savePlan(founderSession,{month,target:850000,expectedVersion:0})).version,1);
  assert.equal((await finance.list(ownerSession,{from:day,to:day})).summary.plan,850000);
  await assert.rejects(finance.savePlan(ownerSession,{month,target:900000,expectedVersion:0}),{code:"CONFLICT"});
  assert.equal((await finance.savePlan(ownerSession,{month,target:900000,expectedVersion:1})).version,2);
  assert.equal((await finance.list(founderSession,{from:day,to:day})).plan.target,900000);
  await assert.rejects(staff.linkFlorist(managerSession,{id:"test-florist",maxId:"3"}),{code:"FORBIDDEN"});
  await staff.linkFlorist(founderSession,{id:"test-florist",maxId:"4"});
  await staff.linkFlorist(ownerSession,{id:"test-florist",maxId:"3"});
  assert.equal(await staff.floristRecipient("test-florist"),3);
  console.log("Independent founder and primary owner sessions, finance policy and private florist routing verified.");
  const store = createYdbOrders(query);
  const cabinet = "https://cabinet.example.invalid", shop = "https://shop.example.invalid";
  let fail = true;
  const deliveredTo = [];
  const notifications = [];
  const api = createCloudOrders({
    store,
    staff,
    storefrontOrigin:shop, cabinetOrigin:cabinet,
    tokenOf:event => event.cookies?.[0],
    rateSecret:"synthetic-local-only-order-rate-secret",
    notifications:{owners:[1,2],florists:{},forFlorist:id=>staff.floristRecipient(id),send:async (id,text) => {
      if (fail && id === 2) throw Error("synthetic delivery error");
      deliveredTo.push(id);notifications.push(text);
    }},
    catalog:{products:[{productId:"42",name:"Тестовый букет",floweraPrice:1234,isActive:true,
      reviewStatus:"price_approved",floweraCategory:"Букеты",images:["https://image.example.invalid/test"]}]}
  });
  function event(rawPath, method, headers, body, token, sourceIp = "192.0.2.1") {
    return {version:"2.0", rawPath, requestContext:{http:{method,sourceIp}}, headers, body, cookies:token ? [token] : []};
  }
  let ip=1;
  const post = (input, sourceIp="192.0.2." + ip++) => api.route(event("/api/orders","POST",{origin:shop,"content-type":"application/json","x-forwarded-for":"203.0.113.9"},JSON.stringify(input),undefined,sourceIp));
  const cabinetPost = (body, token) => api.route(event("/cabinet/orders","POST",
    {origin:cabinet,"content-type":"application/x-www-form-urlencoded"},new URLSearchParams(body).toString(),token));
  assert.equal((await cabinetPost({duty:"open",employee:"test-florist",shift:""},staffToken)).statusCode,303);
  assert.equal((await cabinetPost({duty:"open",employee:"test-florist",shift:""},staffToken)).statusCode,409);
  const order = {key:randomUUID(), items:[{id:"42",quantity:1,price:123400}], phone:"+7 000 000-00-00", method:"Самовывоз", comment:"<script>test</script>"};
  assert.equal((await api.route(event("/api/orders","OPTIONS",{origin:shop}))).statusCode, 204);
  assert.equal((await post({...order,method:"Доставка",address:"Вымышленный адрес"})).statusCode, 400);
  const price = await post({...order,items:[{...order.items[0],price:100}]});
  assert.equal(JSON.parse(price.body).error,"PRICE_CHANGED");
  const duplicates = await Promise.all([post(order), post(order)]);
  const receipt = JSON.parse(duplicates[0].body);
  assert.equal(duplicates[0].statusCode, 200, duplicates[0].body);
  assert.equal(duplicates[1].statusCode, 200, duplicates[1].body);
  assert.equal(JSON.parse(duplicates[1].body).number, receipt.number);
  assert.equal(receipt.status,"received");
  assert.equal(receipt.total,123400);
  assert.equal(Number((await query("SELECT available FROM flowera_order_stock WHERE product_id='42'u;"))[0].available),1);
  assert.equal(Number((await query("DECLARE $id AS Utf8; SELECT quantity FROM flowera_order_lines WHERE order_id=$id;", {id:order.key}))[0].quantity),1);
  assert.deepEqual((await store.noticeReceipts(order.key)).map(row => row.recipient).sort(),["1","3"]);
  assert.equal((await query("DECLARE $id AS Utf8; SELECT notified FROM flowera_orders WHERE order_id=$id;", {id:order.key}))[0].notified,false);
  console.log("Reservation verified independently of the failed MAX recipient.");
  assert.equal(JSON.parse((await post({...order,comment:"changed"})).body).error,"KEY_CONFLICT");
  const lastItem = await Promise.all([post({...order,key:randomUUID()}),post({...order,key:randomUUID()})]);
  assert.deepEqual(lastItem.map(result => result.statusCode).sort(),[200,409]);
  assert.deepEqual(deliveredTo.sort(),[1,1,3,3]);
  const spam = "192.0.2.200";
  for (let count=0;count<8;count++) assert.equal((await post({},spam)).statusCode,400);
  assert.equal((await post({},spam)).statusCode,429);
  await query("UPDATE flowera_orders SET notify_after=CurrentUtcTimestamp();");
  fail = false;
  assert.equal(await api.deliver(),true);
  assert.equal(await api.deliver(),true);
  assert.equal(await api.deliver(),false);
  assert.deepEqual((await store.noticeReceipts(order.key)).map(row => row.recipient).sort(),["1","2","3"]);
  assert.equal((await query("DECLARE $id AS Utf8; SELECT notified FROM flowera_orders WHERE order_id=$id;", {id:order.key}))[0].notified,true);
  assert.deepEqual(deliveredTo.sort(),[1,1,2,2,3,3]);
  console.log("Queued MAX retry added only the missing receipt and marked the order notified.");
  assert.ok(notifications.some(text => text.includes(receipt.number)));
  assert.ok(notifications.every(text => !text.includes(order.phone)));
  const openCabinet = token => api.route(event("/cabinet/orders","GET",{},undefined,token));
  assert.equal((await openCabinet()).statusCode,303);
  const list = await openCabinet(managerToken);
  assert.match(list.body,/Тестовый букет/);
  assert.match(list.body,/&lt;script&gt;test&lt;\/script&gt;/);
  assert.match(list.body,/Оплата после подтверждения/);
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
  assert.equal((await update("confirmed","ready")).statusCode,303);
  assert.equal((await update("ready","courier",managerToken)).statusCode,409);
  const sale={sale:"SYNTH-42",product:"42",quantity:"1"};
  assert.equal((await cabinetPost(sale,staffToken)).statusCode,403);
  assert.equal((await cabinetPost(sale,managerToken)).statusCode,303);
  assert.equal((await cabinetPost(sale,managerToken)).statusCode,303);
  assert.equal((await cabinetPost({...sale,quantity:"2"},managerToken)).statusCode,409);
  assert.equal((await update("ready","cancelled",managerToken)).statusCode,303);
  assert.equal((await post({...order,key:randomUUID()})).statusCode,409);
  const shift=await store.duty(session);
  assert.equal((await cabinetPost({duty:"close",employee:"test-florist",shift:shift.shift_id},staffToken)).statusCode,303);
  assert.equal((await cabinetPost({reconcile:"42:1:0",available:"1"},managerToken)).statusCode,409);
  assert.equal((await cabinetPost({reconcile:"42:0:0",available:"1"},managerToken)).statusCode,303);

  const delivery={...order,key:randomUUID(),method:"Доставка",address:"Вымышленный адрес",recipientphone:"+70000000001"};
  assert.equal((await post(delivery)).statusCode,200);
  assert.equal((await store.list(session)).some(row=>row.order_id===delivery.key),false);
  assert.equal((await cabinetPost({duty:"open",employee:"test-florist",shift:""},staffToken)).statusCode,303);
  assert.equal((await store.list(session)).some(row=>row.order_id===delivery.key),true);
  assert.equal((await cabinetPost({id:delivery.key,from:"received",to:"confirmed"},staffToken)).statusCode,303);
  assert.equal((await cabinetPost({id:delivery.key,from:"confirmed",to:"ready"},staffToken)).statusCode,303);
  assert.equal((await cabinetPost({id:delivery.key,from:"ready",to:"delivered"},managerToken)).statusCode,409);
  assert.equal((await cabinetPost({id:delivery.key,from:"ready",to:"courier"},managerToken)).statusCode,303);
  assert.equal((await cabinetPost({id:delivery.key,from:"courier",to:"delivered"},managerToken)).statusCode,303);
  assert.equal((await query("SELECT order_id FROM flowera_orders;")).length,3);
  const history = token => api.route({...event("/cabinet/orders","GET",{},undefined,token),
    queryStringParameters:{view:"history"}});
  for (const token of [staffToken, managerToken]) {
    const archived = (await history(token)).body;
    assert.match(archived,/Отменён/);
    assert.match(archived,/Доставлен/);
    assert.doesNotMatch(archived,/name="to"|name="florist"/);
    assert.doesNotMatch((await openCabinet(token)).body,/Отменён|Доставлен/);
  }
  assert.doesNotMatch((await history(staffToken)).body,/Вымышленный адрес|70000000001/);
  assert.equal((await store.list(managerSession,{history:true,limit:1,offset:1})).length,1);
  assert.equal((await store.list(managerSession,{history:true,limit:1,offset:2})).length,0);
  const otherToken = "d".repeat(43);
  await query("UPSERT INTO staff_accounts (employee_id,name,active,role,password_version,max_id) VALUES ('other'u,'Другой флорист'u,true,'florist'u,1ul,'5'u);");
  await query("DECLARE $session AS Utf8; UPSERT INTO staff_sessions (session_hash,employee_id,expires_at,auth_method,password_version) VALUES ($session,'other'u,CurrentUtcTimestamp()+Interval('PT1H'),'password'u,1ul);",{session:digestOrder(otherToken)});
  assert.doesNotMatch((await history(otherToken)).body,/Тестовый букет/);
  const [current] = await store.list(managerSession);
  const assignment = {id:current.order_id,florist:"other"};
  assert.equal((await cabinetPost(assignment,staffToken)).statusCode,403);
  await staff.linkFlorist(ownerSession,{id:"other",maxId:"5"});
  const before = deliveredTo.length;
  assert.equal((await cabinetPost(assignment,managerToken)).statusCode,303);
  assert.deepEqual(deliveredTo.slice(before),[5]);
  assert.doesNotMatch((await openCabinet(staffToken)).body,/Тестовый букет/);
  assert.match((await openCabinet(otherToken)).body,/Тестовый букет/);
  const confirm = {id:current.order_id,from:"received",to:"confirmed"};
  assert.equal((await cabinetPost(confirm,staffToken)).statusCode,409);
  assert.equal((await cabinetPost({...confirm,to:"cancelled"},otherToken)).statusCode,409);
  assert.equal((await cabinetPost(confirm,otherToken)).statusCode,303);
  console.log("YDB integration passed with synthetic orders.");
} finally {
  await driver.destroy();
}
