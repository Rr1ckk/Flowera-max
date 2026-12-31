import {admit} from "./budget.mjs";
// Mobile package must exclude dispatch.mjs and every MAX module.
import {createRequire} from "node:module";
import {storage} from "./store.mjs";
import {mobile} from "./mobile.mjs";
const require=createRequire(import.meta.url);
let driver;
export async function handler(event){
  const e=process.env;
  const closed={statusCode:403,body:"Closed"};
  try{
    if(e.PILOT_ENABLED!=="1"||e.FLOWERA_BOT_TOKEN||e.FLOWERA_ORDER_OWNER_IDS||
       !/^\/ru-central1\/[a-z0-9]+\/[a-z0-9]+$/.test(e.PILOT_DB)||
       !/^https:\/\/[a-z0-9-]+\.apigw\.yandexcloud\.net$/.test(e.PILOT_ORIGIN)||
       !/^\d{13}$/.test(e.PILOT_START)||Date.now()<Number(e.PILOT_START)||
       Date.now()>=Number(e.PILOT_START)+600000)return closed;
    const sdk=require("ydb-sdk");
    driver??=new sdk.Driver({endpoint:"grpcs://ydb.serverless.yandexcloud.net:2135",
      database:e.PILOT_DB,authService:new sdk.MetadataAuthService()});
    if(!await driver.ready(2000))return closed;
    if(event?.stageA==="initialize" && Object.keys(event).length===1){
      const {initialize}=await import("./stage/init.mjs");
      return await initialize(driver,storage(driver,sdk,e.PILOT_UUID),e);
    }
    if(!await admit(driver,sdk,e.PILOT_UUID))return closed;
    return await mobile({enabled:true,origin:e.PILOT_ORIGIN,id:e.PILOT_UUID,
      db:storage(driver,sdk,e.PILOT_UUID)})(event);
  }catch{return closed}
}
