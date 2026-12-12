import test from "node:test";
import assert from "node:assert/strict";
import {createLiveShelf,publicReadyBouquet,validateReadyBouquet,readyBouquetId} from "./live-shelf.mjs";
import {createYdbLiveShelf} from "./ydb-live-shelf.mjs";
const key="8adf7c90-0f31-4e48-8e94-0a7a9d20a100";
const photoKey="live/"+"a".repeat(64)+".jpg";
const input={key,name:"  Снежный букет ",price:250000,quantity:1,photoKey};
const actor={role:"florist",session:"b".repeat(64)};
const origin="https://example.invalid/";
test("live shelf validates exact price, count, photo key and stable numeric ID",()=>{
 const result=validateReadyBouquet(input);
 assert.equal(result.name,"Снежный букет");
 assert.equal(result.id,readyBouquetId(key));
 assert.match(result.id,/^9[0-9]{18}$/);
 for(const bad of [{price:0},{price:1.5},{quantity:0},{quantity:31},{photoKey:"https://evil.invalid/a.jpg"},{name:""},{key:"bad"}]){
  assert.throws(()=>validateReadyBouquet({...input,...bad}),{code:"BAD_REQUEST"});
 }
});
test("public shelf filters sold and withdrawn bouquets and never exposes staff or publication keys",()=>{
 const row={...validateReadyBouquet(input),state:"published",available:1,created_by:"private"};
 assert.deepEqual(publicReadyBouquet(row,origin),{id:row.id,name:row.name,price:row.price,image:origin+photoKey,available:1});
 assert.equal(publicReadyBouquet({...row,available:0},origin),null);
 assert.equal(publicReadyBouquet({...row,state:"withdrawn"},origin),null);
 assert.throws(()=>publicReadyBouquet(row,"http://example.invalid"),{code:"BAD_PHOTO_ORIGIN"});
});
test("staff operations reject unknown roles and unverified images before database writes",async()=>{
 let writes=0;
 const service=createLiveShelf({store:{publish:async()=>{writes++;return true}},photos:{verified:async()=>false},photoOrigin:origin});
 await assert.rejects(service.publish({...actor,role:"customer"},input),{code:"FORBIDDEN"});
 await assert.rejects(service.publish(actor,input),{code:"INVALID_PHOTO"});
 assert.equal(writes,0);
});
test("publish, manual sale and withdrawal pass session and stable request keys to the store",async()=>{
 const calls=[];
 const store={publish:async(...a)=>{calls.push(a);return true},sale:async(...a)=>{calls.push(a);return true},withdraw:async(...a)=>{calls.push(a);return true}};
 const service=createLiveShelf({store,photos:{verified:async()=>true},photoOrigin:origin});
 const {id}=await service.publish(actor,input);
 await service.recordSale(actor,id,key);
 await service.withdraw(actor,id);
 assert.equal(calls[0][0],actor.session);
 assert.deepEqual(calls[1],[actor.session,id,key,1]);
 assert.deepEqual(calls[2],[actor.session,id]);
});
test("database adapter scopes writes to active staff and uses common stock, guarded quantity and replay",async()=>{
 const queries=[];
 const store=createYdbLiveShelf(async(sql,values)=>{queries.push({sql,values});return [{product_id:"1"}]});
 const offer=validateReadyBouquet(input);
 await store.publish(actor.session,offer);
 await store.sale(actor.session,offer.id,key,1);
 await store.withdraw(actor.session,offer.id);
 await store.list();
 for(const {sql} of queries.slice(0,3)){assert.match(sql,/staff_sessions/);assert.match(sql,/a.active=true/);assert.match(sql,/flowera_order_stock/);}
 assert.match(queries[0].sql,/NOT EXISTS\(SELECT product_id FROM flowera_order_stock/);
 assert.match(queries[1].sql,/s.available>=\$quantity/);
 assert.match(queries[1].sql,/NOT EXISTS\(SELECT product_id FROM \$prior/);
 assert.match(queries[2].sql,/'withdrawn'u/);
 assert.match(queries[3].sql,/s.available>0ul/);
});
