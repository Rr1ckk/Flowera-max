// Separate private invocation. Gateway HTTP events and order timers are never handled here.
import {catalogNotices,processCatalogNotices} from "./catalog-notices-core.mjs";
import {createCatalogNoticeQueue} from "./ydb-catalog-notices.mjs";
const url="https://rr1ckk.github.io/Flowera-max/data/flowera-catalog-draft.json";
export function isCatalogNoticeAction(event){
 return event!=null&&event.version===undefined&&event.rawPath===undefined&&event.requestContext===undefined&&
  ["flowera-catalog-notices-check","flowera-catalog-notices-run"].includes(event.action);
}
export function catalogOwners(env){
 const raw=env.FLOWERA_ORDER_OWNER_IDS;
 if(typeof raw!=="string")throw Error("Owner configuration unavailable");
 const ids=[...new Set(raw.split(",").map(x=>x.trim()))];
 if(ids.length!==2||ids.some(x=>!/^[1-9]\d{0,15}$/.test(x)||!Number.isSafeInteger(Number(x))))throw Error("Owner configuration invalid");
 return ids.map(Number);
}
export async function catalogNoticeAction({event,env,run,makeSender,fetcher=fetch,clock=()=>new Date()}){
 if(!isCatalogNoticeAction(event))return null;
 const check=event.action==="flowera-catalog-notices-check",enabledSince=env.FLOWERA_CATALOG_NOTICES_ENABLED_SINCE;
 if(!check&&!enabledSince)return {status:409,body:"Catalog notifications disabled."};
 try{
  // Never run against synthetic order controls or use a caller-supplied catalog URL.
  if(env.FLOWERA_ORDER_CONTROL_OWNER_PIN||env.FLOWERA_ORDER_CATALOG_URL)throw Error("Control deployment");
  const owners=catalogOwners(env);
  if(typeof env.FLOWERA_BOT_TOKEN!=="string"||!env.FLOWERA_BOT_TOKEN.trim()||/\s/.test(env.FLOWERA_BOT_TOKEN))throw Error("Missing token");
  const now=clock();
  if(!check&&(!Number.isFinite(Date.parse(enabledSince))||Date.parse(enabledSince)>now.getTime()))throw Error("Invalid enable date");
  const response=await fetcher(url,{cache:"no-store",redirect:"error",signal:AbortSignal.timeout(4000)});
  if(!response.ok)throw Error("Catalog unavailable");
  const catalog=await response.json();
  if(check){
   catalogNotices(catalog,{now,enabledSince:now.toISOString()});
   await run("SELECT notice_id FROM flowera_catalog_notices LIMIT 1;");
   return {status:200,body:"Catalog notice read-only check passed."};
  }
  const queue=createCatalogNoticeQueue(run);
  const result=await processCatalogNotices({catalog,owners,queue,send:makeSender(env.FLOWERA_BOT_TOKEN),enabledSince,now});
  return {status:result.failed?503:200,body:result.failed?"Catalog notice delivery pending.":"Catalog notice run acknowledged."};
 }catch{
  // Only a fixed message; no recipient IDs, credentials, contents, raw API errors.
  return {status:503,body:"Catalog notice check or run unavailable."};
 }
}
