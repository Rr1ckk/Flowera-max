// Forecast the existing catalog notice selection on public data; never enqueue or send.
import {createRequire} from "node:module";
import {pathToFileURL} from "node:url";
import {catalogNotices} from "./catalog-notices-core.mjs";
import {createOrderQuery} from "./ydb-orders.mjs";

const CATALOG = "https://rr1ckk.github.io/Flowera-max/data/flowera-catalog-draft.json";
const EVENT_PATTERN = /^(arrivals|stale)-[a-f0-9]{64}$/;
const MAX_EVENTS = 64;

function count(set){
 if(!Array.isArray(set)||set.length!==1||!Object.hasOwn(set[0],"n"))throw Error("Invalid aggregate");
 const raw=set[0].n;
 if(raw===null||raw===undefined||typeof raw==="boolean"||typeof raw==="string"&&!/^\d+$/.test(raw))throw Error("Invalid aggregate");
 const value=Number(raw);
 if(!Number.isSafeInteger(value)||value<0)throw Error("Invalid aggregate");
 return value;
}

export async function forecastNotices({catalog,enabledSince,now,run}){
 if(!Array.isArray(catalog?.products)||catalog.products.length>10000)throw Error("Unverified catalog");
 const events=catalogNotices(catalog,{enabledSince,now});
 if(events.length>MAX_EVENTS||new Set(events.map(e=>e.id)).size!==events.length||
    events.some(e=>!EVENT_PATTERN.test(e.id)))throw Error("Unverified event set");
 const values={},declarations=[],queries=[];
 for(const [i,{id}] of events.entries()){
  const key="event"+i;
  values[key]=id;
  declarations.push("DECLARE $"+key+" AS Utf8;");
  queries.push("SELECT COUNT(*) AS n FROM flowera_catalog_notices WHERE notice_id=$"+key+";");
  queries.push("SELECT COUNT(*) AS n FROM flowera_catalog_notices WHERE notice_id=$"+key+" AND delivered=true;");
 }
 // One SELECT-only transaction returning counts; candidate IDs are parameters,
 // no rows of bodies, recipient IDs, or event IDs are returned or printed.
 const sets=events.length?await run(declarations.concat(queries).join("\n"),values):[];
 if(!Array.isArray(sets)||sets.length!==2*events.length)throw Error("Unverified evidence");
 let neverQueued=0,eventsWithTwoAck=0,storedRows=0,acknowledgedRows=0;
 for(let i=0;i<sets.length;i+=2){
  const stored=count(sets[i]),ack=count(sets[i+1]);
  if(ack>stored)throw Error("Inconsistent aggregate");
  if(stored===0)neverQueued++;
  if(ack>=2)eventsWithTwoAck++;
  storedRows+=stored;acknowledgedRows+=ack;
 }
 if(!Number.isSafeInteger(storedRows)||!Number.isSafeInteger(acknowledgedRows))throw Error("Invalid aggregate sums");
 const staleEvents=events.filter(e=>e.id.startsWith("stale-")).length;
 return {events:events.length,arrivalEvents:events.length-staleEvents,staleEvents,neverQueued,
  eventsWithTwoAck,storedRows,acknowledgedRows,
  conditionalNewRowsLower:2*neverQueued,conditionalNewRowsUpper:2*events.length};
}

async function publicCatalog(fetcher=fetch){
 const res=await fetcher(CATALOG,{method:"GET",cache:"no-store",redirect:"error",signal:AbortSignal.timeout(10000)});
 if(!res.ok||!res.body)throw Error("Catalog unavailable");
 const reader=res.body.getReader(),chunks=[];let size=0;
 try{
  for(;;){
   const {done,value}=await reader.read();if(done)break;
   size+=value.byteLength;if(size>8*1024*1024)throw Error("Catalog exceeds limit");
   chunks.push(Buffer.from(value));
  }
 }finally{try{await reader.cancel()}catch{}reader.releaseLock()}
 return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(chunks,size)));
}

async function main(){
 let driver;
 try{
  const catalog=await publicCatalog();
  const sdk=createRequire(import.meta.url)("ydb-sdk");
  const url=new URL(process.env.YDB_CONNECTION_STRING),database=url.searchParams.get("database");
  driver=new sdk.Driver({endpoint:url.protocol+"//"+url.host,database,
    authService:new sdk.TokenAuthService(process.env.YDB_IAM_TOKEN,database)});
  if(!await driver.ready(10000))throw Error("Unavailable");
  const result=await forecastNotices({catalog,enabledSince:process.env.FLOWERA_NOTICE_CUTOFF,now:new Date(),
    run:createOrderQuery(driver,sdk,{allResults:true})});
  console.log(JSON.stringify(result));
 }catch{console.error("Catalog notice forecast unavailable.");process.exitCode=1;}
 finally{if(driver)await driver.destroy();}
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url)await main();
