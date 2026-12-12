import {createHash} from "node:crypto";
export const MAX_UPLOAD_BYTES=1024*1024;
export const MAX_PHOTO_BYTES=300*1024;
export const PHOTO_KEY=/^live\/[a-f0-9]{64}\.jpg$/;
const error=code=>Object.assign(new Error(code),{code});
const staff=actor=>["owner","manager","florist"].includes(actor?.role)&&typeof actor.session==="string"&&/^[a-f0-9]{64}$/.test(actor.session);
const jpeg=bytes=>Buffer.isBuffer(bytes)&&bytes.length>=4&&bytes[0]===255&&bytes[1]===216&&bytes.at(-2)===255&&bytes.at(-1)===217;
const png=bytes=>Buffer.isBuffer(bytes)&&bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
// Inject a trusted server decoder. Browser resizing alone is not a security boundary.
export function sharpPhotoEncoder(sharp){
 if(typeof sharp!=="function")throw error("NOT_CONFIGURED");
 return async bytes=>{
  const pipeline=sharp(bytes,{limitInputPixels:12000000,failOn:"warning"});
  const meta=await pipeline.metadata();
  if(!["jpeg","png"].includes(meta.format)||!meta.width||!meta.height||meta.width*meta.height>12000000||(meta.pages??1)!==1)throw error("INVALID_PHOTO");
  const output=await pipeline.rotate().resize({width:1000,height:1000,fit:"inside",withoutEnlargement:true}).flatten({background:"#fffaf2"}).jpeg({quality:76,mozjpeg:true}).toBuffer();
  // sharp strips metadata by default; do not call withMetadata or keepMetadata.
  return output;
 };
}
export function createLivePhotos({store,encode}){
 if(typeof encode!=="function"||!store)throw error("NOT_CONFIGURED");
 return {
  async upload(actor,bytes){
   if(!staff(actor))throw error("FORBIDDEN");
   if(!Buffer.isBuffer(bytes)||bytes.length>MAX_UPLOAD_BYTES||!(jpeg(bytes)||png(bytes)))throw error("INVALID_PHOTO");
   let clean;
   try{clean=await encode(bytes)}catch{throw error("INVALID_PHOTO")}
   if(!jpeg(clean)||clean.length>MAX_PHOTO_BYTES)throw error("INVALID_PHOTO");
   const key="live/"+createHash("sha256").update(actor.session).update(clean).digest("hex")+".jpg";
   if(!await store.put(actor.session,key,clean.toString("base64")))throw error("FORBIDDEN");
   return {photoKey:key};
  },
  async verified(session,key){
   return typeof session==="string"&&/^[a-f0-9]{64}$/.test(session)&&typeof key==="string"&&PHOTO_KEY.test(key)&&!!await store.verified(session,key);
  },
  async readPublished(key){
   if(typeof key!=="string"||!PHOTO_KEY.test(key))return null;
   const data=await store.readPublished(key);
   if(typeof data!=="string"||data.length>Math.ceil(MAX_PHOTO_BYTES/3)*4)return null;
   const bytes=Buffer.from(data,"base64");
   return jpeg(bytes)&&bytes.length<=MAX_PHOTO_BYTES?bytes:null;
  }
 };
}
