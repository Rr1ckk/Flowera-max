import test from "node:test";
import assert from "node:assert/strict";
import {createOrderService} from "./order-service.mjs";
import {createYdbOrders} from "./ydb-orders.mjs";
import {extractOrder} from "./max-order-inbox.mjs";
const key="8adf7c90-0f31-4e48-8e94-0a7a9d20a100";
const input={key,items:[{id:"1",quantity:1,price:250000}],method:"Самовывоз",phone:"+79000000000",postcard:true,postcardText:"С любовью!\nМ."};
const catalog={products:[{productId:"1",name:"Букет",floweraPrice:2500,isActive:true,reviewStatus:"price_approved",floweraCategory:"Букеты",images:["https://example.invalid/a.jpg"]}]};
test("postcard text remains separate from delivery note and requires postcard selection",async()=>{
 let stored;
 const store={find:async()=>null,create:async x=>{stored=x;return {order_id:key,fingerprint:x.fingerprint,status:"received",total:x.total}}};
 const submit=createOrderService({catalog,store});
 await submit({...input,comment:"Позвонить"});
 assert.equal(stored.contact.postcardText,input.postcardText);assert.equal(stored.contact.comment,"Позвонить");
 await assert.rejects(submit({...input,postcard:false}),{code:"BAD_REQUEST"});
 await assert.rejects(submit({...input,postcardText:"а".repeat(301)}),{code:"BAD_REQUEST"});
 await submit({...input,postcardText:""});assert.ok(!Object.hasOwn(stored.contact,"postcardText"));
});
test("assigned florist receives card text but not customer phone",async()=>{
 let values;
 const store=createYdbOrders(async(sql,v)=>{values=v;return []});
 await store.create({key,fingerprint:"x",contact:{phone:input.phone,postcard:true,postcardText:input.postcardText,date:"",time:""},items:[{id:"1",name:"Букет",quantity:1}],total:250000});
 const details=JSON.parse(values.floristDetails);assert.equal(details.contact.postcardText,input.postcardText);assert.equal(details.contact.phone,undefined);
});
test("legacy MAX inbox retains full postcard text",()=>{
 const text="Заявка Flowera\nИтого: 2500 ₽\nЗаказчик: Тест\nТекст открытки: "+input.postcardText;
 const order=extractOrder({update_type:"message_created",message:{recipient:{chat_type:"dialog"},sender:{is_bot:false,user_id:1},body:{mid:"test",text}}});
 assert.equal(order.text,text);
});
