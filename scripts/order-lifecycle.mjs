import {onDutyFloristIds} from "./florist-shifts.mjs";
const roles=["owner","manager","florist"];
const active=a=>a?.active===true&&typeof a.id==="string"&&a.id.length>0&&roles.includes(a.role);
const manager=a=>["owner","manager"].includes(a.role);
const fail=code=>Object.assign(Error(code),{code});
const must=(condition,code="CONFLICT")=>{if(!condition)throw fail(code)};
const messages={
 received:"Заявка прилетела! 🌸 Проверим наличие цветов, стоимость и сроки.",
 confirmed:"Всё договорились! Ваш заказ подтверждён.",
 assembling:"Собираем ваш букет.",
 ready:"Красота собрана! 💐 Ваш букет готов.",
 in_transit:"Цветы уже едут радовать!",
 delivered:"Миссия «Порадовать» выполнена! Спасибо, что выбираете Flowera. 💚",
 picked_up:"Букет выдан. Спасибо, что выбираете Flowera! 💚",
 cancelled:"Заказ отменён. Если остались вопросы, напишите нам."
};
// Server-owned order record, authenticated principal, serializable transaction.
// Every successful action persists state AND outbox events in one transaction.
// Never accept prices, delivery completion or actor identity from raw webhooks.
export function transitionOrder({order,actor,onShift,action,version,now,confirmedQuote}){
 must(active(actor),"FORBIDDEN");
 must(order&&Number.isSafeInteger(order.version)&&order.version===version);
 must(now instanceof Date&&Number.isFinite(now.getTime()),"BAD_REQUEST");
 must(["delivery","pickup"].includes(order.method),"BAD_REQUEST");
 const boss=manager(actor),florist=actor.role==="florist"&&onShift===true;
 const assigned=florist&&order.assignedFloristId===actor.id;
 const next={...order};
 let notify=false;
 switch(action){
 case "claim":
  must(florist,"FORBIDDEN");must(order.status==="received"&&order.assignedFloristId===null);
  next.assignedFloristId=actor.id;break;
 case "confirm":
  must(boss||assigned,"FORBIDDEN");must(order.status==="received");
  // Quote loaded and verified by the server, not from the command. Staff
  // explicitly verify stock and agree terms with customer before confirming.
  must(confirmedQuote?.agreed===true&&typeof confirmedQuote.id==="string"&&confirmedQuote.id.length>0&&Number.isSafeInteger(confirmedQuote.totalKopecks)&&confirmedQuote.totalKopecks>0,"BAD_REQUEST");
  must(boss||confirmedQuote.catalogPrice===true,"FORBIDDEN");
  next.status="confirmed";next.totalKopecks=confirmedQuote.totalKopecks;next.quoteId=confirmedQuote.id;notify=true;break;
 case "assemble":
  must(assigned,"FORBIDDEN");must(order.status==="confirmed");next.status="assembling";notify=true;break;
 case "ready":
  must(assigned,"FORBIDDEN");must(order.status==="assembling");next.status="ready";notify=true;break;
 case "take_delivery":
  must(boss,"FORBIDDEN");must(order.method==="delivery"&&order.status==="ready"&&order.deliveryCoordinatorId===null);
  next.deliveryCoordinatorId=actor.id;break;
 case "release_delivery":
  must(boss,"FORBIDDEN");must(order.method==="delivery"&&order.status==="ready"&&order.deliveryCoordinatorId===actor.id&&!order.courierBookedAt);
  next.deliveryCoordinatorId=null;break;
 case "courier_booked":
  must(boss,"FORBIDDEN");must(order.method==="delivery"&&order.status==="ready"&&order.deliveryCoordinatorId===actor.id&&!order.courierBookedAt);
  next.courierBookedAt=now.toISOString();break;
 case "handover":
  must(boss||assigned,"FORBIDDEN");must(order.method==="delivery"&&order.status==="ready"&&!!order.courierBookedAt);
  next.status="in_transit";notify=true;break;
 case "delivered":
  must(boss,"FORBIDDEN");must(order.method==="delivery"&&order.status==="in_transit");next.status="delivered";notify=true;break;
 case "pickup":
  must(boss||assigned,"FORBIDDEN");must(order.method==="pickup"&&order.status==="ready");next.status="picked_up";notify=true;break;
 case "cancel":
  must(boss,"FORBIDDEN");must(["received","confirmed","assembling","ready"].includes(order.status)&&!order.courierBookedAt);next.status="cancelled";notify=true;break;
 default:throw fail("BAD_REQUEST");
 }
 next.version++;next.updatedAt=now.toISOString();
 const audit={orderId:order.id,actorId:actor.id,action,from:order.status,to:next.status,at:next.updatedAt,version:next.version};
 const event=notify?{id:order.id+":"+next.version,orderId:order.id,status:next.status,customerId:order.customerId,text:messages[next.status],createdAt:next.updatedAt}:null;
 return {order:next,audit,customerEvent:event};
}
export function newOrderRecipients(accounts,shifts){
 return [...new Set([...accounts.filter(a=>active(a)&&manager(a)).map(a=>a.id),...onDutyFloristIds(accounts,shifts)])].sort();
}
// Verified customer identity is supplied by the MAX auth layer, not URL/body.
// Expose only the customer-facing order fields, never other accounts, addresses,
// internal audit, delivery coordinator, profit or staff personal data.
export function customerOrderView(order,verifiedCustomerId){
 must(typeof verifiedCustomerId==="string"&&verifiedCustomerId.length>0&&order&&String(order.customerId)===verifiedCustomerId,"NOT_FOUND");
 return {id:order.id,status:order.status,method:order.method,totalKopecks:order.totalKopecks??null,updatedAt:order.updatedAt,items:(order.items??[]).map(i=>({name:i.name,quantity:i.quantity}))};
}
export function receivedMessage(){return messages.received}
