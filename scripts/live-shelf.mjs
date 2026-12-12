import {createHash} from "node:crypto";

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const liveIdPattern=/^9[0-9]{18}$/;
const photoPattern=/^live\/[a-f0-9]{64}\.(?:jpg|webp)$/;
const roles=new Set(["owner","manager","florist"]);
const err=code=>Object.assign(new Error(code),{code});
export function readyBouquetId(key){
 if(typeof key!=="string"||!UUID.test(key))throw err("BAD_REQUEST");
 return "9"+(BigInt("0x"+createHash("sha256").update(key).digest("hex").slice(0,24))%1000000000000000000n).toString().padStart(18,"0");
}
export function validateReadyBouquet(input){
 if(!input||typeof input.name!=="string")throw err("BAD_REQUEST");
 const name=input.name.trim(),id=readyBouquetId(input.key);
 if(!name||name.length>100||/[\x00-\x1f\x7f]/.test(name)||
 !Number.isSafeInteger(input.price)||input.price<100||input.price>10000000||
 !Number.isInteger(input.quantity)||input.quantity<1||input.quantity>30||
 typeof input.photoKey!=="string"||!photoPattern.test(input.photoKey))throw err("BAD_REQUEST");
 return {id,key:input.key,name,price:input.price,quantity:input.quantity,photoKey:input.photoKey};
}
export function publicReadyBouquet(row,photoOrigin){
 if(!row||!liveIdPattern.test(String(row.id))||row.state!=="published"||
 !Number.isSafeInteger(Number(row.available))||Number(row.available)<1||
 typeof row.name!=="string"||!row.name.trim()||row.name.length>100||
 !Number.isSafeInteger(Number(row.price))||Number(row.price)<100||
 !photoPattern.test(row.photoKey))return null;
 const origin=new URL(photoOrigin);
 if(origin.protocol!=="https:"||origin.username||origin.password||origin.search||origin.hash||origin.pathname!=="/")throw err("BAD_PHOTO_ORIGIN");
 return {id:String(row.id),name:row.name,price:Number(row.price),image:new URL(row.photoKey,origin).href,available:Number(row.available)};
}
export function createLiveShelf({store,photos,photoOrigin}){
 if(!store||typeof photos?.verified!=="function")throw err("NOT_CONFIGURED");
 function requireActor(actor){if(!roles.has(actor?.role)||typeof actor.session!=="string"||!/^[a-f0-9]{64}$/.test(actor.session))throw err("FORBIDDEN");}
 return {
  async publish(actor,input){
   requireActor(actor);
   const offer=validateReadyBouquet(input);
   // Upload storage must verify the object is a sanitized image belonging to this staff session.
   if(!await photos.verified(actor.session,offer.photoKey))throw err("INVALID_PHOTO");
   const result=await store.publish(actor.session,offer);
   if(!result)throw err("CONFLICT");
   return {id:offer.id};
  },
  async withdraw(actor,id){
   requireActor(actor);
   if(typeof id!=="string"||!liveIdPattern.test(id))throw err("BAD_REQUEST");
   if(!await store.withdraw(actor.session,id))throw err("CONFLICT");
   return {id};
  },
  async recordSale(actor,id,key,quantity=1){
   requireActor(actor);
   if(typeof id!=="string"||!liveIdPattern.test(id)||typeof key!=="string"||!UUID.test(key)||!Number.isInteger(quantity)||quantity<1||quantity>30)throw err("BAD_REQUEST");
   if(!await store.sale(actor.session,id,key,quantity))throw err("CONFLICT");
   return {id};
  },
  async publicList(){
   const rows=await store.list();
   return rows.map(row=>publicReadyBouquet(row,photoOrigin)).filter(Boolean);
  }
 };
}
