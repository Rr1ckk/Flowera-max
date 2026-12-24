// Read-only aggregate catalog notice queue audit. No body or recipient is selected.
import {createRequire} from "node:module";
import {pathToFileURL} from "node:url";
import {createOrderQuery} from "./ydb-orders.mjs";

const COUNT_QUERY = `
SELECT COUNT(*) AS n FROM flowera_catalog_notices WHERE notice_id!='catalog-control-v1'u AND delivered=false;
SELECT COUNT(*) AS n FROM flowera_catalog_notices WHERE notice_id!='catalog-control-v1'u AND delivered=false AND notify_after<=CurrentUtcTimestamp();
SELECT COUNT(*) AS n FROM flowera_catalog_notices WHERE notice_id!='catalog-control-v1'u AND delivered=true;
SELECT COUNT(*) AS n FROM flowera_catalog_notices WHERE notice_id='catalog-control-v1'u AND delivered=true;
`;

function count(set){
 if(!Array.isArray(set)||set.length!==1||!Object.hasOwn(set[0],"n"))throw Error("Invalid aggregate");
 const raw=set[0].n;
 if(raw===null||raw===undefined||typeof raw==="boolean"||typeof raw==="string"&&!/^\d+$/.test(raw))throw Error("Invalid aggregate");
 const value=Number(raw);
 if(!Number.isSafeInteger(value)||value<0)throw Error("Invalid aggregate");
 return value;
}

export async function auditQueue(run){
 const result=await run(COUNT_QUERY);
 if(!Array.isArray(result)||result.length!==4)throw Error("Invalid aggregate result");
 const [pending,due,acknowledged,controlAckRows]=result.map(count);
 if(due>pending)throw Error("Inconsistent aggregate");
 return {pending,due,notDueOrUnknown:pending-due,acknowledged,controlAckRows};
}

async function main(){
 let driver;
 try{
  const sdk=createRequire(import.meta.url)("ydb-sdk");
  const url=new URL(process.env.YDB_CONNECTION_STRING);
  const database=url.searchParams.get("database");
  driver=new sdk.Driver({endpoint:url.protocol+"//"+url.host,database,
    authService:new sdk.TokenAuthService(process.env.YDB_IAM_TOKEN,database)});
  if(!await driver.ready(10000))throw Error("Unavailable");
  const aggregate=await auditQueue(createOrderQuery(driver,sdk,{allResults:true}));
  // Parent validates this exact shape and re-checks release identity before printing.
  console.log(JSON.stringify(aggregate));
 }catch{console.error("Catalog notice aggregate unavailable.");process.exitCode=1;}
 finally{if(driver)await driver.destroy();}
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url)await main();
