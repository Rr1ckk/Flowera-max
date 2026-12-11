import test from "node:test";
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {createOrderInbox,createMaxOrderWebhook,extractOrder,createOrderDelivery,createMaxSender,ACKNOWLEDGEMENT} from "./max-order-inbox.mjs";
const secret="synthetic_test_secret_123456789012345";
const text="Заявка Flowera\nБукет ×1 — 100 ₽\nИтого: 100 ₽\nЗаказчик: Тест";
const event=()=>({update_type:"message_created",message:{sender:{user_id:21,is_bot:false},recipient:{chat_type:"dialog"},body:{mid:"synthetic-1",text}}});
const request=(update=event(),key=secret)=>new Request("https://example.test/max/webhook",{method:"POST",headers:{"content-type":"application/json","x-max-bot-api-secret":key},body:JSON.stringify(update)});
test("only private human order events recognized",()=>{
 const e=event();assert.deepEqual(extractOrder(e),{id:"synthetic-1",customerId:21,text});
 e.message.recipient.chat_type="chat";assert.equal(extractOrder(e),null);
 e.message.recipient.chat_type="dialog";e.message.sender.is_bot=true;assert.equal(extractOrder(e),null);
 e.message.sender.is_bot=false;e.message.body.text="Привет";assert.equal(extractOrder(e),null);
});
test("auth, durable enqueue and deduplication",async()=>{
 const db=new DatabaseSync(":memory:");try{
 const inbox=createOrderInbox(db), webhook=createMaxOrderWebhook({secret,inbox});
 assert.equal((await webhook(request(event(),"wrong"))).status,403);assert.equal(inbox.next(),null);
 assert.equal((await webhook(request())).status,200);assert.equal((await webhook(request())).status,200);
 assert.equal(db.prepare("SELECT count(*) AS n FROM max_order_inbox").get().n,1);
 assert.equal(inbox.next().text,text);
 }finally{db.close()}
});
test("enqueue errors request retry; malformed or oversized bodies rejected",async()=>{
 const webhook=createMaxOrderWebhook({secret,inbox:{enqueue(){throw Error("db offline")}}});
 assert.equal((await webhook(request())).status,503);
 assert.equal((await webhook(request({padding:"x".repeat(66000)}))).status,413);
 assert.equal((await webhook(new Request("https://example.test",{method:"POST",headers:{"content-type":"application/json","x-max-bot-api-secret":secret},body:"{"}))).status,400);
});
test("manager notified first; acknowledgement retries without resending manager",async()=>{
 const db=new DatabaseSync(":memory:");try{
 const inbox=createOrderInbox(db);inbox.enqueue(extractOrder(event()));const calls=[];let fail=true;
 const run=createOrderDelivery({inbox,managerId:42,send:async(id,message)=>{calls.push([id,message]);if(id===21&&fail)throw Error("retry")}});
 await assert.rejects(run());assert.equal(inbox.next().stage,"notified");fail=false;
 assert.equal(await run(),true);assert.equal(await run(),false);
 assert.deepEqual(calls,[[42,text],[21,ACKNOWLEDGEMENT],[21,ACKNOWLEDGEMENT]]);
 }finally{db.close()}
});
test("manager failure never acknowledges customer",async()=>{
 const db=new DatabaseSync(":memory:");try{
 const inbox=createOrderInbox(db);inbox.enqueue(extractOrder(event()));const ids=[];
 const run=createOrderDelivery({inbox,managerId:42,send:async id=>{ids.push(id);throw Error("offline")}});
 await assert.rejects(run());assert.equal(inbox.next().stage,"pending");assert.deepEqual(ids,[42]);
 }finally{db.close()}
});
test("MAX sender uses current host, authorization header and confirmed message response",async()=>{
 const send=createMaxSender({token:"synthetic-token",fetchImpl:async(url,options)=>{
 assert.equal(url.origin,"https://platform-api2.max.ru");assert.equal(url.searchParams.get("user_id"),"42");
 assert.equal(options.headers.Authorization,"synthetic-token");assert.equal(options.redirect,"error");
 assert.deepEqual(JSON.parse(options.body),{text});
 return new Response(JSON.stringify({message:{body:{mid:"sent"}}}),{status:200});
 }});await send(42,text);
 const fail=createMaxSender({token:"synthetic-token",fetchImpl:async()=>new Response("{}",{status:200})});
 await assert.rejects(fail(42,text), {status:200, code:"MISSING_RECEIPT"});
 const rejected=createMaxSender({token:"synthetic-token",fetchImpl:async()=>new Response(
  JSON.stringify({code:"chat.denied",message:"SYNTHETIC_PRIVATE_CONTENT"}),{status:403})});
 await assert.rejects(rejected(42,text), error => error.status === 403 && error.code === "chat.denied" &&
  !error.message.includes("SYNTHETIC_PRIVATE_CONTENT"));
 const unknown=createMaxSender({token:"synthetic-token",fetchImpl:async()=>new Response(
  JSON.stringify({code:"SYNTHETIC_PRIVATE_CONTENT"}),{status:500})});
 await assert.rejects(unknown(42,text), {status:500, code:"UNRECOGNIZED_ERROR"});
 const tlsFailure=createMaxSender({token:"synthetic-token",fetchImpl:async()=>{
  throw new TypeError("private transport details", {cause:{code:"UNABLE_TO_GET_ISSUER_CERT_LOCALLY"}});
 }});
 await assert.rejects(tlsFailure(42,text), {message:"MAX delivery failed", code:"UNABLE_TO_GET_ISSUER_CERT_LOCALLY"});
});
