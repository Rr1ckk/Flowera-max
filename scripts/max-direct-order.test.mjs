import test from "node:test";
import assert from "node:assert/strict";
import {createHmac} from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import {createOrderInbox} from "./max-order-inbox.mjs";
import {createDirectOrderHandler} from "./max-direct-order.mjs";
const origin="https://shop.example",botToken="synthetic-bot-token",now=1796551200;
const orderText="Заявка Flowera\nБукет ×1 — 100 ₽\nИтого: 100 ₽\nЗаказчик: Тест";
function sign({id=21,date=now,q="test"}={}){
 const p={auth_date:String(date),user:JSON.stringify({id}),query_id:q};
 const d=Object.keys(p).sort().map(k=>k+"="+p[k]).join("\n");
 const key=createHmac("sha256","WebAppData").update(botToken).digest();
 return new URLSearchParams({...p,hash:createHmac("sha256",key).update(d).digest("hex")}).toString();
}
function req(data={initData:sign(),orderText},from=origin){return new Request(origin+"/api/orders",{method:"POST",headers:{"content-type":"application/json",origin:from},body:JSON.stringify(data)})}
function setup(){const db=new DatabaseSync(":memory:");const inbox=createOrderInbox(db);return {db,inbox,handle:createDirectOrderHandler({origin,botToken,inbox,clock:()=>now})}}
test("verified launch queues exactly one order; no client-supplied recipient",async()=>{
 const {db,inbox,handle}=setup();try{
 assert.equal((await handle(req())).status,200);
 assert.equal((await handle(req())).status,200);
 assert.equal(db.prepare("SELECT count(*) AS n FROM max_order_inbox").get().n,1);
 assert.equal(inbox.next().customerId,21);assert.match(inbox.next().text,/требуют подтверждения/);
 assert.equal((await handle(req({initData:sign(),orderText,managerId:999}))).status,400);
 assert.equal((await handle(req({initData:sign(),orderText:orderText+"\nКомментарий: другой"}))).status,409);
 }finally{db.close()}
});
test("forged, expired or cross-origin requests never queue orders",async()=>{
 const {db,inbox,handle}=setup();try{
 const forged=new URLSearchParams(sign());forged.set("user",'{"id":999}');
 for(const raw of [forged.toString(),sign({date:now-301}),"bad"])assert.equal((await handle(req({initData:raw,orderText}))).status,401);
 assert.equal((await handle(req(undefined,"https://other.example"))).status,403);
 assert.equal((await handle(req({initData:sign(),orderText:"x".repeat(3501)}))).status,400);
 assert.equal(inbox.next(),null);
 }finally{db.close()}
});
test("five direct submissions per verified user per ten minutes; repeat is idempotent",async()=>{
 const {db,handle}=setup();try{
 for(let i=0;i<5;i++)assert.equal((await handle(req({initData:sign({q:String(i)}),orderText}))).status,200);
 assert.equal((await handle(req({initData:sign({q:"5"}),orderText}))).status,429);
 assert.equal((await handle(req({initData:sign({q:"0"}),orderText}))).status,200);
 assert.equal((await handle(req({initData:sign({id:22,q:"5"}),orderText}))).status,200);
 }finally{db.close()}
});
