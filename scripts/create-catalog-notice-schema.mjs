// Explicit one-table migration, using the existing deployment identity only.
import {createRequire} from "node:module";
import {readFileSync} from "node:fs";
const {Driver,TokenAuthService,StatusCode}=createRequire(import.meta.url)("ydb-sdk");
const url=new URL(process.env.YDB_CONNECTION_STRING);
const database=url.searchParams.get("database");
if(url.protocol!=="grpcs:"||!url.hostname.endsWith(".yandexcloud.net")||!/^\/ru-central1\/[a-z0-9]{20}\/[a-z0-9]{20}$/.test(database??""))throw Error("Unexpected database endpoint");
const schema=readFileSync(new URL("../deploy/flowera-catalog-notices.yql",import.meta.url),"utf8").replace(/^--.*$/gm,"").trim();
if(!schema.startsWith("CREATE TABLE flowera_catalog_notices (")||schema.split(";").filter(s=>s.trim()).length!==1)throw Error("Unexpected schema");
const ddl=schema.replace("CREATE TABLE ","CREATE TABLE IF NOT EXISTS ");
const driver=new Driver({endpoint:url.protocol+"//"+url.host,database,authService:new TokenAuthService(process.env.YDB_IAM_TOKEN,database)});
try{
 if(!await driver.ready(10000))throw Error("Database unavailable");
 await driver.queryClient.do({fn:async session=>{const r=await session.execute({text:ddl});await r.opFinished}});
 await driver.tableClient.withSession(async session=>session.describeTable("flowera_catalog_notices"));
 console.log("Catalog notice table present. No order or financial data changed.");
}catch(error){
 console.error("Catalog notice schema not confirmed ("+(StatusCode[error.constructor?.status]??"UNCONFIRMED")+"). No permission changes attempted.");
 process.exitCode=1;
}finally{await driver.destroy()}
