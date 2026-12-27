// Private owner-only draft endpoint. Never writes to the public catalog.
// The cabinet supplies a server-derived current session hash; YDB rechecks
// authorization atomically at each read/save. Client cannot choose actor/key.
import {createHash} from "node:crypto";
import {normalizeCatalogDraft,maxDraftBytes} from "./catalog-draft-core.mjs";
import {categories,hiddenIds,validateDescriptionOverride} from "./catalog-edit-core.mjs";

export const catalogDraftPath="/cabinet/api/catalog-draft";
const catalogLimit=2*1024*1024,requestLimit=maxDraftBytes+1024;
const defaultCatalogUrl="https://rr1ckk.github.io/Flowera-max/data/flowera-catalog-draft.json";
const fail=code=>Object.assign(Error(code),{code});
const exact=(value,keys)=>value!==null&&typeof value==="object"&&Object.getPrototypeOf(value)===Object.prototype&&Object.keys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k));
const headers={"Content-Type":"application/json; charset=utf-8","Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff","X-Robots-Tag":"noindex, nofollow","Referrer-Policy":"same-origin","Vary":"Origin"};
const json=(statusCode,value,extra={})=>({statusCode,headers:{...headers,...extra},body:JSON.stringify(value)});
const reject=(statusCode,code,extra)=>json(statusCode,{error:code},extra);
const responseCodes={FORBIDDEN:403,BAD_REQUEST:400,CONFLICT:409,STALE_CATALOG:409,UNAVAILABLE:503};
const hashOkay=value=>typeof value==="string"&&/^[0-9a-f]{64}$/.test(value);

export function catalogSnapshot(bytes){
 if(!Buffer.isBuffer(bytes)||bytes.length===0||bytes.length>catalogLimit)throw fail("UNAVAILABLE");
 try{
  const catalog=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));
  if(!Array.isArray(catalog?.products)||catalog.products.length>2000)throw Error();
  const ids=new Set(),hidden=hiddenIds(catalog),products=[];
  for(const p of catalog.products){
   if(!p||typeof p!=="object"||!(typeof p.productId==="string"||Number.isSafeInteger(p.productId)))throw Error();
   const id=String(p.productId);
   if(!/^[1-9]\d{0,19}$/.test(id)||ids.has(id))throw Error();
   ids.add(id);
   if(p.isActive!==true||p.isArchived===true||p.reviewStatus!=="price_approved")continue;
   if(!Number.isSafeInteger(p.floweraPrice)||p.floweraPrice<=0||!categories.includes(p.floweraCategory)||typeof p.name!=="string"||!p.name.trim())throw Error();
   const override=Object.hasOwn(p,"descriptionOverride")?validateDescriptionOverride(p.descriptionOverride):null;
   const description=typeof p.description==="string"?p.description:"";
   products.push({id,name:p.name,price:p.floweraPrice,category:p.floweraCategory,hidden:hidden.has(id),descriptionOverride:override,description});
  }
  return {baseCatalogSha:createHash("sha256").update(bytes).digest("hex"),products};
 }catch{throw fail("UNAVAILABLE")}
}
export async function fetchCatalogSnapshot({url=defaultCatalogUrl,fetcher=fetch}={}){
 try{
  const res=await fetcher(url,{cache:"no-store",redirect:"error",signal:AbortSignal.timeout(4000)});
  if(!res.ok||!res.body)throw Error();
  const reader=res.body.getReader(),chunks=[];let size=0;
  try{
   for(;;){
    const {value,done}=await reader.read();if(done)break;
    size+=value.byteLength;if(size>catalogLimit){await reader.cancel();throw Error()}
    chunks.push(Buffer.from(value));
   }
  }finally{reader.releaseLock()}
  return catalogSnapshot(Buffer.concat(chunks,size));
 }catch{throw fail("UNAVAILABLE")}
}
function payload(event){
 if(typeof event.body!=="string")throw fail("BAD_REQUEST");
 const raw=event.body,base64=event.isBase64Encoded===true;
 if(base64){
  if(raw.length>Math.ceil(requestLimit/3)*4||raw.length%4!==0||!/^[A-Za-z0-9+/]*={0,2}$/.test(raw))throw fail("BAD_REQUEST");
 }else if(Buffer.byteLength(raw,"utf8")>requestLimit)throw fail("BAD_REQUEST");
 const bytes=Buffer.from(raw,base64?"base64":"utf8");
 if(bytes.length>requestLimit||base64&&bytes.toString("base64")!==raw)throw fail("BAD_REQUEST");
 let input;try{input=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes))}catch{throw fail("BAD_REQUEST")}
 if(!exact(input,["expectedVersion","draft"])||!Number.isSafeInteger(input.expectedVersion)||input.expectedVersion<0||input.expectedVersion>=Number.MAX_SAFE_INTEGER)throw fail("BAD_REQUEST");
 return {expectedVersion:input.expectedVersion,draft:normalizeCatalogDraft(input.draft)};
}
function matchSnapshot(draft,snapshot){
 if(draft.baseCatalogSha!==snapshot.baseCatalogSha)throw fail("STALE_CATALOG");
 const products=new Map(snapshot.products.map(p=>[p.id,p]));
 for(const change of draft.changes){
  const current=products.get(change.id);
  if(!current||Object.entries(change.before).some(([key,value])=>current[key]!==value))throw fail("STALE_CATALOG");
 }
}
export async function catalogDraftApi({event,origin,session,store,loadSnapshot=fetchCatalogSnapshot}){
 if(event.rawPath!==catalogDraftPath)return null;
 const method=event.requestContext?.http?.method;
 if(method!=="GET"&&method!=="POST")return reject(405,"METHOD_NOT_ALLOWED",{Allow:"GET, POST"});
 if(event.rawQueryString||event.queryStringParameters&&Object.keys(event.queryStringParameters).length)return reject(400,"BAD_REQUEST");
 const incoming=Object.fromEntries(Object.entries(event.headers??{}).map(([key,value])=>[key.toLowerCase(),value]));
 if(typeof origin!=="string"||!origin||incoming.origin!==undefined&&incoming.origin!==origin||incoming["sec-fetch-site"]!==undefined&&!["same-origin","none"].includes(incoming["sec-fetch-site"]))return reject(403,"FORBIDDEN");
 if(method==="POST"&&(incoming.origin!==origin||typeof incoming["content-type"]!=="string"||!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(incoming["content-type"])))return reject(403,"FORBIDDEN");
 if(!hashOkay(session))return reject(401,"UNAUTHORIZED");
 try{
  if(method==="GET"){
   const current=await store.get(session);
   const snapshot=await loadSnapshot();
   return json(200,{...current,...snapshot,stale:!!current.draft&&current.draft.baseCatalogSha!==snapshot.baseCatalogSha});
  }
  const {expectedVersion,draft}=payload(event);
  // Recheck the version before network work, then again atomically in save.
  const current=await store.get(session);
  if(current.version!==expectedVersion)throw fail("CONFLICT");
  matchSnapshot(draft,await loadSnapshot());
  return json(200,await store.save(session,draft,{expectedVersion}));
 }catch(error){
  const code=Object.hasOwn(responseCodes,error?.code)?error.code:"UNAVAILABLE";
  return reject(responseCodes[code],code);
 }
}
