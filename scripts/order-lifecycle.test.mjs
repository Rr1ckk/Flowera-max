import test from "node:test";
import assert from "node:assert/strict";
import {transitionOrder,newOrderRecipients,customerOrderView,receivedMessage} from "./order-lifecycle.mjs";
const o={id:"owner",role:"owner",active:true},m={id:"anna",role:"manager",active:true},f={id:"f1",role:"florist",active:true},g={id:"f2",role:"florist",active:true};
const now=new Date("2026-12-07T08:00:00Z"),quote={id:"verified-quote",agreed:true,totalKopecks:500000,catalogPrice:true};
const fresh=method=>({id:"test",customerId:"21",assignedFloristId:null,method,status:"received",version:0,deliveryCoordinatorId:null,courierBookedAt:null,customerPhone:"SECRET",profit:100,items:[{name:"Букет",quantity:1,cost:50}]});
function act(order,actor,action,extra={}){return transitionOrder({order,actor,action,version:order.version,now,onShift:actor.role==="florist",confirmedQuote:quote,...extra})}
test("notifications go to both managers and only on-duty florists",()=>{
 assert.deepEqual(newOrderRecipients([o,m,f,g],[{id:"s",employeeId:f.id,endedAt:null}]),["anna","f1","owner"]);
 assert.deepEqual(newOrderRecipients([o,m,f,g],[]),["anna","owner"]);
 assert.match(receivedMessage(),/Проверим/);
});
test("active florist can claim and confirm catalog quote without Anna",()=>{
 const initial=fresh("delivery");
 assert.throws(()=>act(initial,f,"claim",{onShift:false}),{code:"FORBIDDEN"});
 const claimed=act(initial,f,"claim").order;
 assert.throws(()=>act(claimed,g,"claim"),{code:"CONFLICT"});
 assert.throws(()=>act(claimed,g,"confirm"),{code:"FORBIDDEN"});
 assert.throws(()=>act(claimed,f,"confirm",{confirmedQuote:{...quote,catalogPrice:false}}),{code:"FORBIDDEN"});
 const r=act(claimed,f,"confirm");assert.equal(r.order.status,"confirmed");assert.equal(r.customerEvent.status,"confirmed");
 assert.equal(r.order.totalKopecks,500000);
});
test("manual Go delivery lifecycle, distinct coordinator and actual handover",()=>{
 let x=fresh("delivery");
 for(const a of ["claim","confirm","assemble","ready"])x=act(x,f,a).order;
 assert.throws(()=>act(x,f,"take_delivery"),{code:"FORBIDDEN"});
 const bookedBy=act(x,m,"take_delivery").order;
 assert.throws(()=>act(bookedBy,o,"take_delivery"),{code:"CONFLICT"});
 assert.throws(()=>act(bookedBy,f,"handover"),{code:"CONFLICT"});
 assert.throws(()=>act(bookedBy,m,"delivered"),{code:"CONFLICT"});
 const booked=act(bookedBy,m,"courier_booked");assert.equal(booked.customerEvent,null);
 assert.throws(()=>act(booked.order,m,"release_delivery"),{code:"CONFLICT"});
 const handed=act(booked.order,f,"handover");assert.equal(handed.customerEvent.status,"in_transit");
 assert.throws(()=>act(handed.order,f,"delivered"),{code:"FORBIDDEN"});
 assert.equal(act(handed.order,o,"delivered").order.status,"delivered");
});
test("pickup has its own completion; stale versions and skipped stages rejected",()=>{
 let x=fresh("pickup");
 assert.throws(()=>act(x,m,"pickup"),{code:"CONFLICT"});
 assert.throws(()=>act(x,f,"claim",{version:9}),{code:"CONFLICT"});
 for(const a of ["claim","confirm","assemble","ready"])x=act(x,f,a).order;
 assert.throws(()=>act(x,m,"take_delivery"),{code:"CONFLICT"});
 assert.equal(act(x,f,"pickup").customerEvent.status,"picked_up");
});
test("customer sees only own order and whitelisted fields",()=>{
 const x=fresh("delivery");
 assert.throws(()=>customerOrderView(x,"99"),{code:"NOT_FOUND"});
 const view=customerOrderView(x,"21");assert.equal(view.status,"received");assert.equal(view.items[0].name,"Букет");
 for(const k of ["customerPhone","profit","deliveryCoordinatorId","assignedFloristId"])assert.equal(k in view,false);
 assert.equal("cost" in view.items[0],false);
});
