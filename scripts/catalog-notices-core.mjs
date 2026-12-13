// Separate from order notifications. Only public catalog fields are used in message text.
import {createHash} from "node:crypto";
const managerUrl="https://rr1ckk.github.io/Flowera-max/manager.html";
const validTime=x=>typeof x==="string"&&Number.isFinite(Date.parse(x));
const digest=x=>createHash("sha256").update(x).digest("hex");
const clean=x=>String(x).replace(/[\x00-\x1f\x7f]/g," ").trim().slice(0,120);
const validOffer=p=>p&&/^\d{1,20}$/.test(String(p.productId))&&p.isActive===true&&p.isArchived!==true&&p.reviewStatus==="price_approved"&&typeof p.name==="string"&&p.name.trim()&&typeof p.floweraCategory==="string"&&p.floweraCategory&&Number.isSafeInteger(Number(p.floweraPrice))&&Number(p.floweraPrice)>0&&Array.isArray(p.images)&&p.images.some(u=>typeof u==="string"&&u.startsWith("https://"));
export function catalogNotices(catalog,{now=new Date(),enabledSince}={}){
 if(!catalog||!Array.isArray(catalog.products)||!validTime(catalog.syncedAt)||!validTime(enabledSince)||!Number.isFinite(now.getTime()))throw Error("Invalid notice snapshot");
 const current=now.getTime(),since=Date.parse(enabledSince),last=Date.parse(catalog.syncedAt);
 if(since>current||last>current+300000)throw Error("Unexpected catalog clock");
 const events=[];
 const hidden=new Set((Array.isArray(catalog.hiddenProductIds)?catalog.hiddenProductIds:[]).map(String));
 const groups=new Map();
 for(const p of catalog.products){
  if(!validOffer(p)||hidden.has(String(p.productId))||!validTime(p.firstPublishedAt))continue;
  const at=Date.parse(p.firstPublishedAt);
  if(at<=since||at>last||at>current)continue;
  const key=new Date(at).toISOString();
  if(!groups.has(key))groups.set(key,new Map());
  groups.get(key).set(String(p.productId),p);
 }
 for(const [stamp,products] of groups){
  const items=[...products.values()].sort((a,b)=>String(a.productId).localeCompare(String(b.productId)));
  // Stable group ID does not change if a product is later removed, renamed or repriced.
  const text=["Flowera · Новые поступления: "+items.length,...items.slice(0,12).map(p=>"• "+clean(p.name)+" — "+Number(p.floweraPrice).toLocaleString("ru-RU")+" ₽"),...(items.length>12?["И ещё "+(items.length-12)+" позиций."]:[]),managerUrl].join("\n");
  events.push({id:"arrivals-"+digest(stamp),text});
 }
 if(current-last>8*3600000&&current-since>8*3600000){
  const stamp=new Date(last).toISOString();
  const local=new Intl.DateTimeFormat("ru-RU",{timeZone:"Europe/Ulyanovsk",dateStyle:"short",timeStyle:"short"}).format(last);
  events.push({id:"stale-"+digest(stamp),text:"Flowera · Каталог не обновлялся больше 8 часов.\nПоследняя выгрузка: "+local+" (Ульяновск).\nПричина пока не подтверждена. Проверьте журнал синхронизации.\n"+managerUrl});
 }
 return events;
}
export async function processCatalogNotices({catalog,owners,queue,send,enabledSince,now=new Date()}){
 // Never send to florist IDs or caller-supplied arbitrary recipients; the runtime
 // must supply the two verified owner destinations from its private Lockbox.
 const recipients=[...new Set(owners.map(String))];
 if(recipients.length!==2||recipients.some(id=>!/^[1-9]\d{0,15}$/.test(id)||!Number.isSafeInteger(Number(id))))throw Error("Two verified owner destinations required");
 const events=catalogNotices(catalog,{now,enabledSince});
 for(const event of events)for(const recipient of recipients)await queue.enqueue({...event,recipient});
 let delivered=0,failed=0;
 for(const recipient of recipients){
  // At most one message per owner per invocation; backlog is retried next time.
  const item=await queue.claim(recipient);
  if(!item)continue;
  try{
   await send(Number(recipient),item.text);
   await queue.complete(item);
   delivered++;
  }catch{failed++}
 }
 return {delivered,failed};
}
