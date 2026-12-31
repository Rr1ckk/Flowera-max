import {createRequire} from "node:module";
import {readFileSync} from "node:fs";
import {storage} from "../store.mjs";
const sdk=createRequire(import.meta.url)("ydb-sdk");
const {database,id,guest,reviewer,token}=JSON.parse(readFileSync(0,"utf8"));
if(!/^\/ru-central1\/[a-z0-9]+\/[a-z0-9]+$/.test(database))throw Error("scope");
const driver=new sdk.Driver({endpoint:"grpcs://ydb.serverless.yandexcloud.net:2135",
  database,authService:new sdk.TokenAuthService(token,database)});
try{
  if(!await driver.ready(10000))throw Error("unavailable");
  const text=readFileSync(new URL("../schema.sql",import.meta.url),"utf8");
  await driver.queryClient.do({fn:async session=>{
    const result=await session.execute({text});
    await result.opFinished;
  }});
  await storage(driver,sdk,id).seed(guest,reviewer);
}finally{await driver.destroy()}
